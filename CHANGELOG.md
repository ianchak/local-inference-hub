# Changelog

## Dashboard without a password (0.4.x)

- Make the dashboard password optional on one machine. Without `DASHBOARD_PASSWORD`, or with an empty password file, a dashboard at `http://localhost` that listens on loopback only opens directly. A password that is set still applies.
- Require a password for an HTTPS origin or any other listening address: the dashboard does not start without one.

## Models per program (0.4.x)

- Say in `GET /v1/providers` which models a job may ask Codex and Claude Code for (`models`, `defaultModel`), so that clients can choose one. The dashboard shows them in a provider's details.
- Take a model in the skill's example client: `job.mjs claude:sonnet "..."`.

## Skill for agents (0.4.x)

- Add a skill for Claude Code, Codex, Cursor and other agents: `npx skills add ianchak/local-inference-hub`. It covers setup on Linux, macOS and Windows, every configuration key, the server connection, the API, operation, and each message of the hub.
- Add two small programs to it that need Node.js only: `diagnose.mjs` looks at an installation and says what is wrong and what to do, and `job.mjs` hands over one job and prints the answer.
- Check in the tests that the skill knows every configuration key, status and error type, and that each message it explains is the hub's own.

## Plan limits of the subscription CLIs (0.4.x)

- Read how full each plan is from the CLI itself: Claude Code's `/usage` command and Codex's app server. No model runs for this, and it does not count against the plan.
- Stop at the limit: the route becomes `plan_limit`, is not `available` and refuses jobs until the limit resets. A plan that goes on with paid usage stops at 95%. The hub looks again right before a job when a plan is getting full.
- Return the limits as `plan` in `GET /v1/providers`, and show them in the dashboard with their reset times.
- Do not start a job whose CLI was signed out or reached its limit while the job was queued.

## Server connection without an open port (0.4.x)

- Add `local-inference-hub connect`: the worker opens an SSH connection to a server and keeps it open. Services there reach the hub through one Unix socket, so the worker needs no open port, certificate, firewall rule or fixed address.
- Add `scripts/connect-server.sh` for the server. It creates an account that can place the socket and do nothing else, and takes its sshd rule back if sshd does not accept or apply it.
- Show the connection in the dashboard: its state and duration, server, account and socket, reconnects and the last problem.
- Accept a hub on the same machine over plain HTTP in the native dashboard, as the hub listens by default.
- The dashboard's corner says something only when updates are paused or the hub is degraded or stopping.
- Show the dashboard with example data on the documentation site; `npm run docs:screenshot` makes the pictures.
- Test the whole way against a real OpenSSH server in CI.

## Compatibility with the installed CLIs (0.4.x)

- Pass Codex's options after its `exec` subcommand. Codex rejects `--ignore-user-config` in front of it, so every Codex job failed.
- Add `answerOnly` for Codex routes, on in the new-installation template: its file, command, web, app and image tools are switched off. Read-only mode alone still lets Codex read whatever the worker account can read.
- Ask the CLIs whether they are signed in (`codex login status`, `claude auth status`; local, no plan usage). A signed-out CLI shows as `signed_out`, is not `available` and refuses jobs before anything is reserved. A job that the CLI refuses at its plan limit makes it `plan_limit` for 15 minutes.
- Say in a failed job whether the CLI was signed out or at its plan limit, still without passing its message on.
- Do not quarantine the worker when a CLI ends by itself at the moment it is stopped.
- Test stand-ins now reject arguments the official CLIs reject.

## Deployment and CLI compatibility follow-up (0.4.x)

- Complete end-to-end Windows, provider, TLS, firewall, Docker and orchestration setup guides with exact commands.
- Preserve official Claude subscription authentication with safe/restricted mode; use bare mode only for explicitly API-billed jobs. Disable hooks and configure an empty strict MCP list, subject to managed policy.
- Extend release registry propagation verification and improve diagnostics.
- Exercise real cross-platform CLI identity, authentication selection, failure and descendant cancellation with fixture subprocesses, plus Docker credential failure and network outage recovery.

## Security and reliability hardening (0.4.x)

- Migrate ledger schema to v2 and retain idempotency tombstones after pruning job results; expired retries fail closed.
- Serialize nested CLI workspaces, recheck directory identity before dispatch, and pause all CLI routes if process-tree cancellation cannot be confirmed.
- Harden database file identity, permissions and verified backup publishing; run periodic retention maintenance even when idle.
- Retain metered reservations for ambiguous, missing or zero-cost usage, validate nested function/response shapes, and safely aggregate large telemetry.
- Preserve emergency admin availability during worker throttling, normalize literal source IPs, tighten dashboard origin checks, and bound HTTP connections/headers.
- Verify release tags and registry/GitHub artifact integrity, pin GitHub Actions, and add adversarial regression tests.
- Upgrade note: take a verified backup before starting the new worker; older releases cannot read schema v2.

## Automatic release series

- Every successful main push builds and tests a distinct npm package, publishes via GitHub OIDC, and creates a tagged GitHub release with the identical tarball. Failed runs cannot release; reruns verify immutable artifact integrity.

## 0.4.0

- Public npm-ready CLI package with precompiled gateway and dashboard, safe initialization, start/dashboard commands and verified SQLite backups.
- Installed-tarball smoke tests on Windows and Ubuntu, with no paid provider calls or development dependencies.
- Opt-in, provenance-enabled npm release workflow using trusted publishing; no persistent npm credentials in GitHub Actions.

## 0.3.1

- Cancel queued jobs immediately when their provider is paused, including when a running job holds the execution lock.
- Show exhausted route-specific limits, minimum dollar reservations, and outstanding prior-day spend in readiness.
- Preserve reservations for provider error envelopes and failed streams even when upstream HTTP status is 200.
- Parse multiline SSE events and reject invalid success markers; discard implausible token telemetry.
- Retry ledger retention cleanup after rolled-back admissions; avoid contradictory settlement attempts after ledger failure.
- Validate dashboard upstream response contracts, keep stale snapshots visible, and disable budget editing until the hub recovers.
- Reject path-reserved identifiers; improve browser and backend resilience coverage.
- Adopt MIT licensing and add community, security and contribution resources.

## 0.3.0

- Separate Docker-hosted React dashboard, scoped dashboard token, password sessions, provider usage, editable budgets, job metadata and usage charts.
- Docker, Chromium, Windows and Ubuntu CI.

## 0.2.0

- Durable SQLite usage and job ledger, transactional budget reservation and settlement, audit and reconciliation, metrics, recovery, idempotency and online backup.

## 0.1.0

- Trusted-LAN native CLI delegation and allowlisted OpenAI-compatible inference gateway.
