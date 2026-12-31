# npm distribution and releases

> **Your agent can do this.** Run `npx skills add ianchak/local-inference-hub`, then ask it: "Set up Local Inference Hub on this machine." [More about the skill](skill.md).

The MIT-licensed `local-inference-hub` npm package is a standalone CLI application, not a JavaScript SDK. Its HTTP API is unchanged. The package requires Node.js 24+ and ships compiled JavaScript, the built dashboard and configuration examples. Codex and Claude Code are separately installed official tools; they are not bundled, signed in automatically or shared with other users.

## Select your deployment

For the recommended desktop-and-LAN-server topology, follow this sequence in order:

1. [Windows worker: full installation](windows.md) — prerequisites, provider authentication, private state, executable paths, local test, certificates, DHCP/firewall, HTTPS and logon startup. If only services on one server use the hub, [connect out to it](connect.md) instead of opening a port.
2. [Provider configuration](providers.md) — local llama.cpp, paid API models, or official CLI job routes.
3. [Docker dashboard](dashboard.md) — Linux host, credentials, Compose and secure browser access.
4. [Hermes/client integration](hermes.md) — verify connectivity, send requests, poll jobs and cancel safely.
5. [Budget operations](budgets.md) — set limits, observe real usage, test recovery.

The commands below are the portable package quick start. On Windows PowerShell, use `npm.cmd` and `local-inference-hub.cmd` if your execution policy blocks PowerShell shims.

## Install

Install the latest public release with:

```sh
npm install -g local-inference-hub
local-inference-hub --version
local-inference-hub --help
```

Alternatively, download the npm tarball asset from a [GitHub release](https://github.com/ianchak/local-inference-hub/releases) or the verified `npm-package` artifact from a successful CI run (extract that artifact first). Install with `npm install -g ./local-inference-hub.tgz`. Use a trusted build from this repository, not a third-party archive. The CI artifact also works before the first registry release.

On Linux/macOS, create the private state directory and initialize it:

```bash
umask 077
mkdir -m 700 "$HOME/local-inference-hub-state"
cd "$HOME/local-inference-hub-state"
local-inference-hub init
mkdir -m 700 sandbox
```

On Windows use the ACL and initialization commands in the step-by-step Windows guide. For either OS, the command does not overwrite existing configuration, does not print tokens, and disables all routes. It creates a loopback-only configuration and independent worker, admin and dashboard credentials. On Windows protect the directory with restrictive NTFS ACLs; on POSIX the two files are created with mode 0600. Never commit `.env` or agent data. Create a dedicated workspace and edit the JSON file according to the [README](../README.md) and [Windows deployment guide](windows.md).

Run `local-inference-hub start` from that directory. The working directory determines relative database and configuration paths (or set `GATEWAY_CONFIG` to an explicit file). On Windows, use the [Task Scheduler commands](windows.md#7-start-at-windows-logon) with Node and the installed JS entry point and that working directory under your dedicated non-admin worker account. For firewall setup, the script shipped in the package can be found under the global npm root: `$(npm root -g)\local-inference-hub\scripts\configure-firewall.ps1`. Review and follow the [firewall instructions](dashboard.md); no installer changes firewall rules, credentials or other system settings.

## Dashboard

The Docker Compose dashboard remains the recommended isolated deployment; use the [repository Docker instructions](dashboard.md), which build from the source checkout. The CLI also offers a native dashboard. Make a separate private dashboard directory, create `.env.dashboard` and set:

```dotenv
HUB_URL=https://your-trusted-hub-host:8787
DASHBOARD_ORIGIN=http://localhost:8788
DASHBOARD_HOST=127.0.0.1
DASHBOARD_PORT=8788
DASHBOARD_HUB_TOKEN=replace-with-scoped-worker-dashboard-token
# Optional on this machine: DASHBOARD_PASSWORD=replace-with-a-different-random-32-character-secret
```

Without `DASHBOARD_PASSWORD` the dashboard opens directly, for everyone who uses this machine. Set one of at least 32 characters if others use it too. It is required when `DASHBOARD_ORIGIN` is HTTPS or `DASHBOARD_HOST` is not loopback: the dashboard does not start without it.

For a hub on the same machine with its default loopback listener, use `HUB_URL=http://127.0.0.1:8787`; plain HTTP is accepted only there. Otherwise set `NODE_EXTRA_CA_CERTS` to the trusted gateway CA PEM in the environment **before** starting Node if it is not publicly trusted. Do not disable TLS verification. From the dashboard directory run `local-inference-hub dashboard`. Open http://localhost:8788/dashboard/ using a local browser or SSH tunnel. For remote browser access, set a password and configure the HTTPS reverse proxy and exact origin as described in the dashboard deployment guide.

## Upgrades and backups

Run `local-inference-hub backup` (optional explicit new output filename) from the worker directory before upgrading. Keep the same private state directory after stopping the worker, install the new version, review migration notes, and restart. Schema v2 migrates the ledger on startup, preserving still-retained legacy idempotency keys independently of result pruning. Older workers cannot open the migrated database. Take a verified backup before upgrading and do not restore an older ledger until subsequent spend and workspace operations have been reconciled. A global npm upgrade never deletes the user state directory. See [budget operations](budgets.md) for reconciliation and backup precautions.

### Verify and upgrade an existing Windows worker

Follow the [Windows recovery precautions](windows.md) first. Use the same private state directory and account. Before an upgrade, pause admissions from the dashboard, wait for or cancel work safely, and take a verified backup (do not overwrite an existing backup):

```powershell
Set-Location (Join-Path $env:USERPROFILE 'local-inference-hub-state')
local-inference-hub.cmd --version
local-inference-hub.cmd backup
# Save the printed backup path in your private maintenance notes.
# Stop the foreground worker with Ctrl+C, or the configured scheduled task:
Stop-ScheduledTask -TaskName 'LocalInferenceHub'
# Verify no old worker/provider processes remain before replacing binaries.
npm.cmd install -g local-inference-hub@latest
local-inference-hub.cmd --version
Start-ScheduledTask -TaskName 'LocalInferenceHub'
```

If not using Task Scheduler, run `local-inference-hub.cmd start` in the same directory instead. Confirm health/readiness using the HTTPS client commands, inspect the dashboard for the original budget state, and resume the intended limits only after reviewing any interrupted jobs. Back up the matching configuration and necessary secrets in your approved encrypted backup store. Preserve the same working directory across versions.

### Inspect a backup and plan rollback

The backup command verifies SQLite `quick_check` before publication. To additionally inspect an isolated backup without starting a gateway, copy it to a private local folder and open it read-only with Node.js 24+:

```powershell
$backup = 'D:\PrivateBackups\hub-before-upgrade.sqlite' # actual backup path
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(db.prepare('PRAGMA quick_check').get());console.log(db.prepare('PRAGMA user_version').get());db.close()" $backup
```

Expected `quick_check` is `ok`. Never edit `user_version` to bypass a schema mismatch. A backup from an older version may have a different schema. Reinstalling an earlier npm version alone is **not** a schema rollback. Verify the backup's version, matching configuration and spend since the snapshot. If restoration is explicitly authorized, stop the worker and confirm that all descendants stopped, archive the current database **and its sidecars/lock files together** outside the active state directory, and restore only the verified backup to the configured path on local storage. Do not mix sidecars from two databases. Keep the network listener blocked and routes disabled until accounting and worktree changes since the backup have been reconciled. A dedicated recovery environment is preferred. Do not resume a stale ledger merely to regain budget.

## Maintainer release procedure

The initial 0.4.0 release is manual: the authorized npm account must claim the unscoped name (verify availability immediately before publishing). Sign in with `npm login` on your own secure machine, enable account 2FA, verify `npm whoami`, and publish the exact verified tarball: `npm publish ./local-inference-hub.tgz --access public`. Never share a token, login cookie or OTP with others.

For automatic releases, configure npm's GitHub Actions trusted publisher: owner `ianchak`, repository `local-inference-hub`, workflow `publish.yml`, environment `npm`, direct publish permission. The GitHub environment allows only the main branch. Complete a successful OIDC publish within npm's trusted-publisher validation period; no `NPM_TOKEN` is needed. The initial manual release must succeed before configuring trust.

After setup, every push to main runs all CI jobs, on Windows/Ubuntu, Docker and Chromium. Only successful runs build an exact versioned tarball, verify its fresh installation, publish it with OIDC provenance, and attach it to a matching GitHub release and source-commit tag. Concurrent release runs queue in GitHub Actions (up to 100 pending). Rerun a failed workflow after addressing the failure; never disable the verification gates or delete a published npm version.

### Versioning

The checked-in package.json/package-lock.json version is a **release-series baseline**. The release workflow adds its monotonically increasing GitHub Actions run number to the baseline patch number in the build workspace without committing changes or pushing a version-bump commit back to main. Example: baseline 0.4.0, run 7 → 0.4.7. Failed runs can create gaps; reruns retain the same number. When deliberately changing major/minor series, update the baseline in both files. Use release notes for semantic breaking changes and review them before merging.

If a retry finds its version already in npm, it verifies the registry's immutable tarball integrity and creates any missing matching GitHub release. An older build cannot move the latest dist-tag backwards; it receives a build-number tag instead. A mismatch fails closed and must be investigated. Release GitHub tags point at the actual source SHA, not at a moving main branch.

References: [npm public packages](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/), [trusted publishing](https://docs.npmjs.com/trusted-publishers/), [GitHub Actions concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
