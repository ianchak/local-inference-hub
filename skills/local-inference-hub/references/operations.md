# Run, change and upgrade it

The commands run in the state directory on the worker. In PowerShell read a token like this, and use `Invoke-RestMethod` with `-Headers @{ Authorization = "Bearer $token" }`:

```powershell
$token = ((Get-Content .env | Where-Object { $_ -match '^GATEWAY_ADMIN_TOKEN=' }) -split '=', 2)[1]
```

## Pause a source or change its limits

The user does it in the dashboard: **Edit** next to the provider. It applies at once, survives restarts, and wins over `gateway.config.json` from then on. The same through the API, which needs the admin token and replaces all limits of the budget:

```sh
( . ./.env; curl -fsS http://127.0.0.1:8787/v1/budgets -H "Authorization: Bearer $GATEWAY_TOKEN" | jq '.providers[] | {id, policy, remaining}'
  curl -fsS -X PUT http://127.0.0.1:8787/v1/budgets/claude -H "Authorization: Bearer $GATEWAY_ADMIN_TOKEN" -H 'Content-Type: application/json' \
    -d '{"paused":false,"dailyRequests":100,"monthlyRequests":3100}' )
```

A dollar budget also needs `dailyUsd` and `monthlyUsd`. Pausing cancels the jobs that wait, and lets a running one end. `dailyJobLimit` of the route is in the file only.

## Resume a source after a hard stop

The hub pauses Codex or Claude when it was stopped hard while one of its jobs ran: a power cut, a killed process, a task that was ended. The job is `interrupted` and is not repeated.

1. Look for a program that is left over: `pgrep -af 'codex|claude'`, or `Get-CimInstance Win32_Process | Where-Object Name -match 'codex|claude' | Select-Object ProcessId, CommandLine`. The user's own sessions of Codex and Claude look alike: end a process only if it is certain that the hub started it.
2. If the job could write (`mode` was `workspace-write`), look at the Git worktree.
3. Resume it with `"paused": false`, in the dashboard or as above, with its present limits.

## Logs

The gateway writes to its terminal and nowhere else. Started as in [setup.md](setup.md), its output is in `hub.log`, or in `journalctl --user -u local-inference-hub-start`. Requests, tasks and answers are not logged.

## Back up

```sh
local-inference-hub backup                 # prints the path of the new file
local-inference-hub backup /private/hub.sqlite
```

It works while the hub runs. A copy of the `.sqlite` file alone does not: recent data is in the files next to it. Keep `gateway.config.json` and `.env` with the backup, in a private place, because it contains answers.

To restore: stop the hub, move `data` away as a whole, put the backup at the configured `databasePath`, start the hub. Usage since the backup is then forgotten, so the limits count from an older state.

## Upgrade

1. `GET /health` shows `"queued":0,"running":0`, or the user agrees that running jobs are interrupted.
2. `local-inference-hub backup`
3. Stop the programs: `systemctl --user stop local-inference-hub-start local-inference-hub-dashboard`, `Stop-ScheduledTask`, or Ctrl+C.
4. `npm install -g local-inference-hub@latest`
5. Start them again and run the diagnosis script.

The [changelog](https://github.com/ianchak/local-inference-hub/blob/main/CHANGELOG.md) says what is new. Use 0.4.6 or later: before that, every Codex job fails and plan limits are unknown. An older version may not open a database that a newer one has changed.

After an upgrade of Codex or Claude Code, send one job to each. An installer may also move the program: correct `executable` then.

## Replace a token

Put a new random value in `.env`, restart the gateway, and give it to those who use it: clients for `GATEWAY_TOKEN`, `.env.dashboard` for `GATEWAY_DASHBOARD_TOKEN`. Make one with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`.

## Move to another machine

Stop the hub, and copy the whole state directory over a private channel. On the new machine install Node.js, the hub, Codex and Claude Code; the user signs in there again. Correct `executable` and `workspaces`, then start it and run the diagnosis. For a server connection, run its `setup` again if the worker's address changed. Do not run both copies.

## Remove it

Stop the programs and remove their services or tasks, then `npm uninstall -g local-inference-hub`. On a connected server run `sudo bash connect-server.sh remove`. The state directory holds the usage history and all answers: delete it only when the user says so.
