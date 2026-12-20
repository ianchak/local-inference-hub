# npm distribution and releases

The MIT-licensed `local-inference-hub` npm package is a standalone CLI application, not a JavaScript SDK. Its HTTP API is unchanged. The package requires Node.js 24+ and ships compiled JavaScript, the built dashboard and configuration examples. Codex and Claude Code are separately installed official tools; they are not bundled, signed in automatically or shared with other users.

## Install

Install the latest public release with:

```sh
npm install -g local-inference-hub
local-inference-hub --version
local-inference-hub --help
```

Alternatively, download the npm tarball asset from a [GitHub release](https://github.com/ianchak/local-inference-hub/releases) or the verified `npm-package` artifact from a successful CI run (extract that artifact first). Install with `npm install -g ./local-inference-hub.tgz`. Use a trusted build from this repository, not a third-party archive. The CI artifact also works before the first registry release.

Create a private working directory, enter it and run `local-inference-hub init`. The command does not overwrite existing configuration, does not print tokens, and disables all routes. It creates a loopback-only configuration and independent worker, admin and dashboard credentials. On Windows protect the directory with restrictive NTFS ACLs; on POSIX the two files are created with mode 0600. Never commit `.env` or agent data. Create a dedicated workspace and edit the JSON file according to the [README](../README.md) and [Windows deployment guide](windows.md).

Run `local-inference-hub start` from that directory. The working directory determines relative database and configuration paths (or set `GATEWAY_CONFIG` to an explicit file). On Windows, use Task Scheduler with the installed command shim and that working directory under your dedicated non-admin worker account; verify the exact shim location with `Get-Command local-inference-hub -All`. For firewall setup, the script shipped in the package can be found under the global npm root: `$(npm root -g)\local-inference-hub\scripts\configure-firewall.ps1`. Review and follow the [firewall instructions](dashboard.md); no installer changes firewall rules, credentials or other system settings.

## Dashboard

The Docker Compose dashboard remains the recommended isolated deployment; use the [repository Docker instructions](dashboard.md), which build from the source checkout. The CLI also offers a native dashboard. Make a separate private dashboard directory, create `.env.dashboard` and set:

```dotenv
HUB_URL=https://your-trusted-hub-host:8787
DASHBOARD_ORIGIN=http://localhost:8788
DASHBOARD_HOST=127.0.0.1
DASHBOARD_PORT=8788
DASHBOARD_HUB_TOKEN=replace-with-scoped-worker-dashboard-token
DASHBOARD_PASSWORD=replace-with-a-different-random-32-character-secret
```

Set `NODE_EXTRA_CA_CERTS` to the trusted gateway CA PEM in the environment **before** starting Node if it is not publicly trusted. Do not disable TLS verification. From the dashboard directory run `local-inference-hub dashboard`. Open http://localhost:8788/dashboard/ using a local browser or SSH tunnel. For remote browser access, configure the HTTPS reverse proxy and exact origin as described in the dashboard deployment guide.

## Upgrades and backups

Run `local-inference-hub backup` (optional explicit new output filename) from the worker directory before upgrading. Keep the same private state directory after stopping the worker, install the new version, review migration notes, and restart. Schema v2 migrates the ledger on startup, preserving still-retained legacy idempotency keys independently of result pruning. Older workers cannot open the migrated database. Take a verified backup before upgrading and do not restore an older ledger until subsequent spend and workspace operations have been reconciled. A global npm upgrade never deletes the user state directory. See [budget operations](budgets.md) for reconciliation and backup precautions.

## Maintainer release procedure

The initial 0.4.0 release is manual: the authorized npm account must claim the unscoped name (verify availability immediately before publishing). Sign in with `npm login` on your own secure machine, enable account 2FA, verify `npm whoami`, and publish the exact verified tarball: `npm publish ./local-inference-hub.tgz --access public`. Never share a token, login cookie or OTP with others.

For automatic releases, configure npm's GitHub Actions trusted publisher: owner `ianchak`, repository `local-inference-hub`, workflow `publish.yml`, environment `npm`, direct publish permission. The GitHub environment allows only the main branch. Complete a successful OIDC publish within npm's trusted-publisher validation period; no `NPM_TOKEN` is needed. The initial manual release must succeed before configuring trust.

After setup, every push to main runs all CI jobs, on Windows/Ubuntu, Docker and Chromium. Only successful runs build an exact versioned tarball, verify its fresh installation, publish it with OIDC provenance, and attach it to a matching GitHub release and source-commit tag. Concurrent release runs queue in GitHub Actions (up to 100 pending). Rerun a failed workflow after addressing the failure; never disable the verification gates or delete a published npm version.

### Versioning

The checked-in package.json/package-lock.json version is a **release-series baseline**. The release workflow adds its monotonically increasing GitHub Actions run number to the baseline patch number in the build workspace without committing changes or pushing a version-bump commit back to main. Example: baseline 0.4.0, run 7 → 0.4.7. Failed runs can create gaps; reruns retain the same number. When deliberately changing major/minor series, update the baseline in both files. Use release notes for semantic breaking changes and review them before merging.

If a retry finds its version already in npm, it verifies the registry's immutable tarball integrity and creates any missing matching GitHub release. An older build cannot move the latest dist-tag backwards; it receives a build-number tag instead. A mismatch fails closed and must be investigated. Release GitHub tags point at the actual source SHA, not at a moving main branch.

References: [npm public packages](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/), [trusted publishing](https://docs.npmjs.com/trusted-publishers/), [GitHub Actions concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
