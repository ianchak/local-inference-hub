# Provider budgets and usage monitoring

The budget identity is independent from model aliases. Map every enabled route to one provider budget. For example, several OpenAI model aliases sharing a single API key should use the same `budgetProvider`. Keep subscription and API-paid routes separate.

## 1. Configure safe defaults

```json
{
  "budgets": {
    "codex": {
      "billing": "subscription",
      "dailyRequests": 20,
      "monthlyRequests": 300
    },
    "claude": {
      "billing": "subscription",
      "dailyRequests": 20,
      "monthlyRequests": 300
    },
    "local": {
      "billing": "local",
      "dailyRequests": 1000,
      "monthlyRequests": 20000
    },
    "openai-api": {
      "billing": "metered",
      "dailyRequests": 50,
      "monthlyRequests": 500,
      "dailyUsd": 0,
      "monthlyUsd": 0
    },
    "anthropic-api": {
      "billing": "metered",
      "dailyRequests": 50,
      "monthlyRequests": 500,
      "dailyUsd": 0,
      "monthlyUsd": 0
    }
  }
}
```

These request ceilings are illustrative starting defaults, not the vendors' plan limits. Zero is a valid blocking limit. Set dollar budgets yourself: the committed examples deliberately allow no metered spend.

- `billing: subscription`: use official signed-in CLI; request admission limits are enforced, reported token counts and nominal Claude cost are telemetry only. A CLI job may use many model calls and the actual service's five-hour/weekly limits may be reached earlier: the hub [reads them from the CLI](providers.md#plan-limits-of-codex-and-claude) and stops there. Disable paid overage and automatic reload independently.
- `billing: metered`: monthly USD cap required; daily USD cap optional. Set daily/monthly request ceilings too. API routes require HTTPS, API key and a configured positive price tariff. Metered Codex CLI is intentionally rejected: the gateway cannot bound its internal calls well enough. Use API inference or a subscription job route separately.
- `billing: local`: loopback-only, no API key. Request ceilings regulate resource use; no dollar accounting for electricity.

Price fields `pricing.inputUsdPerMillion` and `pricing.outputUsdPerMillion` are dollars per million tokens, configured from your upstream's tariff (not hardcoded model prices). Use the highest applicable rate, including possible long-context rates. `reservationUsd` is a floor, not the actual tariff. The quote reserves the larger of that floor and a byte-based conservative text estimate plus the output token limit. This is not a provider tokenizer, and pricing of reasoning/cache/other provider features can differ. Cached tokens are reported separately but the standard input rate is used by default. Over-estimation protects the local cap; under-estimation is possible. Metered model requests reject media, nonstandard nested tool shapes, hosted tools, and unsupported response/stream formats; use native provider controls for those workloads.

To run Claude in metered mode rather than with the signed-in Max plan, use a supported API key in the local secret store and set the CLI route accordingly:

```json
{
  "budgetProvider": "anthropic-api",
  "reservationUsd": 0.25,
  "authEnv": ["ANTHROPIC_API_KEY"]
}
```

Merge these fields into the Claude CLI entry. Set the budget deliberately. Claude receives the configured `--max-budget-usd` estimated per-run cap. It can overshoot the cap; the gateway records a reported cost if available. The example amount is not a claim about actual cost. Do not expect this to use signed-in subscription limits. Claude Code documentation: [CLI reference](https://code.claude.com/docs/en/cli-reference).

## 2. Enforcement semantics

SQLite uses integer microdollars and transactional admission checks across aliases, with a durable reservation per admitted request. No request is sent upstream until count and dollar checks succeed. The sum of already charged and outstanding reserved amounts plus the new reservation must fit both daily and monthly limits.

- Periods are UTC calendar day/month by **admission timestamp**, not a subscription reset or provider invoice clock.
- Reservations prevent concurrent requests from double-spending the remaining amount. Requests crossing the UTC day boundary block new metered requests on that provider until settled.
- Successful requests with complete priced usage settle to a computed estimate, or to a provider-reported CLI cost if metered. Actual estimates above the reservation are recorded and may exhaust the budget. Zero-cost or ambiguous telemetry retains the reserve, even on an otherwise successful answer. Stream usage must be complete and valid in the final data frame before the terminal marker to release excess reservation; regressing or malformed usage retains at least the reservation.
- Failed, cancelled, disconnected, or interrupted running metered requests keep at least the reserved amount when usage may be incomplete. Known higher costs are retained. Queued work cancelled before dispatch releases its monetary reservation; admitted requests still count toward request ceilings.
- A restart cannot clear counters. Running CLI jobs are recorded as interrupted and their provider is paused until inspected and unpaused. Queued jobs are not replayed.
- Lowering a cap blocks new admissions immediately. Already reserved work may continue; pausing stops new admissions and cancels queued jobs before they start. Use cancellation for running CLI jobs.
- A cap cannot guarantee invoice amount: usage reporting may be missing, quotes imperfect, subscriptions can incur paid overage, and outside-gateway traffic is invisible. Configure provider-side controls or prepaid credit limits. Reserve headroom.

## 3. Monitor usage

```bash
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/usage" -H "Authorization: Bearer $GATEWAY_TOKEN"
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/providers" -H "Authorization: Bearer $GATEWAY_TOKEN"
curl --cacert "$GATEWAY_CA" -fsS "$GATEWAY_URL/v1/usage/history" -H "Authorization: Bearer $GATEWAY_TOKEN"
```

Per provider and per route, the response exposes admitted, completed, failed and pending request counts, input/output/cached tokens, charged USD, reserved USD, provider-reported nominal USD, uncertain-cost count and upstream rate-limit count. Provider totals also show policy, remaining request/dollar budgets, and any overrun. Request billing classes and telemetry are explicit; do not aggregate subscription-reported nominal cost into actual invoice spend.

`GET /metrics` exposes current-period gauges:

- `hub_provider_requests`, `hub_provider_remaining_requests`, `hub_provider_pending`, `hub_provider_failed`
- `hub_provider_charged_usd`, `hub_provider_reported_cost_usd`, `hub_provider_reserved_usd`, `hub_provider_remaining_usd`, `hub_provider_unknown_cost`
- `hub_provider_input_tokens`, `hub_provider_output_tokens`, `hub_provider_cached_input_tokens`, `hub_provider_rate_limited`
- `hub_provider_paused`, `hub_jobs_queued`, `hub_jobs_running`, `hub_inference_running`

Prometheus example (replace the hostname, use the actual LAN HTTPS certificate and mount a private token file):

```yaml
scrape_configs:
  - job_name: local-inference-hub
    scheme: https
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /run/secrets/hub-worker-token
    tls_config:
      ca_file: /etc/prometheus/certs/worker-ca.pem
    static_configs:
      - targets: ["ai-worker.example.internal:8787"]
```

Recommended alerts: remaining monthly USD or requests near zero for active providers, unknown costs increasing, provider paused unexpectedly, failed/rate-limited count rising, sustained job queue, readiness 503. These are gauges that reset by calendar period; do not use counter-only rate functions without accounting for the reset. The endpoint accepts a regular worker token; keep the admin token out of Prometheus.

## 4. Change budgets from the studio dashboard

The built-in dashboard uses its own scoped dashboard token. For direct admin commands, use the separate admin token in a private operator terminal; never expose it in the browser or to agents. Use the HTTPS URL and trusted CA from the Windows setup.

```bash
curl --cacert "$GATEWAY_CA" -fsS -X PUT "$GATEWAY_URL/v1/budgets/openai-api" \
  -H "Authorization: Bearer $GATEWAY_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"paused":false,"dailyRequests":20,"monthlyRequests":300,"dailyUsd":1,"monthlyUsd":10}'
```

The example intentionally changes a limit; replace the numbers with approved amounts. The entire limit object is replaced; send both request limits, explicit paused state and the applicable dollar limits. The billing class is immutable through this API. Audit history preserves previous and next values. Policy edits survive restarts and override JSON defaults; use GET /v1/budgets to display the effective configuration.

## 5. Reconcile uncertain or estimated charges

An admin can inspect recent ledger rows through GET /v1/usage/transactions (optionally ?provider=openai-api&limit=50). API responses include `X-Hub-Reservation-Id`; job IDs also identify their reservation. When you have verified the cost for that exact transaction in your provider's billing records, reconcile it:

```bash
curl --cacert "$GATEWAY_CA" -fsS -X POST "$GATEWAY_URL/v1/usage/transactions/RESERVATION_ID/reconcile" \
  -H "Authorization: Bearer $GATEWAY_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"actualUsd":0.0123,"reason":"Matched provider billing record"}'
```

Reconciliation works only on settled metered rows, is audited, and changes the corresponding original admission period total. Never guess lower charges to free budget. No actual provider invoice or remaining credit balance is pulled automatically.

## Dashboard

The [Docker dashboard](dashboard.md) displays the same durable usage and remaining balances, and edits existing budget limits through a separately scoped token. Changes are checked for concurrent updates and recorded in the existing audit ledger. Lowering limits affects new admissions. Pausing immediately cancels queued CLI jobs using that budget provider and blocks new admissions; running work may finish.
