# Set up on one machine

The result: Codex and Claude Code answer jobs from programs on this machine, with a dashboard, and nothing listens on the network. Do it in the account that is signed in to Codex and Claude Code. A separate account without administrator rights is the safer choice for a machine that others share.

If a state directory already exists, do not run `init` again. Run the diagnosis script and continue from what it says.

## 1. Check what is there

```sh
node --version                    # 24 or newer
codex login status; echo $?       # 0: signed in
claude auth status; echo $?
```

In PowerShell use `$LASTEXITCODE`. A program that is missing is installed by its maker's instructions: `npm install -g @openai/codex`, and [Claude Code](https://code.claude.com/docs/en/setup) with its own installer. One of the two is enough.

## 2. Install it and create the state directory

Linux and macOS:

```sh
npm install -g local-inference-hub
umask 077
mkdir "$HOME/local-inference-hub-state" && cd "$HOME/local-inference-hub-state"
local-inference-hub init
mkdir sandbox
```

If npm may not write to its global folder, give it one of your own instead of using `sudo`: `npm config set prefix "$HOME/.local"`, with `$HOME/.local/bin` in `PATH`.

Windows, in PowerShell:

```powershell
npm.cmd install -g local-inference-hub
$state = Join-Path $env:USERPROFILE 'local-inference-hub-state'
if (Test-Path $state) { throw 'It exists already. Look at it first.' }
New-Item -ItemType Directory $state | Out-Null
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $state /inheritance:r /grant:r "${account}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'
Set-Location $state
local-inference-hub.cmd init
New-Item -ItemType Directory sandbox | Out-Null
```

`init` writes `gateway.config.json` with every route off, and `.env` with three random tokens that it does not show.

## 3. Enable Codex and Claude Code

Find the program files:

- Linux and macOS: `command -v codex` and `command -v claude`. A script that starts with `#!` works too.
- Windows: `Get-Command codex.exe,claude.exe -All`. An npm-installed Codex has its program inside the package: `Get-ChildItem (Join-Path (npm.cmd root -g) '@openai\codex') -Filter codex.exe -Recurse`.

Then change these keys in `gateway.config.json` and leave the rest as it is. Example for 10 jobs a day each:

```json
{
  "cli": {
    "codex": { "enabled": true, "executable": "/usr/local/bin/codex", "dailyJobLimit": 10 },
    "claude": { "enabled": true, "executable": "/usr/local/bin/claude", "dailyJobLimit": 10 }
  },
  "budgets": {
    "codex": { "dailyRequests": 10, "monthlyRequests": 310 },
    "claude": { "dailyRequests": 10, "monthlyRequests": 310 }
  }
}
```

On Linux and macOS this does it in one go:

```sh
PER_DAY=10 CODEX="$(command -v codex)" CLAUDE="$(command -v claude)" node --input-type=module <<'EOF'
import { readFileSync, writeFileSync } from 'node:fs';
const config = JSON.parse(readFileSync('gateway.config.json', 'utf8')), day = Number(process.env.PER_DAY);
for (const id of ['codex', 'claude']) {
  const executable = process.env[id.toUpperCase()];
  if (!executable) continue;
  Object.assign(config.cli[id], { enabled: true, executable, dailyJobLimit: day });
  Object.assign(config.budgets[id], { dailyRequests: day, monthlyRequests: day * 31 });
}
writeFileSync('gateway.config.json', JSON.stringify(config, null, 2) + '\n');
EOF
```

Enable a program that is not signed in yet as well: it takes no jobs until the user has signed in, and then works without a restart. On Windows double each backslash, and save the file as UTF-8 without a byte order mark.

## 4. Add the dashboard

It needs a file `.env.dashboard` in the state directory, with the hub's dashboard token and a new password for the browser. Linux and macOS:

```sh
umask 077
( . ./.env; printf '%s\n' HUB_URL=http://127.0.0.1:8787 DASHBOARD_ORIGIN=http://localhost:8788 \
  "DASHBOARD_HUB_TOKEN=$GATEWAY_DASHBOARD_TOKEN" \
  "DASHBOARD_PASSWORD=$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')" > .env.dashboard )
```

PowerShell:

```powershell
$token = ((Get-Content .env | Where-Object { $_ -match '^GATEWAY_DASHBOARD_TOKEN=' }) -split '=', 2)[1]
$password = node -p "require('node:crypto').randomBytes(32).toString('hex')"
[IO.File]::WriteAllLines("$PWD\.env.dashboard", @('HUB_URL=http://127.0.0.1:8787', 'DASHBOARD_ORIGIN=http://localhost:8788', "DASHBOARD_HUB_TOKEN=$token", "DASHBOARD_PASSWORD=$password"))
```

The user opens `http://localhost:8788/dashboard/`, with `localhost` and not `127.0.0.1`, and signs in with `DASHBOARD_PASSWORD` from that file.

## 5. Start it and check it

```sh
nohup local-inference-hub start >> hub.log 2>&1 &
nohup local-inference-hub dashboard >> dashboard.log 2>&1 &
sleep 3; node <this skill's directory>/scripts/diagnose.mjs .
node <this skill's directory>/scripts/job.mjs --state . codex "Reply with: OK"
```

On Windows start each in a window of its own first, with `local-inference-hub.cmd start` and `local-inference-hub.cmd dashboard`. The last line sends a real job, which uses the user's plan. Send one to each source that is ready.

## 6. Start it with the machine

Use absolute paths for Node.js and the hub: services and tasks do not know the `PATH` of a terminal.

**Linux with systemd**, as services of the user. Stop the programs from step 5 first:

```sh
state="$HOME/local-inference-hub-state"; node="$(command -v node)"
entry="$(npm root -g)/local-inference-hub/bin/local-inference-hub.js"
mkdir -p ~/.config/systemd/user
for part in start dashboard; do cat > ~/.config/systemd/user/local-inference-hub-$part.service <<UNIT
[Unit]
Description=Local Inference Hub ($part)

[Service]
WorkingDirectory=$state
Environment="PATH=$PATH"
ExecStart="$node" "$entry" $part
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
done
systemctl --user daemon-reload
systemctl --user enable --now local-inference-hub-start local-inference-hub-dashboard
```

They start when the user signs in. To start them with the machine, the user runs `sudo loginctl enable-linger "$USER"` once. Logs: `journalctl --user -u local-inference-hub-start`. For the server connection add `connect` to the list.

**Windows**, as tasks at logon, without a password or administrator rights:

```powershell
$state = Join-Path $env:USERPROFILE 'local-inference-hub-state'
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$node = (Get-Command node.exe -ErrorAction Stop).Source
$entry = Join-Path (npm.cmd root -g) 'local-inference-hub\bin\local-inference-hub.js'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
foreach ($part in @{ start = 'LocalInferenceHub'; dashboard = 'LocalInferenceHubDashboard' }.GetEnumerator()) {
  $action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}" {1}' -f $entry, $part.Key) -WorkingDirectory $state
  Register-ScheduledTask -TaskName $part.Value -Action $action -Trigger $trigger -Principal $principal -Settings $settings
  Start-ScheduledTask -TaskName $part.Value
}
```

Each task shows a console window. A task cannot write a log by itself; start the hub in a terminal to read its messages.

**macOS**: use a LaunchAgent with the same absolute paths and the state directory as its working directory. The project does not test macOS workers.

**Without a service manager**, as in a container: tell the user that nothing starts by itself, and give them the two lines from step 5.

## Next

- Local models and paid APIs: [configuration.md](configuration.md).
- A server or container that should use this hub: [remote-access.md](remote-access.md).
- Scripts and agents: [api.md](api.md).
