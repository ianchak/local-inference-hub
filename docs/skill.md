# Let your agent set it up

Local Inference Hub comes with a skill for coding agents such as Claude Code, Codex and Cursor. With it your agent knows how to install and configure the hub, connect a server, use its API and explain each of its messages. It can do the work, or guide you while you type the commands yourself.

```sh
npx skills add ianchak/local-inference-hub
```

[`npx skills`](https://github.com/vercel-labs/skills) asks which of your agents get it, and whether for this project or for all. The same without questions, for Claude Code and Codex in all projects:

```sh
npx skills add ianchak/local-inference-hub --global --agent claude-code --agent codex --yes
```

## What to ask

- "Set up Local Inference Hub on this machine for Codex and Claude, with 10 jobs a day each and the dashboard."
- "Guide me through the setup on my Windows PC. I want to type the commands myself."
- "Let the service on my Linux server use the hub, without opening a port."
- "My agents get HTTP 429 from the hub. Find out why and fix it."
- "Add my llama.cpp server to the hub."
- "Write a script that hands a text to the hub and prints the answer."

Your agent picks the skill up by itself when you mention the hub. In Claude Code, `/local-inference-hub` calls it by name.

## What it does, and what stays with you

| Your agent | You |
| - | - |
| Installs the hub and writes its configuration | Sign in to Codex and Claude Code in your browser |
| Sets limits, adds the dashboard and starts everything with the machine | Decide how many jobs and how much money |
| Prepares the connection of a server | Run commands that need an administrator or root |
| Finds the reason when something fails, and fixes what is safe to fix | Enter API keys |
| Tests with one small job per source, which uses your plan | |

The skill tells your agent to keep the hub's safe defaults: show no token, leave certificate checks on, and give Codex no tools. It works with the permissions of your agent, so [look at it](../skills/local-inference-hub/SKILL.md) before you install it.

## Check an installation without an agent

The skill contains a small program that looks at an installation and says what is wrong. It needs Node.js only, changes nothing, sends no job and shows no credentials:

```sh
curl -fsSLO https://raw.githubusercontent.com/ianchak/local-inference-hub/main/skills/local-inference-hub/scripts/diagnose.mjs
node diagnose.mjs ~/local-inference-hub-state
```

```text
The hub at 127.0.0.1:8787
  ok       it runs: 0 jobs running, 0 waiting
  ok       codex (cli): available, 9 more today; plan used: Week 39%, jobs stop at 100%
  PROBLEM  claude (cli): paused, and one of its jobs was interrupted. The hub pauses a provider when it was stopped hard during a job
           -> make sure that no old claude process still runs and nothing in the workspace is half done, then resume it in the dashboard
```

## Update or remove it

```sh
npx skills update local-inference-hub
npx skills remove local-inference-hub
```
