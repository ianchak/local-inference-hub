# When something does not work

Run the diagnosis script first: it finds most of what follows.

```sh
node <this skill's directory>/scripts/diagnose.mjs <state directory>
```

- [It does not start](#it-does-not-start)
- [A route is not available](#a-route-is-not-available)
- [A request is refused](#a-request-is-refused)
- [A job fails](#a-job-fails)
- [Signed in, but the hub says signed out](#signed-in-but-the-hub-says-signed-out)
- [Degraded](#degraded)
- [The dashboard](#the-dashboard)
- [The server connection](#the-server-connection)

## It does not start

`local-inference-hub start` prints the reason and ends. A configuration it refuses is printed as a list with `path` and `message`; `Unrecognized key` is a typing mistake or a key in the wrong place.

| Message | What to do |
| - | - |
| `Node.js 24 or newer is required.` | Install it, and start the hub with it. Services and tasks may use another Node.js than the terminal |
| `Provide a gateway bearer token of at least 32 characters` | `start` ran outside the state directory, `.env` is missing, or it begins with a byte order mark (Windows PowerShell 5): save it as UTF-8 without one |
| `Dashboard token must be distinct and at least 32 characters` | Give each token in `.env` its own random value |
| `Another gateway instance owns this database` | The hub already runs, perhaps as a service or task. Use that one, or stop it. Leave the lock file alone |
| `Database schema is newer than this gateway` | An older version was installed over a newer one. Install the newer one again |
| `Ledger files must be regular files without symbolic or hard links` | Put the database in a normal local directory |
| `A budget provider billing type cannot change; configure a new ID` | Undo the change of `billing`, or add a budget with a new name and point the route to it |
| `Use native executable or Node executable with a fixed JS entry; shell wrappers are not allowed` | `executable` is a `.cmd`, `.bat` or `.ps1`: see [configuration.md](configuration.md#routes-for-codex-and-claude-code) |
| `Non-loopback listeners require allowedIps and TLS (or explicit allowInsecureLanHttp).` | Go back to `127.0.0.1` and take the server connection, or finish the TLS setup: [remote-access.md](remote-access.md) |
| `requires a configured budget provider` | The route's `budgetProvider` has no entry in `budgets` |
| `Subscription CLI uses its own official login, not credential environment overrides` | Set `authEnv` to `[]` |
| `Metered inference requires pricing, API key and HTTPS upstream` | Complete the entry in `models` |
| `Local zero-cost models must use a loopback HTTP upstream` | A `local` budget works with `http://127.0.0.1` only |
| `Refusing to overwrite gateway.config.json or .env; use a new directory.` | `init` ran in a state directory that exists: keep it |

- `EADDRINUSE`: the port is taken, usually by a hub that already runs. Otherwise change `port`, and `HUB_URL` of the dashboard.
- `ENOENT ... gateway.config.json`: `start` ran outside the state directory.

## A route is not available

`GET /v1/providers` and the dashboard give one status per route:

| Status | Meaning | What to do |
| - | - | - |
| `configured` | Available | |
| `paused` | Paused by the operator, or by the hub after a hard stop | [Resume it](operations.md#resume-a-source-after-a-hard-stop) |
| `budget_exhausted` | One of the hub's own limits is used up: per day or month, for the route or its budget | Wait for midnight UTC or the first of the month, or [raise the limit that counts](operations.md#pause-a-source-or-change-its-limits) |
| `signed_out` | The program is not signed in in the hub's account | The user runs `codex login` or `claude auth login` |
| `plan_limit` | The plan is used up; `plan` says until when | Use another source. It comes back by itself |
| `missing_configuration` | There is no file at `executable`, or the API key's variable is not set | Correct it and restart |
| `ledger_unavailable` | The database failed | [Degraded](#degraded) |

A route that is missing in the list is not `enabled`, or the gateway was not restarted since.

## A request is refused

| Message | Status and type | What to do |
| - | - | - |
| `Unauthorized` | 401 | Use `GATEWAY_TOKEN`. After a change of `.env`, restart the gateway |
| `Admin token required` | 403 | Limits are changed with `GATEWAY_ADMIN_TOKEN`, or in the dashboard |
| `Client IP is not allowed` | 403 | Add the address that the hub sees to `allowedIps`: [remote-access.md](remote-access.md#lan-listener-with-tls) |
| `Gateway request limit reached` | 429 | Clients poll too often, together more than `requestsPerMinute` |
| `Provider is paused` | 429 `budget_exceeded` | Not a used-up limit: resume the source, see above |
| `Provider request budget exhausted` | 429 `budget_exceeded` | `dailyRequests` or `monthlyRequests` of the budget |
| `Route daily request limit exhausted` | 429 `budget_exceeded` | `dailyJobLimit` or `dailyRequestLimit` of the route |
| `Provider dollar budget exhausted` | 429 `budget_exceeded` | `dailyUsd` or `monthlyUsd`. The template has 0 |
| `CLI provider has reached its plan limit` | 429 `cli_plan_limit` | Wait for the reset, or use another source |
| `CLI provider is not signed in on this worker` | 503 `cli_signed_out` | The user signs in on the worker |
| `CLI provider is disabled` | 503 | Set `enabled` and restart |
| `Project is not allowlisted` | 400 | `project` is a name from `workspaces`, not a path |
| `Configured workspace is unavailable` | 503 | The directory does not exist |
| `Model is not allowlisted` | 400 | Leave `model` out, or add it to the route's `models` |
| `Timeout exceeds configured maximum` | 400 | `timeout` is more than `maxJobSeconds` |
| `Idempotency-Key was already used for a different request` | 409 | A new task needs a new key |
| `Previous job result expired` | 409 `job_result_expired` | The job ran long ago and its answer is gone. It is not run again under this key |
| `Job queue is full` | 429 | Wait, or raise `maxQueued` |
| `Inference model not available` | 404 | `model` is a name from `models` that is `enabled` |
| `Upstream inference unavailable` | 502 | The model server does not run at `baseUrl` |
| `Upstream inference failed` | 502 or 429 | The model server or API refused. Its status is in the message |
| `Upstream request timed out or disconnected` | 504 | Slower than `inferenceTimeoutSeconds` |

Every other refusal has the type `gateway_error` and says what is wrong.

## A job fails

`GET /v1/jobs/<id>` has the reason in `error`. The program's own message is never passed on, because it can contain account details.

| Message | What to do |
| - | - |
| `is not signed in on this worker` | The user signs in on the worker |
| `has reached its plan limit` | Reached while the job waited or ran. Try again after the reset |
| `CLI launch failed; check executable and worker account` | The file exists but does not start: wrong architecture, no permission, or a script without its interpreter |
| `CLI returned a nonzero exit status` | Run the program by hand, see below |
| `CLI response could not be parsed or provider reported failure` | The same |
| `Codex did not return a completed answer` | The same |
| `CLI output exceeded limit` | Ask for a shorter answer |
| `Queue wait deadline exceeded` | It waited longer than `maxQueueWaitSeconds`. One job at a time runs per program |
| `Worker stopped before completing the job` | The hub was stopped hard. See `paused` above |

To see the program's own message, run it as the hub does, in the same account and with an empty directory as the current one. It uses the plan:

```sh
echo "Reply with: OK" | codex exec --ignore-user-config --json --ephemeral --sandbox read-only --skip-git-repo-check -
echo "Reply with: OK" | claude --safe-mode --restricted --no-session-persistence --tools "" --max-turns 1 --output-format json -p
```

An unknown option means that the program is too old, or newer than this hub. Update both. Codex refuses to start when it does not know one of the tools that `answerOnly` switches off: update the hub instead of turning `answerOnly` off.

## Signed in, but the hub says signed out

The hub starts the programs in its own account and passes only a few environment variables on, among them `HOME`, `USERPROFILE`, `CODEX_HOME` and `CLAUDE_CONFIG_DIR`. Compare:

- **Another account.** The hub runs as a service or as another user. Sign in there.
- **Another program.** `executable` is not the one the terminal starts: compare it with `command -v codex` or `Get-Command codex -All`.
- **Another home.** `CODEX_HOME` or `CLAUDE_CONFIG_DIR` is set in the terminal only. Set it for the hub too.
- **An API key instead of a sign-in.** `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` in the terminal are not passed on.

## Degraded

`/health` answers `degraded` with 503, and new work is refused with `Gateway is shutting down or ledger unavailable`. Two causes:

- **The database could not be written:** the disk is full, a permission changed, or it is on a network or synchronised drive.
- **A program could not be ended** (`CLI termination could not be confirmed`). The hub then paused every program, so that an old one cannot write next to a new one.

Read the last lines of its output, remove the cause, restart it, and [resume the sources](operations.md#resume-a-source-after-a-hard-stop). If the database is damaged, stop, keep all its files, and restore a backup.

## The dashboard

| Message | What to do |
| - | - |
| `Hub unreachable; check connectivity and TLS trust` | The gateway does not run, `HUB_URL` is wrong, or the CA is unknown (`NODE_EXTRA_CA_CERTS`) |
| `Hub rejected the dashboard request; check credentials and IP allowlist` | `DASHBOARD_HUB_TOKEN` is not the hub's `GATEWAY_DASHBOARD_TOKEN` |
| `Hub returned an incompatible response; check worker version` | Dashboard and hub have different versions: update both |
| `HUB_URL must be an HTTPS origin without credentials or path` | Give the address without `/v1`. HTTP works on the same machine only |
| `Invalid dashboard host` | Open exactly the address in `DASHBOARD_ORIGIN`: `localhost` is not `127.0.0.1` |
| `Incorrect dashboard password` | It is `DASHBOARD_PASSWORD` from `.env.dashboard`, not a token |
| `Too many sign-in attempts` | Wait five minutes |

It does not start when `DASHBOARD_HUB_TOKEN` is missing or shorter than 32 characters, or when `DASHBOARD_PASSWORD` is set and shorter. `Set DASHBOARD_PASSWORD` means that others could reach it: a password is optional only with a `localhost` origin over HTTP and a loopback `DASHBOARD_HOST`.

## The server connection

`local-inference-hub connect` prints each change, and the dashboard shows the last problem.

| Message | What to do |
| - | - |
| `the server refused the key` | `--from` of the setup on the server must cover the address that the server sees. `sudo journalctl -u ssh` there shows it |
| `the server did not allow the socket` | `--socket` here must be the server's `--dir` with `/hub.sock` |
| `the server does not have the host key you confirmed` | Was the server reinstalled? Then set it up again on both sides. If not, do not connect |
| `other accounts can read the connection key` | Restrict the state directory to its owner, as in [setup.md](setup.md) |
| `the server cannot be reached` | Its address, or a firewall between the two: SSH must be allowed from the worker |
| `the connection to the server was lost` | It comes back by itself within a minute |
| `The connection is already open in another process` | `connect` already runs, perhaps as a service |
| `The connection leads to a loopback listener, and SSH encrypts it` | Set `host` to `127.0.0.1` and remove `tls` |

On the server, a refused connection to the socket means that the worker is away. "Permission denied" means that the service is not in the group given with `--group`. A container that sees an old socket has the socket mounted instead of its folder.

## Still open

Ask in the [discussions](https://github.com/ianchak/local-inference-hub/discussions), or [report a bug](https://github.com/ianchak/local-inference-hub/issues/new/choose) with the output of the diagnosis script. It contains file paths, addresses and version numbers, but no credentials: look through it first.
