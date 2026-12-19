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
