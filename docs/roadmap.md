# Project roadmap

This is a community roadmap, not a release commitment. Discuss major features in GitHub issues before implementation.

## Reliability and deployment

- **In progress:** deterministic reliability coverage for provider failures, process cancellation (including descendant work), worker identity and environment filtering, and Docker TLS/credential failure and restart recovery. Actual installed-CLI compatibility and unattended Windows credentials still need target-host acceptance.
- **Initial guide published:** upgrade, verified backup inspection and rollback/recovery precautions; add a repeatable restore acceptance drill in a disposable environment.
- Expand CLI version compatibility tests using officially supported interfaces.

## Cost and observability

- Aggregate studio-wide metered budgets with per-provider caps.
- Per-project and per-agent attribution and historical reports.
- Configurable usage and budget threshold notifications.
- Availability, throttling and latency trends; export for existing monitoring stacks.

## User experience and integrations

- Improve job timelines, search and accessibility in the dashboard.
- Document and test integration examples for agent orchestration frameworks.
- Evaluate additional supported local and API model providers.
- Simplify verified TLS and deployment configuration without weakening default security.

The project intentionally does not include public subscription-account sharing, credential extraction, hidden provider bypasses, or guarantees of exact vendor billing/credit balances. Contributions should preserve the trusted-LAN deployment model.
