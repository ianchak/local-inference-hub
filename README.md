# Local Inference Hub

Private, self-hosted AI gateway for a trusted LAN. Run it on a Windows worker and call it from an Ubuntu orchestration server (for example Hermes Agent). It separates real OpenAI-compatible inference from delegation to official local agent CLIs. No scraping, OAuth token extraction, or unofficial provider protocol is used.

**Status:** v0.1.0 MVP. CLI adapters use documented non-interactive interfaces and native, shell-free subprocesses. Automated tests use mock providers and CLI fixtures, not a live subscription. Run the Windows smoke test before relying on either provider.

## Architecture

```mermaid
flowchart TD
  H[Ubuntu / Hermes] -->|Authenticated HTTPS| G[Local Inference Hub]
  G --> Q[Bounded job queue]
  Q --> C[Codex CLI]
  Q --> A[Claude Code CLI]
  G --> I[Allowlisted inference router]
  I --> L[Local llama.cpp]
  I --> P[OpenAI-compatible APIs]
```

- TypeScript, Fastify, Zod, Node.js 24+
- OpenAI-compatible model listing and chat completions, including SSE streaming and pass-through tool schemas
- Asynchronous CLI jobs, polling, status SSE, cancellation, timeout, bounded output
- One running job per CLI provider; no simultaneous jobs against the same physical workspace
- Explicit provider/model/project allowlists, bearer auth, optional TLS, source IP allowlist, concurrency and request limits
- Process-local usage accounting with upstream-reported tokens/cost where available
- No automatic retries or paid fallback, no credential forwarding to clients

## Quick start (Windows)

Prerequisites: Node.js 24+, Git, official Codex and/or Claude Code installed. Prefer a dedicated, non-admin Windows worker account. Sign in with the official CLI under that account, or configure a supported API key. Both CLIs must work independently before enabling them here.

```powershell
git clone https://github.com/ianchak/local-inference-hub.git
cd local-inference-hub
npm ci
Copy-Item gateway.config.example.json gateway.config.json
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Put the generated token in `.env` and your client secret store. Edit `gateway.config.json`:

1. Set an existing, dedicated workspace directory for `sandbox`.
2. Set absolute paths to actual native CLI executables. Use `Get-Command codex,claude -All` to inspect installed commands. The gateway deliberately rejects .cmd/.bat/.ps1 wrappers. If the official installation supplies a JS entry point, set the executable to Node's absolute path and `prefixArgs` to a list containing the absolute JS entry path. Never point it at a shell.
3. Enable one CLI or one model. Model overrides are optional; leave `models: []` to use the CLI's own default. Set an inference alias's `upstreamModel` to an actual supported upstream ID.
4. Leave the host on loopback until local testing passes.

```powershell
npm run check
npm test
npm start
```

Read [Windows deployment](docs/windows.md) before exposing the service to your LAN. For mock-independent testing, set GATEWAY_TOKEN in the client PowerShell process and run `scripts/smoke-test.ps1`. Never put credentials into command history or Git.

## API

All endpoints require `Authorization: Bearer <gateway-token>`.

| Method and path | Description |
|---|---|
| GET /health | Gateway liveness, enabled CLI providers, queue counts (not an auth/credit probe) |
| GET /v1/models | Configured, enabled inference aliases (not CLI agents) |
| POST /v1/chat/completions | Forward a validated request to an allowlisted OpenAI-compatible upstream |
| POST /v1/jobs | Submit a CLI task; HTTP 202 |
| GET /v1/jobs/:id | Poll status/result |
| GET /v1/jobs/:id/events | Status snapshots and heartbeats as SSE |
| DELETE /v1/jobs/:id | Cancel a queued/running job |
| GET /v1/usage | Local UTC-day counters and reported usage |

### Delegate a task

```json
{
  "provider": "codex",
  "project": "sandbox",
  "task": "Review this architecture proposal.",
  "mode": "read-only",
  "timeout": 300
}
```

Use a configured project alias rather than a path. Optional `model` must be explicitly allowlisted. Response:
```json
{
  "id": "<uuid>",
  "provider": "codex",
  "project": "sandbox",
  "mode": "read-only",
  "status": "queued"
}
```

Poll the job ID until `succeeded`, `failed`, `cancelled` or `timed_out`. A successful job contains `result.text` and may include `result.usage`. Events report status snapshots, not the full CLI transcript or live token deltas. Running cancellation is asynchronous; poll for its final state. The CLI starts a new session per job. Claude runs in restricted, bare, no-built-in-tool mode (answer generation only); Codex defaults to read-only and optional, explicitly enabled workspace-write. The latter is for trusted isolated worktrees, not personal directories.

### Direct inference example (Ubuntu)

```bash
curl -fsS "$GATEWAY_URL/v1/chat/completions" \
  -H "Authorization: Bearer $GATEWAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Summarize the task"}],"max_tokens":500}'
```

Use `stream: true` to request SSE from an upstream that supports it; standard tool definitions and tool choices can be forwarded. The server does not emulate unsupported provider features. For OpenAI API models requiring another API schema, use the direct native provider in Hermes.

## Usage and authentication

- CLI jobs call installed binaries with the worker's supported login; CLI/model behavior and subscription eligibility depend on vendor policies and the installed versions.
- API inference is billed according to the actual upstream API key. Included subscription-linked API credits may be used through eligible linked API organizations; a normal subscription login is not an API key.
- To use an API key with a CLI, set its documented environment variable in the worker's secret store and explicitly add that variable name to the CLI entry's `authEnv`. Do not pass keys in prompts.
- Keep this single-user, private, policy-compliant. Do not expose subscription-backed access to other users or seek to evade usage limits. Prefer official API keys for general automated inference.
- Daily request/job limits are local process counters and reset at UTC midnight **or when the process restarts**. Reported cost is telemetry, not necessarily billed cost. Streaming token usage is not measured by this MVP. Configure actual provider billing caps independently.

## Security and limitations

This is a trusted-LAN single-tenant service, not a multi-tenant production gateway. Anyone with the bearer token can submit allowed jobs and inspect retained outputs. Never expose it to the internet; restrict access to the studio host and use TLS. Local prompts, workspace files, and output can contain private material; avoid logging or storing secrets there.

CLI read-only/tool constraints are not an OS security boundary. Codex can read files in its accessible environment and may execute sandboxed commands; trusted projects can contain code or instructions. Use a disposable worker account or VM with minimal accessible files, no personal documents, and controlled network access. Environment filtering reduces accidental leakage but cannot hide secrets in files accessible to the same OS identity. Keep workspaces trusted, dedicated and allowlisted. Do not enable write mode on personal or production repos.

Queue, job results and counters are in memory, bounded and lost on restart; there is no durable job database, exactly-once execution, per-agent ACL, hard dollar accounting, or session resume. A crash or interrupted cancellation does not guarantee rollback or containment of external side effects. Monitor actual process termination and billing.

See [Hermes integration](docs/hermes.md) and [Windows deployment](docs/windows.md).
