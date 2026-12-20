# Hermes integration

There are two deliberately separate interfaces.

## Inference provider

In Hermes run `hermes model` and select Custom endpoint. Set the base URL to the hub's HTTPS URL followed by `/v1`, set the gateway bearer token as its API key, and choose one enabled alias from GET /v1/models. Use the private studio configuration, not the game source repository.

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

The actual studio agent skill and durable job mapping remain on your orchestration server. This repository implements the gateway API, not a full Hermes deployment.

Reference: [Hermes provider configuration](https://hermesagent.com/docs/user-guide/configuration).

## Budget-aware routing and retries

Use GET /v1/providers and GET /v1/budgets before selecting a route. HTTP 429 with `error.type: "budget_exceeded"` means the gateway rejected admission, not that vendor quota necessarily ran out. Other 429 responses may reflect upstream throttling or local concurrency. Treat 503 as unavailable; avoid infinite retry loops. A request dispatched upstream and then failing can still consume budget.

Set `Idempotency-Key` to a stable operation ID for each job (required for write jobs); re-use exactly the same payload on transport retry. An identical retained job returns HTTP 200 without another dispatch. A conflicting request returns 409. If the result has been pruned but its ledger tombstone is retained, an identical retry also returns 409 (`job_result_expired`) and does not execute. Do not retry with a new key just to bypass this safeguard; inspect the operation state. Poll persisted results; interrupted jobs require operator review, not automatic replay. Job IDs survive worker restarts until configured retention removes them.

Integrate GET /v1/usage/history and /metrics into the dashboard. Use an operator-only separate backend credential for PUT /v1/budgets/:id and reconciliation; never give that credential to Hermes agents or the browser UI. Independent direct provider calls from Hermes are not counted by this gateway, so budget those separately.
