# Changelog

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
