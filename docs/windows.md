# Windows deployment

1. Create a dedicated non-administrator account or isolated VM for this worker. Install dependencies and authenticate officially while logged in as this identity. Verify `codex exec --help` and `claude --help`. The current adapter uses Codex JSONL, and Claude JSON print mode with bare, restricted and no-tools flags. Check these against your installed CLI; if unsupported, update it or leave that provider disabled.
2. Run `npm start` locally and execute one smoke test per enabled CLI. Check actual billing and returned results before automation.
3. Reserve a LAN IP through your router. Set `host` to that interface's IP, `allowedIps` to the studio server's observed source IP(s), and configure TLS using PEM key and certificate paths:
   ```json
   {
     "host": "192.0.2.10",
     "allowedIps": ["192.0.2.20"],
     "tls": {
       "keyFile": "C:\\AI\\certs\\key.pem",
       "certFile": "C:\\AI\\certs\\cert.pem"
     }
   }
   ```
   These are documentation-only addresses. Merge the fields into your existing config, replace addresses with your own, and trust the certificate on the client. Never disable client TLS verification. Plain HTTP is allowed for development only when explicitly using `allowInsecureLanHttp: true`; bearer tokens and prompts travel unencrypted in that case.
4. On Windows Defender Firewall, permit inbound TCP 8787 only from the studio server IP and on the applicable profile. Also restrict the route at the router/VLAN firewall; do not port-forward. Do not disable existing security policies.
5. Create a Task Scheduler task under the dedicated worker account: trigger At log on for the first iteration, action `powershell.exe` with `-NoProfile -File "C:\\path\\local-inference-hub\\scripts\\start.ps1"`, start in the repo root, restart on failure and do not start a parallel instance. Verify your execution policy permits the local script. For unattended boot, configure an appropriate task logon type with the worker's authorized account, or use a vetted service manager; verify the profile and CLI credential store load in that context. Do not run as LocalSystem or copy session tokens.
6. Ensure the worker stays awake if it is needed while unattended. The studio must tolerate unavailable workers and report errors rather than silently switching to paid providers.

Only the machine owner should edit .env, gateway.config.json, TLS keys and CLI configuration. Use NTFS permissions to prevent unrelated local users from reading them. The worker's own identity can still access its readable files, so do not store unrelated secrets under it.

## References

- [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)
- [Codex authentication](https://developers.openai.com/codex/auth)
- [Claude Code automation](https://code.claude.com/docs/en/headless)
- [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference)
- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)

## Persistent state, recovery, upgrade

Merge the new example budget/provider entries before enabling any route. Metered budgets start at zero. Generate a separate random admin token for direct operator API use. For the Docker dashboard use a distinct GATEWAY_DASHBOARD_TOKEN with only metadata and budget-update permissions. See [Docker dashboard setup](dashboard.md) for the firewall script, source scope, and certificate configuration. Keep all runtime files and backup files out of Git.

Store the database on a local NTFS volume (not OneDrive, SMB or other network share). Use restrictive NTFS ACLs on the data directory as well as credentials. The gateway holds an exclusive lock database for its lifetime; do not delete the lock database while any instance might be running. Do not run two gateway instances against one database. Use a regular database file, not a symbolic link or hard link. Directory aliases are canonicalized before locking. The database, sidecars and lock file must stay in a private local directory.

Back up consistently with:

```powershell
npm run backup
# Optional explicit, new destination
npm run backup -- "D:\\PrivateBackups\\hub-2026-12-19.sqlite"
```

The backup script uses SQLite's online backup API, validates quick_check and publishes the verified file without overwriting an existing destination. Use a local filesystem supporting hard links (e.g. NTFS). Schema v2 migrates the ledger at startup; take a verified backup before upgrading. An older gateway cannot open a schema v2 database. Protect backups like stored agent results. Test recovery in a separate folder. Stop the worker and confirm all CLI processes exited before restoring a database; never restore an older ledger into live spend control without reconciling all spending since the backup. Retention and historical budgets use UTC dates and survive reboot.

Graceful shutdown aborts inference, cancels queued/running CLI jobs, and waits for cleanup, with a 15-second supervisor deadline. After an abrupt termination, uncertain requests are settled conservatively. If a running CLI was interrupted, its provider remains paused. If process-tree termination cannot be confirmed within the cancellation deadline, the gateway becomes unhealthy and all enabled CLI budgets are persistently paused. Check the process tree and files before restarting. Verify no orphaned Codex/Claude or descendant processes remain and inspect the relevant Git worktree before unpausing through the admin budget API. Do not blindly retry cancelled or interrupted writes.
