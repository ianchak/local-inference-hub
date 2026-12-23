# Security policy

## Supported versions

Security fixes target the latest version on the default branch. Earlier versions may not receive backports.

## Reporting a vulnerability

Please **do not disclose exploitable details, credentials, private prompts, or logs in a public issue or pull request**.

Use [GitHub's repository Security tab](https://github.com/ianchak/local-inference-hub/security) to submit a private vulnerability report if that option is enabled. If it is unavailable, contact a maintainer privately or open a minimal issue requesting a private contact channel without describing the vulnerability.

Include the version/commit, affected component, reproduction in an isolated test environment, impact, and suggested mitigation. Redact secrets and personal information. Do not probe someone else's running gateway.

## Deployment boundaries

The gateway is intended for a trusted, single-operator LAN. Do not expose it directly to the internet or share authenticated CLI access with unauthorized users. Use verified HTTPS with source IP restrictions, or the [outgoing server connection](docs/connect.md), and separate bearer credentials, a dedicated OS identity and restricted workspaces. Treat job results, local databases, backups, and config files as sensitive. The Docker dashboard has a restricted token and no access to the worker's CLI sessions or database.

Provider-side subscription rules and billing controls remain the operator's responsibility. The project is not a vendor quota bypass or an exact invoice calculator.
