# Hermes integration

The examples here use the worker's LAN listener. With a [server connection](connect.md) you use its socket instead, and need no URL or CA certificate.

There are two deliberately separate interfaces. Before configuring Hermes, complete the [worker setup](windows.md) and enable the desired routes using [provider configuration](providers.md). On the orchestration server, install curl and jq (`sudo apt install curl jq` on Ubuntu) and save the trusted public CA certificate. From Bash:

```bash
export GATEWAY_URL=https://192.168.1.50:8787  # change to your worker
export GATEWAY_CA="$HOME/hub-ca.pem"
read -rsp 'Worker token: ' GATEWAY_TOKEN; echo
export GATEWAY_TOKEN
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/health" -H "Authorization: Bearer $GATEWAY_TOKEN"
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/providers" -H "Authorization: Bearer $GATEWAY_TOKEN" | jq .
```

Keep the token in a private studio secret store when automating. Do not copy the admin/dashboard token to Hermes. The examples below assume the URL, CA file and worker token above are available.

## Inference provider

Once GET /v1/models lists your enabled inference alias, run `hermes model` and select Custom endpoint. Set the base URL to the hub's HTTPS URL followed by `/v1`, set the gateway bearer token as its API key, and choose one enabled alias from GET /v1/models. Use the private studio configuration, not the game source repository.

If Hermes uses the OS trust store, install the public **private CA** only after verifying its fingerprint and approving the trust change (this trusts the CA system-wide on Ubuntu):

```bash
sudo install -m 0644 "$GATEWAY_CA" /usr/local/share/ca-certificates/local-inference-hub.crt
sudo update-ca-certificates
```

If Hermes runs in a container or uses a separate Python trust bundle, mount the CA and configure the actual HTTP client to trust it. Confirm the request works without disabling verification. To verify the exact inference payload before choosing it in Hermes, run the chat-completion example in [provider setup](providers.md).

This is appropriate for a local llama.cpp backend or an officially supported OpenAI-compatible API. Hermes retains its own tool loop. Model compatibility including streaming, context and tool calls depends on the upstream.

## Agent delegation

Create a Hermes skill/tool on Ubuntu with the following contract:

1. POST /v1/jobs with provider, task, project alias, mode, and optional timeout/model.
2. Store the returned job ID in the existing Hermes/Kanban task metadata.
3. Poll GET /v1/jobs/:id every few seconds (or consume status SSE).
4. Report succeeded result, or surface explicit failure/cancel/timeout to the orchestrator.
5. DELETE /v1/jobs/:id to request cancellation; wait for terminal status.
6. Record provider/job attribution in studio usage tracking.

Do not replay timed-out or write jobs automatically: code may already have changed. Check Git changes, worktree status and provider limits first. Keep task input constrained and trusted; require explicit studio-side approval for write-mode work.

### Submit, poll, stream and cancel from Bash

This launches a real read-only Codex job and may use your subscription allowance. The key must be unique for a new operation and persisted in your task record for retries; the sample uses a generated UUID. Replace `codex` with `claude` for an enabled Claude route, and use the exact same key and payload on retry. Do not automatically create a new key after a timeout.

```bash
KEY="studio-$(cat /proc/sys/kernel/random/uuid)"
JOB=$(curl --cacert "$GATEWAY_CA" -fsS -X POST "$GATEWAY_URL/v1/jobs" \
  -H "Authorization: Bearer $GATEWAY_TOKEN" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $KEY" \
  -d '{"provider":"codex","project":"sandbox","task":"Reply with gateway smoke test successful.","mode":"read-only","timeout":120}')
JOB_ID=$(jq -er '.id' <<< "$JOB")
printf 'Persist this task key and ID: %s %s\n' "$KEY" "$JOB_ID"
```

Poll with a finite client deadline (the gateway has independent queue/run deadlines):

```bash
for attempt in $(seq 1 90); do
  JOB=$(curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/jobs/$JOB_ID" -H "Authorization: Bearer $GATEWAY_TOKEN") || break
  STATUS=$(jq -r '.status' <<< "$JOB")
  case "$STATUS" in
    succeeded) jq -r '.result.text' <<< "$JOB"; break;;
    failed|cancelled|timed_out|interrupted) jq '{status,error}' <<< "$JOB"; break;;
  esac
  sleep 2
done
```

To observe status updates or request cancellation instead:

```bash
curl --cacert "$GATEWAY_CA" -N "$GATEWAY_URL/v1/jobs/$JOB_ID/events" -H "Authorization: Bearer $GATEWAY_TOKEN"
# In another terminal, with the same CA, token and job ID:
curl --cacert "$GATEWAY_CA" -fsS -X DELETE "$GATEWAY_URL/v1/jobs/$JOB_ID" -H "Authorization: Bearer $GATEWAY_TOKEN"
```

Cancellation is asynchronous for running jobs; poll until terminal status. If the polling loop ends without a terminal state, do not assume the job stopped. In the studio, record job ID, provider, task key and result metadata rather than repeating submissions.

The actual studio agent skill and durable job mapping remain on your orchestration server. This repository implements the gateway API, not a full Hermes deployment.

Reference: [Hermes provider configuration](https://hermesagent.com/docs/user-guide/configuration).

## Budget-aware routing and retries

Use GET /v1/providers and GET /v1/budgets before selecting a route. HTTP 429 with `error.type: "budget_exceeded"` means the gateway rejected admission, not that vendor quota necessarily ran out; `cli_plan_limit` means that the subscription's plan is used up, and `plan` in `/v1/providers` says when it resets. Other 429 responses may reflect upstream throttling or local concurrency. Treat 503 as unavailable; avoid infinite retry loops. A request dispatched upstream and then failing can still consume budget.

Set `Idempotency-Key` to a stable operation ID for each job (required for write jobs); re-use exactly the same payload on transport retry. An identical retained job returns HTTP 200 without another dispatch. A conflicting request returns 409. If the result has been pruned but its ledger tombstone is retained, an identical retry also returns 409 (`job_result_expired`) and does not execute. Do not retry with a new key just to bypass this safeguard; inspect the operation state. Poll persisted results; interrupted jobs require operator review, not automatic replay. Job IDs survive worker restarts until configured retention removes them.

Integrate GET /v1/usage/history and /metrics into the dashboard. Use an operator-only separate backend credential for PUT /v1/budgets/:id and reconciliation; never give that credential to Hermes agents or the browser UI. Independent direct provider calls from Hermes are not counted by this gateway, so budget those separately.
