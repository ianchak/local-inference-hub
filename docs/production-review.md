# Production-hardening review

Scope: single-operator LAN worker, not a public hosted API.

| Original risk | Severity | Mitigation in 0.2 |
|---|---|---|
| Restart erased accounting and job status | High | Durable SQLite WAL ledger, full synchronous commits, persistent job views and conservative startup reconciliation |
| Concurrent calls could double-spend a provider cap | High | Provider-wide atomic reservation checks with integer microdollars |
| No monetary accounting on streaming / failures | High | Parse final usage frames; estimate from configured tariff; retain reserve when incomplete; explicit reconciliation audit |
| Multiple aliases could evade a provider-wide cap | High | Required explicit budget mapping, shared daily/monthly caps and per-route ceilings |
| Unrestricted budget changes | High | Distinct admin token, strict validated full-policy replacement, durable old/new audit |
| Unsafe retries of code-modifying jobs | High | Durable idempotency key, required by default for writes; no crash replay; interrupted CLI pauses provider |
| Unbounded queued wait/result retention | Medium | Queue/run deadlines; output and retained-result limits; count/age pruning |
| State corruption if two worker processes share DB | High | SQLite exclusive lock on separate lock database for gateway lifetime |
| Missing health and operational telemetry | Medium | Readiness, provider status, usage/history, Prometheus-format metrics, reservation IDs, SQLite backup with quick_check |
| Weak metered request cost assumptions | High | Text/function-only routes, configured positive tariffs, reserve floor, conservative size/output estimate; no metered Codex CLI |
| Secrets leaking in subprocess args/logs | High | Prompt on stdin, shell=false, restricted env, request logging disabled and auth headers redacted, no raw CLI diagnostics returned |

## Residual risks / mandatory acceptance

- Automated tests are fixtures and mock providers. Test on the actual Windows desktop, under the intended Windows account, with the installed CLI versions. Verify native executable paths, authentication, reported token usage, stderr/error behavior and process-tree cancellation.
- Verify API tariff and real invoices with a small paid smoke run after setting operator-approved limits. Compare reconciliation records with provider billing. Vendor actual spend cannot be guaranteed by client-side estimates; use independent prepaid or hard billing controls.
- Disable subscription auto-reload/extra usage and verify the CLI signed-in authentication rather than a hidden Console billing configuration. The gateway cannot verify the remaining personal plan allowance.
- Test Windows reboot, sleep, graceful termination, abrupt termination, and backup restoration in a disposable workspace. After a crash, inspect processes/worktree before clearing a persisted provider pause. A Windows child process can outlive a service crash; no OS job object containment is claimed.
- Restrict worker to a dedicated account/VM, allow traffic only from studio server IP, enforce HTTPS with trusted certificate, test unauthorized calls, and store state/backups with restricted ACLs. CLI sandbox and bearer token are not multi-tenant isolation.
- Verify Windows and Linux CI on GitHub Actions. Run dependency audit and review dependency/CLI version updates before deploying.
- Configure monitoring and alerting. Schedule verified backups and an operator response for disk-full/ledger unhealthy and budget exhausted.
- Ledger is local to one worker. Aggregate budgets across multiple workers or direct Hermes calls require a central accounting service, or partition each worker's budget. Do not share the database over SMB/network disk.
- No auth/session introspection, vendor invoice API sync, exactly-once execution or automatic multi-worker failover is implemented. No claim that all vendor plan terms authorize generalized subscription proxying. Use documented CLI/SDK flows for own tasks and API keys for general inference.

Once the above is passed, release the worker into trusted LAN operations with conservative limits and gradual workload increases.

## v0.3 dashboard acceptance

Dashboard container runs without root, capabilities, CLI credentials, SQLite or writable app filesystem. It contacts only the two scoped hub endpoints over verified HTTPS. Browser sessions are separate from hub bearer authentication; host/origin checks, HttpOnly SameSite cookies, CSRF, login throttling, and optimistic budget updates are covered by tests. Deployment-specific TLS, Docker networking, Windows/UniFi firewall rules, and actual provider behavior still require acceptance on the target machines. See [Dashboard deployment](dashboard.md).


## v0.3.1 adversarial regression review

Tested pause/resume during queued work, route-specific ceilings and insufficient reservation balance, deceptive HTTP-200 errors, multiline and failed SSE, rollover maintenance rollback, implausible usage, path-reserved IDs and incompatible dashboard upstream responses. The browser test additionally disconnects the hub, checks stale-data protection, supplies an incompatible response, and verifies recovery. Actual provider/OS/network acceptance remains required.


## Security and reliability follow-up (0.4.x)

| Risk | Mitigation |
|---|---|
| Duplicate workspace mutation after result eviction | Schema v2 stores idempotency tombstones for the ledger retention period, independent of stored result size/count; expired results return HTTP 409 |
| Concurrent overlapping or replaced workspace directories | Ancestor/descendant locking across CLI providers, canonical path and directory identity checked again before dispatch |
| Ambiguous cancellation or orphaned processes | Bounded kill confirmation; unhealthy gateway and durable CLI pause on uncertainty; close event streams during shutdown |
| Alternate ledger paths or partial backups | Canonical parent paths, rejection of symlinks/hard links, private file creation and exclusive publication of integrity-checked backup |
| Ambiguous metered responses and invalid nested request shapes | Conservative settlement, nondecreasing final usage validation, stricter text/function request contract and safe aggregation of large telemetry |
| Control plane unavailable under worker traffic | Independent admin request allowance, explicit 503 unhealthy status, bounded HTTP connections and header deadlines |
| A stolen connection key, or an SSH rule wider than intended | The account of a [server connection](connect.md) can place one socket and nothing else, from one address; the effective sshd configuration is checked before use, and CI tries the key against a real OpenSSH server |
| Build and release artifact substitution | Pin Actions by commit, discard checkout credentials, verify registry digest, release source tag and downloaded GitHub asset |

The schema migration is automatic and intentionally prevents downgrade to pre-v2 workers. Existing keys already pruned by an older release cannot be reconstructed. Back up first. CLI cancellation is not an OS job object; detached processes, directory replacement after dispatch and filesystem access beyond the intended workspace still require a dedicated user/VM and target-system acceptance. This remains a single-operator trusted-LAN service, not a multi-tenant security boundary.
