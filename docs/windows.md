# Windows worker: step-by-step installation

> **Your agent can do this.** Run `npx skills add ianchak/local-inference-hub`, then ask it: "Set up Local Inference Hub on this Windows PC, or guide me through it." [More about the skill](skill.md).

This walkthrough installs the native worker (Node.js and official CLIs) on a Windows desktop. It is the recommended setup for a Windows worker and a Linux orchestration/dashboard host. Run the numbered sections in order. You do not need Docker on Windows; the isolated dashboard runs separately on Linux.

## 1. Prepare the worker account and software

Create a dedicated **standard (non-administrator)** Windows user or isolated VM and log in as that user. Install [Node.js 24 LTS or newer](https://nodejs.org/en/download) using the Windows MSI, and [Git for Windows](https://git-scm.com/download/win). Use their official signed installers. Open a new PowerShell window; verify the installation:

```powershell
node --version
npm.cmd --version
git --version
whoami
```

Install the hub in this account. The `.cmd` npm shim works in PowerShell even where execution policy rejects npm's `.ps1` shim. Do not weaken the machine's execution policy.

```powershell
npm.cmd install -g local-inference-hub
local-inference-hub.cmd --version
local-inference-hub.cmd --help
```

Set up a **new, private** directory in the worker profile, outside your game repositories. The following variables are used throughout this guide; re-create them if you open another PowerShell window.

```powershell
$state = Join-Path $env:USERPROFILE 'local-inference-hub-state'
if (Test-Path $state) { throw 'Choose a new directory or use your existing state intact.' }
New-Item -ItemType Directory -Path $state | Out-Null
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $state /inheritance:r /grant:r "${account}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'
if ($LASTEXITCODE -ne 0) { throw 'Could not restrict the state directory ACL.' }
Set-Location $state
local-inference-hub.cmd init
New-Item -ItemType Directory -Path sandbox | Out-Null
```

`init` creates `gateway.config.json` and a private `.env` with three independent random keys: the worker token, admin token and dashboard token. All routes start disabled. Never run `init` against an existing installation or copy credentials into a game repository. Inspect the ACL using `icacls $state`.

## 2. Install and authenticate the official CLIs

Skip a provider if you do not need it. Only authenticate under the account that will actually run the worker. Follow the provider's [Codex installation guide](https://developers.openai.com/codex/cli) and [Claude Code installation guide](https://code.claude.com/docs/en/setup). For example:

```powershell
npm.cmd install -g @openai/codex
# Official Claude Code native installer; review its official installation page first.
winget install --id Anthropic.ClaudeCode -e --source winget
```

If Winget is unavailable, the Claude installation guide provides the official PowerShell installer. Open a fresh terminal after installation. Sign in using the provider's own UI, select your eligible subscription rather than API billing, and verify login. Do not share or extract the provider's login files.

```powershell
codex login
codex login status
codex --version
codex exec --help
claude auth login
claude auth status --text
claude --version
claude --help
```

Use a current Claude release that supports `--safe-mode`, `--restricted`, `--strict-mcp-config`, `--no-session-persistence` and `--tools`. A subscription job must not use `--bare`, which requires API-style authentication. Version 0.4.4 and later use safe mode and restricted tools for subscription jobs; managed policy still applies. Older releases used bare mode for Claude jobs, so upgrade before attempting Claude subscription setup. Never disable managed security settings. Check the current CLI flags after upgrading and leave any incompatible provider disabled. Official provider terms, permitted automation, subscription limits and paid overage settings remain your responsibility.

## 3. Configure the routes and test on loopback

Discover the actual executable paths. The executable must be native (usually an `.exe`), or Node with the fixed JS entry point of an official npm installation. The gateway deliberately rejects `.cmd`, `.bat` and `.ps1` executable paths and does not invoke a shell.

```powershell
Set-Location $state
Get-Command codex,claude -All | Format-Table Name,CommandType,Source
Get-Command codex.exe,claude.exe -ErrorAction SilentlyContinue
$npmRoot = npm.cmd root -g
Get-ChildItem (Join-Path $npmRoot '@openai\codex') -Filter codex.exe -Recurse -ErrorAction SilentlyContinue | Select-Object FullName
Get-ChildItem (Join-Path $npmRoot '@openai\codex\bin') -ErrorAction SilentlyContinue
```

For npm-installed Codex, prefer the official native binary if present. If the official shim points to the package's `bin/codex.js`, verify that this file exists and use `node.exe` with `prefixArgs` set to its absolute path. Inspect the package's own `package.json` `bin` field if its layout differs. Paths on disk depend on your installation, so do not blindly paste the sample strings.

Edit `gateway.config.json` in a text editor. Keep the existing fields and budgets, and change only the entries you need. These are sample paths (JSON doubles backslashes):

```json
{
  "workspaces": { "sandbox": "C:\\Users\\worker\\local-inference-hub-state\\sandbox" },
  "cli": {
    "codex": {
      "enabled": true,
      "executable": "C:\\actual\\path\\to\\codex.exe",
      "models": [],
      "allowWorkspaceWrite": false,
      "answerOnly": true,
      "dailyJobLimit": 5,
      "budgetProvider": "codex"
    },
    "claude": {
      "enabled": false,
      "executable": "C:\\actual\\path\\to\\claude.exe",
      "models": [],
      "dailyJobLimit": 5,
      "budgetProvider": "claude"
    }
  }
}
```

If using the npm JS entry point instead, replace the Codex `executable` and add `prefixArgs`:

```json
{
  "executable": "C:\\Program Files\\nodejs\\node.exe",
  "prefixArgs": ["C:\\Users\\worker\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"]
}
```

Keep `answerOnly: true` unless jobs must read the workspace and this account can read nothing private. Use actual paths; leave `models: []` for the provider's default or explicitly allowlist specific model identifiers. Enable just one route initially, leave `host` as `127.0.0.1`, and keep `allowedIps: []`. Set the subscription request allowance in `budgets`; the template values are examples, not provider credits. See [provider configuration](providers.md) for llama.cpp, API-paid models, and optional additional workspace aliases.

Start the worker in the same private state directory:

```powershell
Set-Location $state
local-inference-hub.cmd start
```

In a **second** PowerShell window, read only the worker token into the current process, check liveness/readiness, and run the installed smoke script. The last command makes one genuine provider request and uses your allowance; run it only after approving that usage. Replace `codex` with `claude` for a separately enabled Claude route.

```powershell
$state = Join-Path $env:USERPROFILE 'local-inference-hub-state'
Set-Location $state
$env:GATEWAY_TOKEN = ((Get-Content .env | Where-Object { $_ -match '^GATEWAY_TOKEN=' }) -split '=', 2)[1]
$headers = @{ Authorization = "Bearer $env:GATEWAY_TOKEN" }
Invoke-RestMethod http://127.0.0.1:8787/health -Headers $headers
Invoke-RestMethod http://127.0.0.1:8787/health/ready -Headers $headers
$smoke = Join-Path (npm.cmd root -g) 'local-inference-hub\scripts\smoke-test.ps1'
& $smoke -Provider codex -Project sandbox
Remove-Item Env:GATEWAY_TOKEN
```

If script execution is prohibited, use the manual job submission and polling commands in [Hermes integration](hermes.md) (point them at loopback for this local test). Check the returned answer and usage. Review errors before enabling the second provider and repeat the test. A healthy response alone does not prove upstream authentication. If a CLI fails, run its official login and help commands under this same identity; do not turn off security flags to force compatibility.

## 4. Reserve a LAN IP and create TLS certificates

> If only services on one server use the hub, [connect out to that server](connect.md) instead. The hub then stays on loopback, and you can skip sections 4 to 6.

Use your router's DHCP reservation feature to give the desktop a stable address. The example uses worker `192.168.1.50` and trusted Linux host `192.168.20.10`; replace both throughout. Verify the actual address and Windows network profile:

```powershell
Get-NetIPConfiguration
Get-NetConnectionProfile
```

Prefer an existing private CA or certificate from your organization's TLS process. The certificate must include the IP or DNS name clients use in its Subject Alternative Name (SAN). If you have no private CA, here is a local example using OpenSSL from Git for Windows (or an independently installed trusted OpenSSL). Run under the worker identity, in the private state directory. The private key files must never be copied to clients.

```powershell
Set-Location $state
$workerIp = '192.168.1.50' # substitute the actual reserved address
$openssl = 'C:\Program Files\Git\usr\bin\openssl.exe'
& $openssl version
New-Item -ItemType Directory -Path certs -Force | Out-Null
& $openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 3650 `
  -keyout certs/ca.key -out certs/hub-ca.pem -subj '/CN=Local Inference Hub Private CA' `
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign'
if ($LASTEXITCODE -ne 0) { throw 'CA creation failed' }
& $openssl req -new -newkey rsa:2048 -nodes -keyout certs/hub.key `
  -out certs/hub.csr -subj "/CN=$workerIp"
if ($LASTEXITCODE -ne 0) { throw 'CSR creation failed' }
@"
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:$workerIp
"@ | Set-Content -Encoding ascii certs/hub.ext
& $openssl x509 -req -in certs/hub.csr -CA certs/hub-ca.pem -CAkey certs/ca.key `
  -CAcreateserial -out certs/hub.pem -days 365 -sha256 -extfile certs/hub.ext
if ($LASTEXITCODE -ne 0) { throw 'Certificate signing failed' }
& $openssl verify -CAfile certs/hub-ca.pem certs/hub.pem
& $openssl x509 -in certs/hub.pem -noout -dates -ext subjectAltName -fingerprint -sha256
```

Keep the CA private key `ca.key` in an offline, protected secret store after signing, separate from the routinely running worker. Keep the worker's `hub.key` private. Transfer **only** `hub-ca.pem` over a trusted channel to the Linux host and verify its SHA-256 fingerprint out-of-band (`Get-FileHash certs/hub-ca.pem -Algorithm SHA256` on Windows, `sha256sum hub-ca.pem` on Linux). If using a DNS hostname instead, use `DNS:your.internal.name` in the SAN and ensure it resolves correctly on clients. Replace certificates before expiration; use the same CA or distribute a new trusted CA first. Do not disable TLS verification.

Stop the foreground worker with Ctrl+C and wait for it to exit. Merge these fields into `gateway.config.json`, using the actual Windows paths:

```json
{
  "host": "192.168.1.50",
  "port": 8787,
  "allowedIps": ["192.168.20.10"],
  "allowInsecureLanHttp": false,
  "tls": {
    "keyFile": "C:\\Users\\worker\\local-inference-hub-state\\certs\\hub.key",
    "certFile": "C:\\Users\\worker\\local-inference-hub-state\\certs\\hub.pem"
  }
}
```

`allowedIps` must contain literal client IPs, not CIDRs or hostnames. Include only actual authorized sources. This listener now binds to the specified LAN address, not loopback. Use the Linux test below; a request from any other IP is blocked. Do not set `allowInsecureLanHttp` to true for this deployment.

## 5. Restrict Windows and network firewalls

Use an administrator PowerShell **only for firewall setup**. Find the installed package's `scripts/configure-firewall.ps1` path from the worker account (`Join-Path (npm.cmd root -g) 'local-inference-hub\scripts\configure-firewall.ps1'`) and paste the actual absolute path into the elevated shell. Review and copy the script to an administrator-controlled directory before running it elevated; don't execute a user-writable script with administrative privileges. For example, after copying the reviewed script to a protected location:

```powershell
$firewall = 'C:\AdminScripts\configure-firewall.ps1'
& $firewall -WorkerIp 192.168.1.50 -AllowedRemoteIp 192.168.20.10 -WhatIf
& $firewall -WorkerIp 192.168.1.50 -AllowedRemoteIp 192.168.20.10
Get-NetFirewallRule -Name 'LocalInferenceHub-TCP-8787'
Get-NetFirewallRule -Name 'LocalInferenceHub-TCP-8787' | Get-NetFirewallAddressFilter
```

If scripts cannot run, use this equivalent native firewall command instead (run only once):

```powershell
New-NetFirewallRule -Name 'LocalInferenceHub-TCP-8787' -DisplayName 'Local Inference Hub (restricted)' `
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8787 `
  -LocalAddress 192.168.1.50 -RemoteAddress 192.168.20.10 -Profile Private
```

Match the actual trusted Windows network profile (`Private` or `Domain`), not Public. Audit older broad allow rules; the script does not remove them or change group policy. On a segmented network (e.g. UniFi), permit TCP 8787 from only the studio host to the worker plus established return traffic. Do not forward the port from WAN, open all inter-VLAN traffic or disable the firewall. Restart the worker under the original standard account.

## 6. Verify from the Linux orchestration server

Save the transferred public CA certificate in a trusted, operator-controlled directory and compare its fingerprint. Enter the worker token (not the admin or dashboard token) using a hidden prompt. These examples use Bash and `curl`:

```bash
export GATEWAY_URL=https://192.168.1.50:8787
export GATEWAY_CA="$HOME/hub-ca.pem"
read -rsp 'Worker bearer token: ' GATEWAY_TOKEN; echo
export GATEWAY_TOKEN
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/health" -H "Authorization: Bearer $GATEWAY_TOKEN"
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/health/ready" -H "Authorization: Bearer $GATEWAY_TOKEN"
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/providers" -H "Authorization: Bearer $GATEWAY_TOKEN"
```

A successful health response is 200. No enabled/available routes gives readiness 503; wrong token returns 401, an unallowlisted IP 403 (or is blocked by the firewall). Certificate errors indicate an incorrect CA/SAN or expiry. Do not use `curl -k`. If nothing connects, check `Get-NetTCPConnection -LocalPort 8787 -State Listen` on Windows, and `ip route get 192.168.1.50` on Linux. Confirm the exact source seen by the worker. Do not broaden network access to debug a TLS or login problem.

From here use [Docker dashboard deployment](dashboard.md) and [Hermes integration including job commands](hermes.md). `GATEWAY_URL`, `GATEWAY_CA` and `GATEWAY_TOKEN` are used in those client examples.

## 7. Start at Windows logon

After foreground testing, stop the worker and set up Task Scheduler so it runs under the same signed-in standard account, not LocalSystem. Use the installed package JS entry directly, so the task does not rely on a PowerShell execution-policy exception or a shell shim. On the worker account, create the interactive logon task:

```powershell
$state = Join-Path $env:USERPROFILE 'local-inference-hub-state'
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$node = (Get-Command node.exe -ErrorAction Stop).Source
$entry = Join-Path (npm.cmd root -g) 'local-inference-hub\bin\local-inference-hub.js'
if (!(Test-Path $entry)) { throw 'Check the global npm installation path.' }
$action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}" start' -f $entry) -WorkingDirectory $state
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName 'LocalInferenceHub' -Action $action -Trigger $trigger -Principal $principal -Settings $settings
Start-ScheduledTask -TaskName 'LocalInferenceHub'
Get-ScheduledTask -TaskName 'LocalInferenceHub'
Get-ScheduledTaskInfo -TaskName 'LocalInferenceHub'
```

An interactive task requires the worker user to be logged on. For unattended startup before logon, use Task Scheduler's GUI: configure the same account with the appropriate authorized logon type, use an At startup trigger and verify that the real CLI credential store and profile are available in that context. Do not embed Windows passwords in scripts or copy CLI credentials. If the account needs task registration permission, have an administrator establish it without elevating the task's run level. Check the [Task Scheduler reference](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/register-scheduledtask). Disable sleep while the worker is needed or configure the orchestrator to handle downtime.

To stop/start the task for maintenance, first pause the relevant budgets, let running jobs settle, then stop it. A Task Scheduler stop can be abrupt, so check the provider processes and ledger after a restart. Confirm reachability from the client after any reboot.

```powershell
Stop-ScheduledTask -TaskName 'LocalInferenceHub'
Start-ScheduledTask -TaskName 'LocalInferenceHub'
```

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
local-inference-hub.cmd backup
# Optional explicit, new destination
local-inference-hub.cmd backup "D:\PrivateBackups\hub-before-upgrade.sqlite"
```

The backup script uses SQLite's online backup API, validates quick_check and publishes the verified file without overwriting an existing destination. Use a local filesystem supporting hard links (e.g. NTFS). Schema v2 migrates the ledger at startup; take a verified backup before upgrading. An older gateway cannot open a schema v2 database. Protect backups like stored agent results. Test recovery in a separate folder. Stop the worker and confirm all CLI processes exited before restoring a database; never restore an older ledger into live spend control without reconciling all spending since the backup. Retention and historical budgets use UTC dates and survive reboot.

Graceful shutdown aborts inference, cancels queued/running CLI jobs, and waits for cleanup, with a 15-second supervisor deadline. After an abrupt termination, uncertain requests are settled conservatively. If a running CLI was interrupted, its provider remains paused. If process-tree termination cannot be confirmed within the cancellation deadline, the gateway becomes unhealthy and all enabled CLI budgets are persistently paused. Check the process tree and files before restarting. Verify no orphaned Codex/Claude or descendant processes remain and inspect the relevant Git worktree before unpausing through the admin budget API. Do not blindly retry cancelled or interrupted writes.
