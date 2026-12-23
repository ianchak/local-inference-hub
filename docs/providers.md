# Configure AI providers and workspaces

A new `local-inference-hub init` installation disables everything. Complete the [Windows worker setup](windows.md) (or the [npm installation](npm.md) on another supported host) first. Enable only the routes you actually use and start with small local request limits. Restart the worker after changing JSON or provider credentials. Budget changes through the dashboard are live and persistent.

## Choose the right interface

| Provider | Gateway endpoint | Billing mode |
| --- | --- | --- |
| Authorized Codex CLI | POST /v1/jobs, provider `codex` | Subscription requests |
| Authorized Claude Code | POST /v1/jobs, provider `claude` | Subscription requests or separately approved API billing |
| Local llama.cpp | POST /v1/chat/completions, model alias `local-llm` | Local requests |
| OpenAI-compatible API | POST /v1/chat/completions, model alias of your choice | Metered estimated USD + requests |

CLI jobs are not exposed as chat-completion models. The two interfaces have different semantics; use jobs for delegated tasks and chat completions for the orchestration agent's model loop. Do not share subscription credentials or use this interface to avoid provider limits or terms.

## Official Codex and Claude CLI routes

Install and sign in using the commands in [Windows setup](windows.md). On Linux or macOS, use the official provider installers and `command -v codex` / `command -v claude` to discover their paths. Set absolute executable paths in `cli`, `enabled: true`, and the corresponding `budgetProvider`. Keep `authEnv: []` for subscription routes, even if an API key happens to be set in your shell. Set `models: []` to use the CLI default, or supply an explicit list of permitted model IDs (for example `models: ["your-valid-model-id"]`, replacing the placeholder). An optional `defaultModel` must appear in that list.

Claude subscription jobs use `--safe-mode --restricted` with hooks disabled, strict empty MCP config, no session persistence, no built-in tools and one turn. Bare mode ignores the subscription login, so it is used only for the separate API-billed route. Current Claude-managed policy can still apply and must be trusted. Codex read-only is the default; explicit workspace-write is supported only with Codex and requires a stable idempotency key.

**Answer-only Codex.** `"answerOnly": true` starts Codex without its file, command, web, app, image and sub-agent tools (Codex 0.180 or later). Use it whenever the worker runs under an account that can read private files: read-only mode limits writing, not reading. It cannot be combined with `allowWorkspaceWrite`. Codex refuses to start on a tool switch it does not know, so check the route after a Codex upgrade.

**Models.** A job runs with the program's own default model unless it asks for one that you allow: `"models": ["sonnet", "opus"]` for Claude Code, or the names that Codex shows in its model list. `GET /v1/providers` gives clients the list as `models`, and `defaultModel` if you set one. The program checks the name, so try one job per model.

**Turning a source on and off.** Pause or resume a provider in the dashboard; it applies at once and survives a restart. `GET /v1/providers` tells clients what is available now, including whether a subscription CLI is signed in. Verify each supported flag on your installed official version, and run a real smoke test with the intended worker account before automating.

## Plan limits of Codex and Claude

The hub asks each subscription CLI how full its plan is: Claude Code with its `/usage` command, Codex through `codex app-server`. No model runs for this, and it does not count against the plan. The dashboard shows the answer, and `GET /v1/providers` returns it as `plan`:

```json
{
  "id": "claude", "route": "cli", "status": "configured", "available": true,
  "plan": {
    "limits": [
      { "name": "Session", "usedPercent": 24, "resetsAt": "2026-03-18T21:00:00.000Z", "stopsJobs": true },
      { "name": "Week", "usedPercent": 82, "resetsAt": "2026-03-20T15:00:00.000Z", "stopsJobs": true }
    ],
    "stopsAt": 100,
    "paidBeyond": false,
    "checkedAt": "2026-03-18T14:02:11.000Z"
  }
}
```

- **At 100% the route stops** (`stopsAt`). Its status becomes `plan_limit`, it is not `available`, and a job gets HTTP 429 with `error.type: "cli_plan_limit"`. It is back when the limit resets.
- **A plan that goes on with paid usage stops at 95%** (`paidBeyond`: extra usage in Claude, credits in Codex). The numbers are rounded and a little old, so 100% could already cost money.
- **A limit for one model only** is shown with `stopsJobs: false` and does not stop the route.
- **How old the numbers are:** up to 10 minutes. The hub asks when somebody looks, after a job, and right before a job if a plan is at least half full and the last answer is older than 5 minutes, or 1 minute from 80%.
- **`plan: null`** means that the CLI has not answered yet, cannot say, or gave its last answer more than an hour ago. The route then works within its request budget. If the CLI itself refuses a job at its limit, the route stops for 15 minutes.

Everything else that uses the same account counts too, so keep your request budgets. The CLIs also name the account and describe your sessions in their answers; the hub keeps only the numbers above.

## Configure a local llama.cpp model

On the **worker machine** install an appropriate llama.cpp release (CPU, CUDA or Vulkan as applicable) from its [official releases](https://github.com/ggml-org/llama.cpp/releases), and obtain a compatible, licensed GGUF model. Run the server on loopback only. In Windows PowerShell, from the extracted llama.cpp directory:

```powershell
.\llama-server.exe -m 'D:\Models\your-model.gguf' --host 127.0.0.1 --port 8080 -c 8192
```

Adjust model path, context and acceleration flags for your hardware; consult `llama-server.exe --help`. From another terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:8080/v1/models | ConvertTo-Json -Depth 10
```

Use the actual returned model ID as `upstreamModel`. Merge the following into the existing `models` config; the `local` budget already exists in the default configuration:

```json
{
  "local-llm": {
    "enabled": true,
    "baseUrl": "http://127.0.0.1:8080/v1",
    "upstreamModel": "replace-with-real-model-id",
    "maxOutputTokens": 1024,
    "dailyRequestLimit": 100,
    "budgetProvider": "local"
  }
}
```

The local zero-cost route only permits loopback HTTP without an API key. Don't bind llama.cpp publicly to make it work; the gateway exposes the authorized endpoint. On the remote client, after the [TLS and LAN verification](windows.md), test model listing and inference:

```bash
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/models" -H "Authorization: Bearer $GATEWAY_TOKEN"
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/chat/completions" \
  -H "Authorization: Bearer $GATEWAY_TOKEN" -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Reply with hello."}],"max_tokens":32}'
```

## Configure a paid OpenAI-compatible API

This is optional. Before enabling a paid route, configure a provider account and project/API key with provider-side spending controls, verify its current model ID, price tariff and chat-completions compatibility. The gateway does not bundle upstream credits. In the private worker `.env` add `OPENAI_API_KEY=...` using your local editor (do not enter the key into a committed file or command history).

The template `models.openai-api` supplies the OpenAI base URL and `tokenField: "max_completion_tokens"`. To use another compatible provider, set its documented HTTPS base URL ending in the documented API prefix, the exact upstream model ID, an environment variable for its key, and the token field it expects. Create a separate `budgets` entry for a separate billing identity. Multiple aliases using one billing account should map to the same budget provider. The template's zero prices and zero dollar ceilings are intentionally **not** a working metered configuration. Replace them with verified provider rates (USD per million input/output tokens), approved daily/monthly limits, a positive reservation floor and explicit output/request bounds, then enable and restart. See [budget operations](budgets.md) for all fields and semantics. For metered Claude set `authEnv: ["ANTHROPIC_API_KEY"]`, `reservationUsd` and `budgetProvider: "anthropic-api"`, with a locally stored API key and a deliberately approved metered budget; do not make this change to use a subscription.

Once an API model appears in GET /v1/models, the same chat-completion command works with its gateway alias. Begin with a single small request: it may incur real charges. Use `"stream":true` and `curl -N` for supported SSE streaming. Model-specific media, hosted tools and noncompatible request parameters are not supported on metered routes. Monitor usage immediately afterward.

## Add a project/worktree

Keep workspaces separate from the gateway's state directory, and grant the worker only the intended access. For a trusted repository, create an isolated worktree rather than letting an agent work in an active checkout. Example on Windows, from an existing authorized repository:

```powershell
git status --short
git worktree add -b hub-task-001 'D:\AI\worktrees\task-001' HEAD
```

Add the absolute path under `workspaces` in `gateway.config.json`:

```json
{
  "sandbox": "C:\\Users\\worker\\local-inference-hub-state\\sandbox",
  "game-task-001": "D:\\AI\\worktrees\\task-001"
}
```

Use `game-task-001` as the `project` field in a job. Leave `allowWorkspaceWrite: false` until you have explicitly approved writing and inspected the worker sandbox behavior. Set only Codex to `allowWorkspaceWrite: true` if needed; then use `mode: "workspace-write"` and the stable task's `Idempotency-Key`. Review Git changes yourself before integration. Read-only mode, path checks and CLI sandbox modes are not an OS boundary. Remove access to unrelated private files and avoid untrusted repo hooks/config. Never replay timed-out or interrupted writes blindly.
