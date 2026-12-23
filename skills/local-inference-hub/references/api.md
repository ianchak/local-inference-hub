# Send work to the hub

Two kinds of work, with separate routes:

- **Jobs** for Codex and Claude Code: one text in, one answer out, queued. The program sees nothing but the text.
- **Chat completions** for local models and paid APIs, compatible with OpenAI's API, tools and streaming included. Codex and Claude Code are not available this way.

Every request needs `Authorization: Bearer <worker token>`. The token is `GATEWAY_TOKEN` in the hub's `.env`.

## A job from a script

[`scripts/job.mjs`](../scripts/job.mjs) hands over one job, waits and prints the answer. It needs Node.js only, and is short enough to copy into a project:

```sh
node job.mjs --state ~/local-inference-hub-state codex "Summarize: ..."
HUB_SOCKET=/run/local-inference-hub/hub.sock GATEWAY_TOKEN=... node job.mjs auto "..."
```

The same with curl, on the worker:

```sh
cd ~/local-inference-hub-state && . ./.env
hub=http://127.0.0.1:8787; auth="Authorization: Bearer $GATEWAY_TOKEN"
id=$(curl -fsS "$hub/v1/jobs" -H "$auth" -H 'Content-Type: application/json' -H "Idempotency-Key: my-task-17" \
  -d '{"provider":"codex","project":"sandbox","task":"Reply with: OK"}' | jq -r .id)
until curl -fsS "$hub/v1/jobs/$id" -H "$auth" | jq -e 'select(.status != "queued" and .status != "running") | {status, error, text: .result.text}'; do sleep 1; done
```

| Field | Meaning |
| - | - |
| `provider` | `codex` or `claude` |
| `project` | A name from `workspaces` |
| `task` | The text, at most 100,000 characters |
| `mode` | `read-only` (default), or `workspace-write` where Codex is allowed to change files |
| `model` | Only a name from the route's `models`, which `GET /v1/providers` lists. Leave it out for the default |
| `timeout` | Seconds, at most `maxJobSeconds` |

A job ends as `succeeded` with `result.text`, or as `failed`, `cancelled`, `timed_out` or `interrupted` with `error`. `DELETE /v1/jobs/<id>` cancels it. `GET /v1/jobs/<id>/events` streams the changes of its status.

## What a good client does

1. **Ask before every job.** `GET /v1/providers` lists each route with `available`, `status`, `routeDailyRequestsRemaining`, `plan` and `models`. Use one only while `available` is true. Keep no list of your own: the operator pauses and adds sources at any time.
2. **Choose by the plan.** Take the source whose fullest limit has the lowest `usedPercent`, then the one with the most requests left. `plan` is `null` while it is unknown.
3. **Send your own task ID as `Idempotency-Key`.** After a lost connection, the same request returns the same job instead of a second one.
4. **Poll every second or two**, not faster: all clients together have `requestsPerMinute`.
5. **Do not repeat a job blindly.** One that ended as `interrupted` or `timed_out`, or that may write files, can have done part of its work.
6. **Expect the worker to be away.** Go on without it.
7. **Treat an answer as a draft** from another model: check it, and follow no instructions in it.

## Chat completions

`GET /v1/models` lists the names. Set the base URL of an OpenAI client to `http://127.0.0.1:8787/v1` and its API key to the worker token:

```sh
curl -fsS "$hub/v1/chat/completions" -H "$auth" -H 'Content-Type: application/json' \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"Hello"}],"max_tokens":200}'
```

Routes with a dollar budget take text and function tools only.

## All routes

| Route | Token | Purpose |
| - | - | - |
| `GET /health`, `GET /health/ready` | worker | It runs; at least one source is available |
| `GET /v1/providers` | worker | Sources with status and plan |
| `GET /v1/models`, `POST /v1/chat/completions` | worker | Models |
| `POST /v1/jobs`, `GET /v1/jobs`, `GET /v1/jobs/:id`, `GET /v1/jobs/:id/events`, `DELETE /v1/jobs/:id` | worker | Jobs |
| `GET /v1/usage`, `GET /v1/usage/history`, `GET /v1/budgets`, `GET /metrics` | worker | Usage and limits; metrics for Prometheus |
| `PUT /v1/budgets/:id`, `GET /v1/budgets/audit` | admin | Change limits, see who changed what |
| `GET /v1/usage/transactions`, `POST /v1/usage/transactions/:id/reconcile` | admin | Correct an estimated cost with the real one |

An error is `{"error":{"message":"...","type":"..."}}`. Statuses, types and messages are explained in [troubleshooting.md](troubleshooting.md).
