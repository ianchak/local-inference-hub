# npm distribution and releases

The MIT-licensed `local-inference-hub` npm package is a standalone CLI application, not a JavaScript SDK. Its HTTP API is unchanged. The package requires Node.js 24+ and ships compiled JavaScript, the built dashboard and configuration examples. Codex and Claude Code are separately installed official tools; they are not bundled, signed in automatically or shared with other users.

## Install

After a release is on the public npm registry, install it with:

```sh
npm install -g local-inference-hub@0.4.0
local-inference-hub --version
local-inference-hub --help
```

Alternatively, download the verified `npm-package` artifact from a successful CI run, extract its tarball, and install it with `npm install -g ./local-inference-hub.tgz`. Use a trusted build from this repository, not a third-party archive. This also works before the first registry release.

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

Run `local-inference-hub backup` (optional explicit new output filename) from the worker directory before upgrading. Keep the same private state directory after stopping the worker, install the new version, review migration notes, and restart. A global npm upgrade never deletes the user state directory. See [budget operations](budgets.md) for reconciliation and backup precautions.

## Maintainer release procedure

1. Bump package.json and package-lock.json together; update CHANGELOG.md.
2. Run `npm ci`, `npm test`, and `npm run test:package`. CI runs the same built-tarball installation test on Windows and Ubuntu; the Ubuntu tarball is uploaded as an artifact.
3. For the **first** npm publication, the authorized npm account must claim the unscoped name (verify availability immediately before publishing). Sign in with `npm login` on your own secure machine, enable account 2FA, verify `npm whoami`, and publish the exact verified tarball: `npm publish ./local-inference-hub.tgz --access public`. Never share a token, login cookie or OTP with others.
4. In package settings on npmjs.com, configure a GitHub Actions trusted publisher: owner `ianchak`, repository `local-inference-hub`, workflow `publish.yml`, environment `npm`. Configure the matching GitHub environment to restrict deployments to main and require maintainer approval where available. Grant direct publish permission (or use a separately reviewed staged workflow). Complete publisher setup within npm's validation period. No `NPM_TOKEN` is needed.
5. For subsequent releases, run **Publish npm package** manually from main with the exact version. The workflow audits, tests, packs and installs the package, then publishes that exact archive with provenance via OIDC. No pull request or fork publish trigger exists. Review the release on npmjs.com and verify `npm view local-inference-hub version` before announcing it. Do not republish a version.

References: [npm public packages](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/) and [trusted publishing](https://docs.npmjs.com/trusted-publishers/).
