# Configuration

`gateway.config.json` in the state directory. The hub reads it at its start and refuses to start on an unknown key or a wrong value, with the reason. Relative paths start at the state directory. `GATEWAY_CONFIG` names another file. Restart the gateway after a change.

- [Routes for Codex and Claude Code](#routes-for-codex-and-claude-code)
- [Limits](#limits)
- [Local models](#local-models)
- [Paid APIs](#paid-apis)
- [Workspaces](#workspaces)
- [Listener and credentials](#listener-and-credentials)
- [Queue, history and timeouts](#queue-history-and-timeouts)

## Routes for Codex and Claude Code

`cli` has an entry for each program, `cli.codex` and `cli.claude`:

| Key | Default | Meaning |
| - | - | - |
| `enabled` | `false` | The route exists |
| `executable` | required | Absolute path of the program file; not `.cmd`, `.bat` or `.ps1` |
| `prefixArgs` | `[]` | Arguments in front of the hub's own, for example the script when `executable` is Node.js |
| `budgetProvider` | the route's name | The entry of `budgets` that counts its jobs |
| `dailyJobLimit` | `20` | Jobs a day for this route, 1 to 1000. In the file only |
| `answerOnly` | `false`; `true` after `init` | Codex without its file, command, web, app and image tools. Claude jobs never have tools |
| `allowWorkspaceWrite` | `false` | Codex may change files in the workspace. Not together with `answerOnly`, and only for a disposable Git worktree |
| `models` | `[]` | Model names a job may ask for, for example `sonnet` and `opus` for Claude Code. Empty: the program's default only. Clients see them in `GET /v1/providers`. The program checks a name, so send one job per model |
| `defaultModel` | none | One of `models`, used when a job names none |
| `authEnv` | `[]` | Leave it empty to use the signed-in plan |
| `reservationUsd` | none | Only for Claude with an API key |

If Codex was installed with npm on Windows and has no `codex.exe`:

```json
{ "executable": "C:\\Program Files\\nodejs\\node.exe", "prefixArgs": ["C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"] }
```

**Claude with an API key instead of the plan** costs money. Set `"budgetProvider": "anthropic-api"`, `"reservationUsd": 0.25` and `"authEnv": ["ANTHROPIC_API_KEY"]`, give the budget `anthropic-api` real dollar limits, and let the user add the key to `.env`. Codex cannot be used like this.

## Limits

Each entry of `budgets` counts the requests of the routes that name it in `budgetProvider`:

| Key | Meaning |
| - | - |
| `billing` | `subscription` for the signed-in programs, `local` for models on this machine, `metered` for everything that costs money. It cannot change once the budget has been used: make a new entry instead |
| `dailyRequests`, `monthlyRequests` | Most requests per UTC day and month. `0` blocks |
| `dailyUsd`, `monthlyUsd` | Only for `metered`, where `monthlyUsd` is required. The template has `0`, which allows nothing |
| `paused` | `true` takes no requests |

- Per route, `dailyJobLimit` (programs) or `dailyRequestLimit` (models) counts as well. The lowest limit wins.
- A limit that was changed in the dashboard or the API is kept in the database and wins over this file. `GET /v1/budgets` shows what counts.
- Failed jobs count too. Days and months are UTC.
- The plans of Codex and Claude have their own limits. The hub reads them from the programs and closes a route at 100%, or at 95% when the account goes on with paid usage. Nothing has to be configured for that.

## Local models

A server on the same machine that speaks the OpenAI API, such as llama.cpp's `llama-server` on port 8080:

```json
{
  "models": {
    "local-llm": {
      "enabled": true,
      "baseUrl": "http://127.0.0.1:8080/v1",
      "upstreamModel": "the ID from GET /v1/models of that server",
      "maxOutputTokens": 1024,
      "dailyRequestLimit": 200,
      "budgetProvider": "local"
    }
  }
}
```

The name (`local-llm`) is what clients send as `model`. A `local` budget only works with a loopback address over HTTP and without a key. The hub does not start the model server.

## Paid APIs

Any API with OpenAI-compatible chat completions over HTTPS. The user checks the prices and sets the limits:

```json
{
  "models": {
    "openai-api": {
      "enabled": true,
      "baseUrl": "https://api.openai.com/v1",
      "upstreamModel": "a model of that account",
      "apiKeyEnv": "OPENAI_API_KEY",
      "tokenField": "max_completion_tokens",
      "budgetProvider": "openai-api",
      "pricing": { "inputUsdPerMillion": 1.25, "outputUsdPerMillion": 10 },
      "reservationUsd": 0.1
    }
  },
  "budgets": { "openai-api": { "billing": "metered", "dailyRequests": 50, "monthlyRequests": 500, "dailyUsd": 1, "monthlyUsd": 10 } }
}
```

All keys of an entry in `models`:

| Key | Default | Meaning |
| - | - | - |
| `enabled` | `false` | The route exists |
| `baseUrl` | required | Address up to and including `/v1`, without a key or query |
| `upstreamModel` | required | The model's name there |
| `budgetProvider` | required when enabled | One budget per bill: models that share a key share a budget |
| `apiKeyEnv` | none | Name of the variable in `.env`; the user adds the value |
| `tokenField` | `max_tokens` | `max_completion_tokens` for newer OpenAI models |
| `maxOutputTokens` | `4096` | Most output of one request |
| `maxInputBytes` | `100000` | Most input of one request |
| `dailyRequestLimit` | `200` | Requests a day for this route |
| `pricing` | none | `inputUsdPerMillion` and `outputUsdPerMillion`, required for `metered`. Use the highest price that can apply |
| `reservationUsd` | `0` | Least amount held back while a request runs |
| `requestStreamUsage` | `true` | Ask for token counts in streams. Turn it off if the API refuses `stream_options` |

The dollar limits rest on these prices and reported tokens. They are not the bill: set a limit at the provider too.

## Workspaces

`workspaces` gives names to directories, as absolute paths: `{ "sandbox": "/home/me/local-inference-hub-state/sandbox" }`. A job names one as `project`, and the program starts there. For jobs that only answer, one empty directory is enough. One job at a time runs in a directory.

## Listener and credentials

| Key | Default | Meaning |
| - | - | - |
| `host`, `port` | `127.0.0.1`, `8787` | Where the hub listens |
| `allowedIps` | `[]` | Client addresses, one by one, without names or ranges. Empty: any address that reaches the listener. Required when `host` is not loopback |
| `tls` | none | `keyFile` and `certFile`, absolute paths. Required when `host` is not loopback |
| `allowInsecureLanHttp` | `false` | Leave it off |
| `tokenEnv` | `GATEWAY_TOKEN` | Variable with the token for clients |
| `adminTokenEnv` | `GATEWAY_ADMIN_TOKEN` | Variable with the token that may change limits |
| `dashboardTokenEnv` | `GATEWAY_DASHBOARD_TOKEN` | Variable with the token of the dashboard |

The three tokens are in `.env`, have at least 32 characters and differ from each other. Clients and agents get the first one only.

## Queue, history and timeouts

| Key | Default | Meaning |
| - | - | - |
| `maxQueued` | `20` | Jobs that may wait |
| `maxQueueWaitSeconds` | `1800` | How long a job may wait |
| `maxJobSeconds` | `900` | How long a job may run. A job can ask for less with `timeout` |
| `maxInferenceConcurrent` | `4` | Chat completions at the same time |
| `inferenceTimeoutSeconds` | `120` | How long one may take |
| `requestsPerMinute` | `120` | HTTP requests of clients per minute, polling included |
| `maxRetained` | `200` | Finished jobs that are kept with their answers |
| `jobRetentionDays` | `14` | How long they are kept |
| `historyRetentionDays` | `365` | How long usage is kept, at least 62 |
| `requireIdempotencyForWrites` | `true` | Jobs that may change files need an `Idempotency-Key` |
| `databasePath` | `data/gateway.sqlite` | On a local disk, for one hub at a time |
