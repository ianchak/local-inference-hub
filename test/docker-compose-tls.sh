#!/usr/bin/env bash
# Run only on a disposable Linux CI runner with Docker and OpenSSL.
set -euo pipefail
tmp="$(mktemp -d)"
export HUB_CA_FILE="$tmp/ca.pem" DASHBOARD_TOKEN_FILE="$tmp/token" DASHBOARD_PASSWORD_FILE="$tmp/password"
export DASHBOARD_ORIGIN=http://localhost:8788 DASHBOARD_BIND_IP=127.0.0.1
export HUB_URL=https://worker-ci.invalid:18787
export TEST_TLS_KEY="$tmp/server.key" TEST_TLS_CERT="$tmp/server.pem"
export COMPOSE_PROJECT_NAME=hub-dashboard-tls-ci
fixture_pid=''
compose() { docker compose --env-file .env.dashboard.example -f compose.dashboard.yaml -f "$tmp/override.yaml" "$@"; }
cleanup() {
  compose logs --no-color || true
  compose down --remove-orphans || true
  if [[ -n "$fixture_pid" ]]; then kill "$fixture_pid" 2>/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=CI Fixture CA' -keyout "$tmp/ca.key" -out "$HUB_CA_FILE" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=worker-ci.invalid' -keyout "$TEST_TLS_KEY" -out "$tmp/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:worker-ci.invalid\nextendedKeyUsage=serverAuth\n' > "$tmp/ext"
openssl x509 -req -in "$tmp/server.csr" -CA "$HUB_CA_FILE" -CAkey "$tmp/ca.key" -CAcreateserial -days 1 -extfile "$tmp/ext" -out "$TEST_TLS_CERT" 2>/dev/null
printf '%s\n' 'ci-dashboard-hub-token-for-test-only-00000' > "$DASHBOARD_TOKEN_FILE"
printf '%s\n' 'ci-dashboard-password-for-test-only-00000' > "$DASHBOARD_PASSWORD_FILE"
sudo chown 1000:1000 "$DASHBOARD_TOKEN_FILE" "$DASHBOARD_PASSWORD_FILE"
sudo chmod 400 "$DASHBOARD_TOKEN_FILE" "$DASHBOARD_PASSWORD_FILE"
chmod 644 "$HUB_CA_FILE"
cat > "$tmp/override.yaml" <<'YAML'
services:
  dashboard:
    image: hub-dashboard:ci
    extra_hosts:
      - "worker-ci.invalid:host-gateway"
      - "wrong-ci.invalid:host-gateway"
YAML
node test/docker-tls-fixture.mjs &
fixture_pid=$!
start_only() {
  compose up -d --no-build --force-recreate
  for i in {1..30}; do
    if curl -fsS http://localhost:8788/healthz >/dev/null; then break; fi
    sleep 1
  done
  curl -fsS http://localhost:8788/healthz >/dev/null
}
start() {
  start_only
  rm -f "$tmp/cookies"
  curl -fsS -c "$tmp/cookies" -H 'Origin: http://localhost:8788' -H 'Content-Type: application/json' \
    --data '{"password":"ci-dashboard-password-for-test-only-00000"}' http://localhost:8788/dashboard/api/login >/dev/null
}
start
curl -fsS -b "$tmp/cookies" http://localhost:8788/dashboard/api/snapshot | jq -e '.healthy == true and .usage.note == "TLS fixture"'
# The same certificate must fail with an unexpected hostname.
export HUB_URL=https://wrong-ci.invalid:18787
start
status="$(curl -sS -o "$tmp/rejected.json" -w '%{http_code}' -b "$tmp/cookies" http://localhost:8788/dashboard/api/snapshot)"
test "$status" = 502
jq -e '.error.message | contains("TLS trust")' "$tmp/rejected.json"

# A wrong scoped token must be rejected; restoring the verified credential must recover.
export HUB_URL=https://worker-ci.invalid:18787
sudo sh -c 'printf "%s\n" "ci-wrong-dashboard-token-for-test-only-0000" > "$1"' _ "$DASHBOARD_TOKEN_FILE"
start
status="$(curl -sS -o "$tmp/rejected.json" -w '%{http_code}' -b "$tmp/cookies" http://localhost:8788/dashboard/api/snapshot)"
test "$status" = 502
jq -e '.error.message | contains("credentials and IP allowlist")' "$tmp/rejected.json"
sudo sh -c 'printf "%s\n" "ci-dashboard-hub-token-for-test-only-00000" > "$1"' _ "$DASHBOARD_TOKEN_FILE"
start
curl -fsS -b "$tmp/cookies" http://localhost:8788/dashboard/api/snapshot | jq -e '.healthy == true'
# Simulate a network outage without restarting the dashboard. It must remain healthy
# locally, reject remote snapshots, and recover when the worker returns.
kill "$fixture_pid"
wait "$fixture_pid" || true
fixture_pid=''
status="$(curl -sS -o "$tmp/rejected.json" -w '%{http_code}' -b "$tmp/cookies" http://localhost:8788/dashboard/api/snapshot)"
test "$status" = 502
curl -fsS http://localhost:8788/healthz >/dev/null
node test/docker-tls-fixture.mjs &
fixture_pid=$!
for i in {1..15}; do
  if curl -fsS -b "$tmp/cookies" http://localhost:8788/dashboard/api/snapshot > "$tmp/recovered.json"; then break; fi
  sleep 1
done
jq -e '.healthy == true and .usage.note == "TLS fixture"' "$tmp/recovered.json"

# An empty password file: no sign-in on loopback, and no start on any other address.
sudo sh -c ': > "$1"' _ "$DASHBOARD_PASSWORD_FILE"
start_only
curl -fsS http://localhost:8788/dashboard/api/snapshot | jq -e '.healthy == true'
status="$(curl -sS -o /dev/null -w '%{http_code}' -X PUT -H 'Origin: https://evil.test' -H 'Content-Type: application/json' --data '{}' http://localhost:8788/dashboard/api/budgets/codex)"
test "$status" = 403
refused="$(compose run --rm --no-deps -T -e DASHBOARD_PUBLISHED_IP=0.0.0.0 dashboard 2>&1)" && exit 1
grep -q 'Set DASHBOARD_PASSWORD' <<<"$refused"
