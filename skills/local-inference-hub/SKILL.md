---
name: local-inference-hub
description: Use when installing, configuring, upgrading or troubleshooting Local Inference Hub (the npm package local-inference-hub, its gateway.config.json or its dashboard), or when scripts, agents, a server or a container should hand jobs to Codex, Claude Code, a local model or a paid API through it. Also when it does not start, or answers budget_exceeded, cli_signed_out, cli_plan_limit, "Provider is paused", "Client IP is not allowed" or missing_configuration.
license: MIT
---

# Local Inference Hub

A gateway for the machine where Codex and Claude Code are signed in, called the *worker*. Clients send it text jobs or chat completions over HTTP with a token. It queues them, enforces limits and records the usage. It serves one operator on a trusted network and is never put on the internet.

| Part | Command, run in the state directory | Where it answers |
| - | - | - |
| Gateway | `local-inference-hub start` | `127.0.0.1:8787` |
| Dashboard | `local-inference-hub dashboard` | `http://localhost:8788/dashboard/` |
| Server connection | `local-inference-hub connect` | A Unix socket on a server, no port here |

Each part is a program of its own that has to keep running. The **state directory** is private and holds everything: `gateway.config.json` (routes and limits), `.env` (three tokens), `data/gateway.sqlite` (jobs, usage, and limits changed while running), `.env.dashboard`, and the files named `connection*`.

## Look first

```sh
node <this skill's directory>/scripts/diagnose.mjs <state directory>
```

It checks the installation, the sign-ins and the running hub, and names each problem with what to do. It changes nothing, sends no job and shows no secret. Run it before you troubleshoot and after every change. Without a directory it looks in the current one and in `~/local-inference-hub-state`.

## Do it, or guide

**With a shell on the worker**, in the account that runs the hub, do the work yourself. These parts stay with the user:

- Signing in with `codex login` or `claude auth login`: it opens their browser. Prepare everything else meanwhile; the hub notices the sign-in within 15 seconds.
- API keys: they type them into `.env`.
- Commands that need an administrator or root, and everything on machines you cannot reach.

**Without a shell there**, guide. Every step has the command for their system, what it should print, and what to do if it prints something else.

- If they want to be led, or something is broken: one step per message, and wait for what it printed.
- If they ask for the steps, or have little time: all steps in one message, numbered and complete to the working end, with the questions that could change the way answered first in a line or two.

When something is broken, begin with the diagnosis script, because its output is safe to paste. They get it with `npx skills add ianchak/local-inference-hub`, or as a [single file](https://raw.githubusercontent.com/ianchak/local-inference-hub/main/skills/local-inference-hub/scripts/diagnose.mjs). In PowerShell the commands are `npm.cmd` and `local-inference-hub.cmd`.

## What to read

| Task | File |
| - | - |
| Set up on one machine, with the dashboard and a start at logon | [references/setup.md](references/setup.md) |
| A key of `gateway.config.json`, limits, local models, paid APIs | [references/configuration.md](references/configuration.md) |
| Use it from a server, a container or another machine | [references/remote-access.md](references/remote-access.md) |
| Send jobs or chat completions, write a client or an agent tool | [references/api.md](references/api.md) |
| Pause, change limits, back up, upgrade, move, remove | [references/operations.md](references/operations.md) |
| A message, a status, an error type, something that fails | [references/troubleshooting.md](references/troubleshooting.md) |

The installed package brings the full guides in its own version, in `$(npm root -g)/local-inference-hub/docs`. They are long; these files are usually enough.

## What is easy to get wrong

- **Two daily limits exist, and the lower one counts:** `cli.<id>.dailyJobLimit` for the route, and `dailyRequests` of its budget. Set both, and `monthlyRequests` to 31 times the daily number unless the user wants less.
- **A limit once changed in the dashboard or the API wins over the file**, from then on and after restarts. Change it where it was changed last.
- **The file is read at the start only.** Restart the gateway after editing it. Changes in the dashboard apply at once.
- **After a hard stop during a job, the provider is paused** until somebody resumes it. Before you do, make sure that no old Codex or Claude process runs and that nothing in the workspace is half done.
- **`executable` is the absolute path of a program file.** `.cmd`, `.bat` and `.ps1` are refused. On Windows an npm-installed Codex needs its `codex.exe`, or `node.exe` with the script in `prefixArgs`.
- **Keep `answerOnly: true` for Codex.** Without it a job can read every file that the account can read.
- **Another machine wants to use the hub:** take the server connection first. It needs no open port, certificate or firewall rule.
- **Files written by Windows PowerShell 5** (`>`, `Out-File`, `Set-Content -Encoding utf8`) are UTF-16 or start with a byte order mark. The hub then misses its token or refuses the configuration.

## Rules

- Read a token from `.env` into a variable inside the command that uses it. Never print it, and never put it in a repository, a URL or a message.
- Before a test job, tell the user that it uses their plan. One short job per source is enough: `node <this skill's directory>/scripts/job.mjs --state <state directory> codex "Reply with: OK"`.
- Certificate checks stay on, and `allowInsecureLanHttp` stays off: whoever reads the traffic has the token. If certificates are the obstacle, the server connection has none.
- Run `init` in a new directory only. Leave the database and its lock file to the hub.

## Finish

The work is done when the diagnosis reports no problem that you can solve, and each enabled source has answered one job. Then tell the user which sources are ready with how many jobs a day, how to open the dashboard (and where its password is, if it has one), whether everything comes back after a restart of the machine, and what is left for them.
