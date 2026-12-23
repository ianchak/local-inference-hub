# Contributing to Local Inference Hub

Contributions are welcome from everyone. You do not need a paid AI account, Windows workstation, or specialized GPU to work on the project: the test suite uses fixture subprocesses, a local SQLite database, and mocked upstreams.

## Ways to contribute

- Report reproducible failures and platform-specific deployment issues.
- Improve budget accounting, queue reliability, observability and UI accessibility.
- Add tests for edge cases or improve platform documentation.
- Propose provider integrations that use supported official interfaces.
- Review open issues and pull requests.

For substantial changes, open an issue first to align on scope and operational risks. See the [roadmap](docs/roadmap.md). Keep pull requests focused and explain the motivation, failure mode, and validation.

## Development setup

Install Git and Node.js 24+. Fork the repository, clone your fork, and create a topic branch.

```bash
npm ci
npm run check
npm run build:dashboard
npm test
npm audit --omit=dev --audit-level=high
```

For the browser suite:

```bash
npx playwright install chromium
npm run test:browser
```

On Linux, use `npx playwright install --with-deps chromium` when browser system dependencies are missing. The CI workflow tests Windows, Ubuntu, Docker Compose, and Chromium. Docker runtime validation requires a local Docker Engine or Docker Desktop; see [dashboard deployment](docs/dashboard.md).

## Change requirements

- For bug fixes, add a regression test that fails before the fix and passes afterward.
- If you add or change a configuration key, a status, an error type, a message or a command, update the [agent skill](skills/local-inference-hub/SKILL.md) too. `npm test` says what is missing.
- Test success, failure and cancellation paths. Changes affecting admission and budgets must fail closed on unknown usage or ledger failure.
- Preserve separation between worker, administrator and dashboard credentials.
- Do not use real paid providers in automated tests, log secrets, or include local configuration, account data, database files or job results in PRs.
- Keep provider APIs and configuration backward compatible where practical; document migration steps for breaking changes.
- Use small, readable changes and update relevant documentation.

Submit your PR against `main`. CI must pass before merging; maintainer review may request further changes. Contributions are licensed under the [MIT license](LICENSE). By submitting a contribution, you confirm that you have the right to contribute it under that license.

Please follow the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not through public bug reports.
