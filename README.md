# Local Inference Hub

[![CI](https://github.com/ianchak/local-inference-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/ianchak/local-inference-hub/actions/workflows/ci.yml) [![Release on main](https://github.com/ianchak/local-inference-hub/actions/workflows/publish.yml/badge.svg)](https://github.com/ianchak/local-inference-hub/actions/workflows/publish.yml)
[![npm version](https://img.shields.io/npm/v/local-inference-hub)](https://www.npmjs.com/package/local-inference-hub)
[MIT License](LICENSE) · [Discussions](https://github.com/ianchak/local-inference-hub/discussions) · [Contributing](CONTRIBUTING.md) · [Roadmap](docs/roadmap.md) · [Changelog](CHANGELOG.md)

**A self-hosted control plane for AI inference and agent workloads on a trusted LAN.**

Connect authorized Codex CLI and Claude Code sessions, local LLM servers and OpenAI-compatible API providers to your studio or homelab from one gateway. Monitor usage, enforce per-provider budgets, queue jobs and operate them through an isolated Docker dashboard.

Run the worker natively on Windows (where your official CLIs are authenticated) and connect remotely from an Ubuntu orchestration server or other trusted LAN clients. The worker can listen on the LAN with verified HTTPS, or [connect out to your server over SSH](docs/connect.md) with no open port at all. The dashboard and worker operate independently, with separately scoped credentials. No scraping, OAuth token extraction, or unofficial provider protocols.

**Release series 0.4.x — npm distribution and community releases.** Automated coverage includes Windows, Ubuntu, Docker and browser workflows, using mocked providers and fixture subprocesses. Target-machine TLS, network configuration and official CLI compatibility still require local acceptance testing.

[Agent skill](docs/skill.md) · [Full installation guide](docs/windows.md) · [Connect a server](docs/connect.md) · [Provider setup](docs/providers.md) · [Docker dashboard setup](docs/dashboard.md) · [Budget operations](docs/budgets.md) · [Hermes integration](docs/hermes.md)

## Let your agent set it up

Install the skill, and Claude Code, Codex, Cursor or another agent knows everything about the hub. It sets it up and configures it, guides you while you type the commands yourself, or finds out why something does not work:

```sh
npx skills add ianchak/local-inference-hub
```

Then ask, for example:

> Set up Local Inference Hub on this machine for Codex and Claude, with 10 jobs a day each and the dashboard.

> Guide me through letting the service on my Linux server use the hub, without opening a port.

> My agents get HTTP 429 from the hub. Find out why and fix it.

You sign in to Codex and Claude yourself. [What the skill does and what stays with you](docs/skill.md).

## Architecture

```mermaid
flowchart TD
  H[Ubuntu / Hermes] -->|Authenticated HTTPS| G[Local Inference Hub]
  G --> B[SQLite: budget reservations, usage, job state]
  B --> Q[Bounded job queue]
  Q --> C[Codex CLI]
  Q --> A[Claude Code CLI]
  B --> I[Allowlisted inference router]
  I --> L[Local llama.cpp]
  I --> P[OpenAI-compatible APIs]
  U[Operator browser] -->|HTTPS or SSH tunnel| D[Docker dashboard on Ubuntu]
  D -->|Scoped HTTPS token| G
  M[Prometheus] -->|Authenticated HTTPS| G
```

- Node.js 24+, TypeScript, Fastify, Zod, built-in SQLite.
- OpenAI-compatible model listing, chat completions, SSE streaming, pass-through function tool schemas.
- Queued CLI jobs, polling/status SSE, cancellation, separate queue/run deadlines, bounded output, idempotency keys.
- Durable job metadata/results (not raw submitted prompts); one running job per CLI and physical workspace; no crash replay.
- Atomic provider-wide daily/monthly request and metered-dollar reservations, per-route daily ceilings.
- Persistent provider/model usage and conservative settlement when upstream usage is missing; admin-only budget adjustment and verified-charge reconciliation.
- Source IP allowlist, bearer auth, optional TLS (required by default on LAN), separate admin token, explicit provider/model/project allowlists.
- Built-in server connection: the worker opens an SSH connection that ends in one Unix socket on your server, with no open port, certificate or fixed address on the worker.
- Authenticated metrics, history, budget audit, liveness/readiness, verified SQLite backup script.
- Docker-hosted React dashboard with live usage, budgets, job metadata, secure sessions and audited budget editing.
- No automatic retries or paid fallback, no credential forwarding to clients.

## Install with npm (Windows, Linux, macOS)

Requires Node.js 24+ and npm. The npm package includes the compiled gateway, dashboard assets, configuration templates and backup command; no TypeScript compiler or Git checkout is required. Install your official provider CLIs separately and authenticate under your dedicated worker identity.

Install the latest published release from the public npm registry:

```sh
npm install --global local-inference-hub
mkdir hub-state
cd hub-state
local-inference-hub init
```

Run these commands in a dedicated private directory outside source repositories. Initialization creates `gateway.config.json` and `.env` with independent random tokens, a loopback listener and **all providers disabled**. It refuses to overwrite existing files. Create your dedicated workspace, follow the configuration steps below, then start the gateway:

```sh
local-inference-hub start
```

Use `local-inference-hub --help` for available commands, `local-inference-hub backup` for verified ledger backups, and `local-inference-hub dashboard` for a native dashboard deployment (see [npm deployment guide](docs/npm.md)). Docker remains the recommended isolated dashboard setup; use the repository's Compose configuration. Do not expose either service directly to the internet.

See [npm installation and upgrades](docs/npm.md) for registry-independent tarball installation and platform-specific deployment notes. Successful pushes to main automatically produce a tested npm package and a matching [GitHub release](https://github.com/ianchak/local-inference-hub/releases).

## Quick start from source (Windows)

Prerequisites: Node.js 24+, Git, official Codex and/or Claude Code installed. Prefer a dedicated, non-admin Windows worker account or VM. Sign in with each official CLI under that identity and test it separately.

```powershell
git clone https://github.com/ianchak/local-inference-hub.git
cd local-inference-hub
npm ci
Copy-Item gateway.config.example.json gateway.config.json
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Run the random-secret command three times and store distinct secrets in `.env` for `GATEWAY_TOKEN` (client requests), `GATEWAY_ADMIN_TOKEN` (direct admin API) and `GATEWAY_DASHBOARD_TOKEN` (Docker dashboard). Store credentials in a private local secret store or .env; never send admin or dashboard tokens to Hermes agents. Omitted credentials disable the corresponding privileged interfaces. Gateway credentials cannot be passed as CLI or upstream credentials.

Edit `gateway.config.json` (applicable to both source and npm installations):

1. Set an existing, dedicated workspace directory for `sandbox`.
2. Set absolute paths to actual native CLI executables. Use `Get-Command codex,claude -All` to inspect installed commands. The gateway rejects .cmd/.bat/.ps1 wrappers. If the official installation supplies a JS entry point, set the executable to Node's absolute path and `prefixArgs` to the absolute JS entry path. Never point it at a shell.
3. Enable one CLI or one model. Model overrides must be explicitly allowlisted; leave `models: []` for the CLI's default. Every enabled route maps to a configured provider budget.
4. For paid API providers, confirm its current tariff, configure accurate full input/output prices, set an explicit budget and a conservative reservation floor. Example metered budgets are **zero** and routes disabled until deliberately enabled.
5. Keep the host on loopback until local testing passes. Read [Windows deployment](docs/windows.md) before exposing it over the LAN.

```powershell
npm run check
npm test
npm start
```

Run `scripts/smoke-test.ps1` with the worker bearer token set in your client environment, once per enabled CLI. This makes a real provider request. Check actual billing and returned results before automation.

## API

Endpoints require the worker or admin bearer token, except those explicitly marked admin-only or dashboard-token-only.

| Method and path | Description |
|---|---|
| GET /health | Gateway liveness, ledger health and queue counts (503 if degraded or closing) |
| GET /health/ready | At least one available route: configured, local budget remaining and, for a subscription CLI, signed in |
| GET /v1/providers | Each route's status: `configured` (available), `paused`, `budget_exhausted`, `signed_out`, `plan_limit`, `missing_configuration` or `ledger_unavailable`; for subscription CLIs also [how full the plan is](docs/providers.md#plan-limits-of-codex-and-claude) |
| GET /v1/models | Enabled inference aliases (not CLI agents) |
| POST /v1/chat/completions | Validated request to a configured upstream; reservation ID response header |
| POST /v1/jobs | Submit job, HTTP 202; retained identical job returns 200; conflicting/expired result returns 409 |
| GET /v1/jobs | List recent job metadata, optional status and limit |
| GET /v1/dashboard/snapshot | Dashboard token only: provider usage, history, job metadata, workload counts |
| PUT /v1/dashboard/budgets/:id | Dashboard token only: audited budget update with expected policy |
| GET /v1/jobs/:id | Poll persisted status/result |
| GET /v1/jobs/:id/events | Status snapshots and heartbeats as SSE |
| DELETE /v1/jobs/:id | Request cancellation |
| GET /v1/usage | Current UTC day/month provider and route usage, remaining budget |
| GET /v1/usage/history | Last 31 UTC days by provider |
| GET /v1/budgets | Provider policies and budget balances |
| PUT /v1/budgets/:id | Admin: replace limits and pause status for an existing provider |
| GET /v1/budgets/audit | Admin: last 100 budget changes and reconciliations |
| GET /v1/usage/transactions | Admin: recent ledger entries, optional provider filter and limit up to 200 |
| POST /v1/usage/transactions/:id/reconcile | Admin: replace a settled metered estimate with a verified amount |
| GET /metrics | Authenticated Prometheus-format metrics |

Detailed configuration, billing semantics, and monitoring examples: [Usage and budgets](docs/budgets.md).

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

Poll until `succeeded`, `failed`, `cancelled`, `timed_out` or `interrupted`. Success contains `result.text` and may include `result.usage`. Running cancellation is asynchronous. Status SSE is not a full transcript. Use an `Idempotency-Key` tied to the studio task; mandatory by default for write jobs. Identical requests with the same retained key return the previous job; conflicting inputs return 409. Never automatically replay interrupted jobs.

Claude subscription jobs use safe/restricted mode with hooks and MCP disabled where permitted by managed policy, one turn and no built-in tools (answer generation only); bare mode and an estimated per-run spend cap are used for explicitly metered Claude. Codex defaults to read-only, with an opt-in workspace-write mode for trusted dedicated worktrees. Read-only Codex can still read any file the worker account can read; `answerOnly: true` switches its file, command, web and app tools off, and is the default of a new installation.

### Direct inference example (Ubuntu)

```bash
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/chat/completions" \
  -H "Authorization: Bearer $GATEWAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Summarize the task"}],"max_tokens":500}'
```

Use `stream: true` for SSE. The gateway asks compatible upstreams to include usage in final stream chunks. Metered routes allow text messages and function tools only; they reject media and unsupported hosted tools to avoid unmetered modality/tool charges. Model feature compatibility depends on upstream. Native API schemas not compatible with chat completions can be called separately through Hermes, but those requests are outside this ledger's enforcement.

## Production deployment and upgrade

- [Provider setup and workspace examples](docs/providers.md)

- [Docker dashboard setup and network/firewall configuration](docs/dashboard.md)
- [Windows deployment and recovery](docs/windows.md)
- [Server connection without an open port](docs/connect.md)
- [Hermes integration](docs/hermes.md)
- [Usage monitoring and budget operations](docs/budgets.md)
- [Security review and acceptance checklist](docs/production-review.md)

State is stored in `data/gateway.sqlite` by default, with WAL and full synchronous durability; one gateway process per database. Keep the DB on local storage and back it up with `npm run backup`. Job results can contain confidential material. Do not copy a live DB file without its WAL or expose backups to other users.

Existing 0.1 deployments must merge `budgets`, `budgetProvider` and pricing settings from the new example before enabling routes. Previous usage/job state was in memory and cannot be reconstructed. Configure limits before serving traffic. Runtime admin overrides persist and take precedence over config defaults; the billing class of an existing budget ID cannot change while its ledger history remains.

## Security and cost limitations

This is a trusted-LAN single-tenant service, **not an internet-facing or multi-tenant production gateway**. Any worker bearer token holder can use allowed routes and inspect retained results. Use TLS, source IP scopes, OS isolation, access-controlled workspaces and provider-side controls. CLI sandbox modes and child environment filtering are not OS security boundaries: files readable by the worker identity may be accessible to its CLI agents. Never keep personal or unrelated secrets under that account.

Gateway dollar limits are strict **admission limits based on local estimated/reserved costs**, not a guarantee of billed spend. Cloud prices, tokenization, provider-side fees, CLI budget check granularity and other clients can differ. Use official provider billing controls or prepaid limits and verify invoices. Subscription routes stop at the plan limits that the CLIs report. Those numbers are rounded, up to 10 minutes old and shared with everything else on the account, so request budgets stay the hard limit; token counts and nominal cost are telemetry, not billing. Disable automatic paid overage on subscription accounts. Do not expose subscription-backed access to other users or evade provider limits.

A crash may leave an external process or workspace effect. An unconfirmed process-tree cancellation quarantines the worker and persistently pauses all enabled CLI budgets until reviewed. Nested workspaces serialize and queued directory identity is rechecked before dispatch, but these checks are not OS-level filesystem/process containment. Interrupted running CLI providers are automatically paused on startup: verify no orphaned agent remains and inspect the worktree before unpausing. An interrupted or failed metered request retains its reservation unless a higher known estimate exists or an authorized operator reconciles verified cost.

Job results are bounded by count/age. Idempotency tombstones survive result pruning for the ledger retention period (365 days by default); a replay with an expired result returns HTTP 409 with `error.type: "job_result_expired"`, rather than executing again. Keys already pruned before the schema v2 upgrade cannot be recovered. Back up the database before upgrading; schema v2 cannot be opened by the older worker. Ledger retention defaults to 365 days; time periods are UTC admission dates, not provider invoice cycles. No exactly-once execution, per-agent ACL or automatic vendor billing reconciliation.


## Join the project

Local Inference Hub is open source under the [MIT license](LICENSE). Contributions are welcome, including documentation, reproducible bug reports, new official provider integrations and reliability tests. You can run the test suite without paid API credentials. Read [CONTRIBUTING.md](CONTRIBUTING.md), browse the [open issues](https://github.com/ianchak/local-inference-hub/issues), and propose features against the [roadmap](docs/roadmap.md).

Please use the [security policy](SECURITY.md) for private vulnerability reporting. The MIT license covers this repository's code; use of external models, APIs and CLI subscriptions is subject to their own terms and licenses.
