#!/usr/bin/env bash
# The whole way of docs/connect.md against a real OpenSSH server: scripts/connect-server.sh, this hub's connect
# command, the gateway and a job through the socket. It changes accounts and the SSH server, so run it in a throwaway
# container only:
#   npm ci && docker run --rm -v "$PWD:/repo:ro" node:24-bookworm-slim bash /repo/test/connect-server.sh
set -euo pipefail
[ -e /.dockerenv ] || { echo 'Run this in a throwaway container.' >&2; exit 1; }

RULE=/etc/ssh/sshd_config.d/60-local-inference-hub.conf
SOCKET=/var/lib/local-inference-hub/hub.sock
STATE='/tmp/worker state'
step() { echo "--- $*"; }
fail() { echo "FAILED: $*" >&2; cat "$STATE"/*.log >&2 2> /dev/null || true; exit 1; }
server() { bash /repo/scripts/connect-server.sh "$@"; }
hub() { (cd "$STATE" && node --env-file=.env /repo/src/connect.ts "$@"); }
refused() { # <what must be in the output> <command...>: it fails, says that, and leaves the server as it was
  local want="$1" before after output; shift
  before="$(find /etc/ssh /etc/passwd /etc/group -type f -exec sha256sum {} + | sort)"
  if output="$("$@" 2>&1)"; then fail "accepted: $*"; fi
  grep -q -- "$want" <<< "$output" || fail "$* said: $output"
  after="$(find /etc/ssh /etc/passwd /etc/group -type f -exec sha256sum {} + | sort)"
  [ "$before" = "$after" ] || fail "$* changed the server"
}
wait_for() { # <what> <command...>
  local what="$1"; shift
  for _ in $(seq 100); do if "$@" > /dev/null 2>&1; then return; fi; sleep 0.2; done
  fail "waited in vain: $what"
}
state() { grep -q "\"state\":\"$1\"" "$STATE/connection.status.json"; }
as() { setpriv --reuid "$1" --regid "$1" --clear-groups "${@:2}"; }
ask() { curl -sS --max-time 5 --unix-socket "$SOCKET" "$@"; }

step 'a server with an administrator, a service and somebody else'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq > /dev/null
apt-get install -y -qq openssh-server curl iproute2 procps > /dev/null 2>&1
groupadd -g 2001 studio
useradd -u 2001 -g 2001 service
useradd -u 2002 stranger
useradd -m admin
ssh-keygen -q -t ed25519 -N '' -f /tmp/admin
install -d -o admin -g admin -m 700 /home/admin/.ssh
install -o admin -g admin -m 600 /tmp/admin.pub /home/admin/.ssh/authorized_keys
printf 'UsePAM yes\nPasswordAuthentication no\n' > /etc/ssh/sshd_config.d/10-local.conf
# There is no systemd in here: a reload is a signal.
cat > /usr/local/bin/systemctl <<'SHIM'
#!/bin/sh
case "$1" in cat) [ "$2" = ssh.service ] ;; *) kill -HUP "$(cat /run/sshd.pid)" && sleep 1 ;; esac
SHIM
chmod +x /usr/local/bin/systemctl
mkdir -p /run/sshd
/usr/sbin/sshd
plain=(-F none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=5)
admin() { ssh "${plain[@]}" -i /tmp/admin admin@127.0.0.1 "$@"; }
[ "$(admin id -un)" = admin ] || fail 'the administrator cannot sign in'

step 'a hub with one source'
mkdir -p "$STATE"
(cd "$STATE" && node /repo/bin/local-inference-hub.js init > /dev/null && mkdir sandbox)
node -e '
  const fs = require("fs"), path = process.argv[1] + "/gateway.config.json", c = JSON.parse(fs.readFileSync(path));
  Object.assign(c.cli.codex, { enabled: true, executable: process.execPath, prefixArgs: ["/repo/test/mock-cli.mjs"], models: [] });
  delete c.cli.codex.defaultModel; fs.writeFileSync(path, JSON.stringify(c));' "$STATE"
(cd "$STATE" && exec node --env-file=.env /repo/src/main.ts > gateway.log 2>&1) &
token="$(sed -n 's/^GATEWAY_TOKEN=//p' "$STATE/.env")"
dashboard="$(sed -n 's/^GATEWAY_DASHBOARD_TOKEN=//p' "$STATE/.env")"
wait_for 'the gateway' curl -s http://127.0.0.1:8787/health
snapshot() { curl -s http://127.0.0.1:8787/v1/dashboard/snapshot -H "Authorization: Bearer $dashboard" | node -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(0)).connection))'; }
[ "$(snapshot)" = null ] || fail 'a connection is shown before one is set up'

step 'connect key'
shown="$(hub connect-key 2>&1 || true)"; grep -q Usage <<< "$shown" || fail "$shown"
key="$(hub key | sed -n "s/.*--key '\([^']*\)'.*/\1/p")"
[[ "$key" == ssh-ed25519* ]] || fail "no key: $key"

step 'the server script takes over nothing and refuses what it cannot check'
refused 'already exists' server setup --key "$key" --from 127.0.0.1 --group studio --account admin
refused 'already exists' server setup --key "$key" --from 127.0.0.1 --group studio --dir /home/admin
refused 'first address' server setup --key "$key" --from 10.1.2.3/8 --group studio
refused 'existing group' server setup --key "$key" --from 127.0.0.1 --group nobody-knows
refused 'one line' server setup --key "command=\"sh\" $key" --from 127.0.0.1 --group studio
refused 'Usage' server setup --key
refused 'not set up' server check
[ "$(server remove)" = 'nothing to remove' ] || fail 'removed something'
printf 'NoSuchOption yes\n' > /etc/ssh/sshd_config.d/70-broken.conf
refused 'repair that first' server setup --key "$key" --from 127.0.0.1 --group studio
rm /etc/ssh/sshd_config.d/70-broken.conf
sed -i 's/^Include/#Include/' /etc/ssh/sshd_config
refused 'taken back' server setup --key "$key" --from 127.0.0.1 --group studio
sed -i 's/^#Include/Include/' /etc/ssh/sshd_config

step 'setup on the server, then on the worker'
finish="$(server setup --key "$key" --from 127.0.0.1 --group studio | sed -n 's/^ *local-inference-hub connect //p')"
[ "$(ssh-keyscan -t ed25519 127.0.0.1 2> /dev/null | ssh-keygen -l -f - | cut -d' ' -f2)" = "$(cut -d' ' -f3 <<< "$finish")" ] || fail "the fingerprint is wrong: $finish"
if grep -q '^AllowUsers' "$RULE"; then fail 'it started a list of who may sign in'; fi
[ "$(admin id -un)" = admin ] || fail 'the administrator is locked out'
if output="$(hub setup 127.0.0.1 "SHA256:$(printf 'A%.0s' $(seq 43))" 2>&1)"; then fail 'took another server'; fi
grep -q 'not the server you set up' <<< "$output" || fail "$output"
# shellcheck disable=SC2086 # the command as the server printed it
worked="$(hub $finish 2>&1)" || fail "connect setup: $worked"
grep -q '^It works' <<< "$worked" || fail "connect setup: $worked"
# The file stays when a connection ends, and the next one replaces it.
if server check; then fail 'the trial is still connected'; elif [ $? -ne 2 ]; then fail 'check has another exit status'; fi

step 'connect: the service reaches the hub, with the token; nobody else does'
(cd "$STATE" && exec node --env-file=.env /repo/src/connect.ts > connect.log 2>&1) &
connect=$!
wait_for 'the connection' state connected
[ "$(stat -c '%a %G' "$SOCKET")" = '660 studio' ] || fail "socket: $(stat -c '%a %U %G' "$SOCKET")"
as 2001 curl -fsS --max-time 5 --unix-socket "$SOCKET" http://hub/v1/providers -H "Authorization: Bearer $token" | grep '"id":"codex"' > /dev/null || fail 'the service does not reach the hub'
[ "$(ask -o /dev/null -w '%{http_code}' http://hub/v1/providers)" = 401 ] || fail 'no token was needed'
if as 2002 curl -s --max-time 5 --unix-socket "$SOCKET" http://hub/health > /dev/null; then fail 'somebody else reaches the hub'; fi
server check > /dev/null || fail check
# shellcheck disable=SC2016 # expanded by the inner shell
second="$(timeout 10 bash -c 'cd "$1" && node --env-file=.env /repo/src/connect.ts' - "$STATE" 2>&1 || true)"
grep -q 'already open in another process' <<< "$second" || fail "a second connection: $second"

step 'a job through the socket'
job="$(ask http://hub/v1/jobs -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -H 'Idempotency-Key: check-1' \
  -d '{"provider":"codex","project":"sandbox","mode":"read-only","task":"through the socket"}' | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
wait_for 'the answer' sh -c "curl -s --unix-socket $SOCKET http://hub/v1/jobs/$job -H 'Authorization: Bearer $token' | grep -q 'through the socket'"

step 'the key opens nothing else'
cp "$STATE/connection_ed25519" /tmp/key
worker=(ssh "${plain[@]}" -i /tmp/key)
for command in '' id 'cat /etc/passwd'; do
  if output="$(timeout 8 "${worker[@]}" hub-worker@127.0.0.1 ${command:+"$command"} 2>&1 < /dev/null)"; then fail "ran '$command': $output"; fi
  if grep -q 'hub-worker:\|uid=' <<< "$output"; then fail "ran '$command'"; fi
done
if echo ls | timeout 8 sftp "${plain[@]}" -i /tmp/key -b - hub-worker@127.0.0.1 > /dev/null 2>&1; then fail 'transferred files'; fi
if timeout 4 "${worker[@]}" -N -o ExitOnForwardFailure=yes -R 19002:127.0.0.1:8787 hub-worker@127.0.0.1 2> /dev/null; then fail 'opened a port'; fi
if [ -n "$(ss -Hltn 'sport = :19002')" ]; then fail 'opened a port'; fi
timeout 4 "${worker[@]}" -N -L 19001:127.0.0.1:22 -L "19003:$SOCKET" hub-worker@127.0.0.1 2> /dev/null & sleep 2
if timeout 2 bash -c 'exec 3<>/dev/tcp/127.0.0.1/19001; head -c 4 <&3' 2> /dev/null | grep SSH > /dev/null; then fail "reached the server's network"; fi
if curl -s --max-time 2 http://127.0.0.1:19003/health | grep . > /dev/null; then fail 'reached a socket of the server'; fi
wait $! || true
wait_for 'the hub behind its socket' server check

step 'it comes back by itself, and the dashboard shows it'
pkill -KILL -u hub-worker
wait_for 'the lost connection' state disconnected
wait_for 'the connection' state connected
wait_for 'the hub behind its socket' server check
snapshot | grep '"state":"connected".*"reconnects":1,"lastProblem":{"reason":"the connection to the server was lost"' > /dev/null || fail "$(snapshot)"

step 'another network, then a server that lists who may sign in'
server setup --key "$key" --from 192.0.2.0/24 --group studio > /dev/null
pkill -KILL -u hub-worker
wait_for 'the refusal' grep -q 'refused the key' "$STATE/connection.status.json"
printf 'AllowUsers admin\n' > /etc/ssh/sshd_config.d/20-list.conf
server setup --key "$key" --from 127.0.0.0/8 --group studio > /dev/null
grep -qx 'AllowUsers hub-worker@127.0.0.0/8' "$RULE" || fail 'the account is not on the list'
wait_for 'the connection' state connected
[ "$(admin id -un)" = admin ] || fail 'the administrator is locked out'

step 'the worker goes away, then everything is removed'
kill -TERM "$connect"; wait "$connect" || true
state stopped || fail 'the state is not stopped'
if server check > /dev/null; then fail 'the hub still answers'; elif [ $? -ne 2 ]; then fail 'check has another exit status'; fi
server remove
if id hub-worker 2> /dev/null; then fail 'the account is left'; fi
for path in "$RULE" /etc/ssh/authorized_keys.d/hub-worker /var/lib/local-inference-hub; do [ ! -e "$path" ] || fail "$path is left"; done
if timeout 8 "${worker[@]}" -N hub-worker@127.0.0.1 2> /dev/null; then fail 'the key still works'; fi
[ "$(admin id -un)" = admin ] || fail 'the administrator is locked out'
echo 'All checks passed.'
