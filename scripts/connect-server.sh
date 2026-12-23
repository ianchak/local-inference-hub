#!/usr/bin/env bash
# The server's half of `local-inference-hub connect` (docs/connect.md). Gives a worker an SSH account that can place
# one Unix socket on this server and do nothing else. Services here reach the hub through that socket, so the worker
# needs no open port, certificate or firewall rule. Run it as root. Tested on Debian and Ubuntu.
#
# setup   creates an account without a shell or password, its key, an sshd rule that allows the socket only, and the
#         socket's folder, which the given group may enter. Then it prints the command that finishes the setup on the
#         worker. Repeat it to change the key, network or group. A rule that sshd refuses or does not apply is taken
#         back before anything uses it.
# check   says whether the hub answers. Exit status: 0 it answers, 1 not set up, 2 nothing answers.
# remove  takes the account, its key, the rule and the folder away.
set -euo pipefail
umask 077

SSH_DIR=/etc/ssh
RULE="$SSH_DIR/sshd_config.d/60-local-inference-hub.conf"
account=hub-worker dir=/var/lib/local-inference-hub key='' from='' group=''

die() { echo "connect-server: $*" >&2; exit 1; }
usage() {
  cat >&2 <<'TEXT'
Usage: connect-server.sh setup --key 'ssh-ed25519 AAAA...' --from <address or network> --group <name or GID>
                               [--account hub-worker] [--dir /var/lib/local-inference-hub]
       connect-server.sh check
       connect-server.sh remove
TEXT
  exit 1
}
rule() {
  echo '# Written by connect-server.sh of Local Inference Hub. Run its setup again to change this file.'
  echo "# Socket: $dir/hub.sock"
  # Only a server that already lists who may sign in needs the account on that list. Starting such a list
  # here would lock everybody else out.
  if in_use allowusers; then echo "AllowUsers $account@$from"; fi
  if in_use allowgroups; then echo "AllowGroups $account"; fi
  cat <<RULE
Match User $account
    AuthenticationMethods publickey
    AuthorizedKeysFile $keys
    AllowStreamLocalForwarding remote
    StreamLocalBindMask 0117
    StreamLocalBindUnlink yes
    # sshd refuses the socket too when remote TCP forwarding is off, so it is on with no port allowed.
    AllowTcpForwarding remote
    PermitListen none
    PermitOpen none
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
    PermitTunnel no
    PermitUserRC no
    MaxSessions 0
    ForceCommand /usr/sbin/nologin
    ClientAliveInterval 15
    ClientAliveCountMax 3
Match all
RULE
}
in_use() { sshd -T 2> /dev/null | awk -v option="$1" -v own="$account" '$1 == option && $2 != own && index($2, own "@") != 1 { found = 1 } END { exit !found }'; }
reload_sshd() {
  local unit
  for unit in ssh sshd; do
    if systemctl cat "$unit.service" > /dev/null 2>&1; then systemctl try-reload-or-restart "$unit.service"; return; fi
  done
  die 'found no ssh or sshd service to reload'
}
# sshd must accept the whole configuration and hold the account to every line that locks it down.
applies() {
  local effective line
  sshd -t || return 1
  effective="$(sshd -T -C "user=$account,host=worker,addr=${from%/*}")" || return 1
  for line in "authorizedkeysfile $keys" 'authenticationmethods publickey' 'maxsessions 0' 'permittty no' 'forcecommand /usr/sbin/nologin' \
    'allowtcpforwarding remote' 'permitlisten none' 'permitopen none' 'allowstreamlocalforwarding remote' 'permittunnel no'; do
    grep -qxF -- "$line" <<< "$effective" || { echo "connect-server: the rule has no effect ($line): does $SSH_DIR/sshd_config include $SSH_DIR/sshd_config.d/*.conf?" >&2; return 1; }
  done
}

command="${1:-}"
[ $# -eq 0 ] || shift
case "$command" in setup | check | remove) ;; *) usage ;; esac
[ "$command" = setup ] || [ $# -eq 0 ] || usage
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || usage
  case "$1" in
    --key) key="${2%$'\r'}" ;; --from) from="$2" ;; --group) group="$2" ;; --account) account="$2" ;; --dir) dir="$2" ;; *) usage ;;
  esac
  shift 2
done
[ "$(id -u)" -eq 0 ] || die 'run it as root'

known_account='' known_dir=''
if [ -f "$RULE" ]; then
  known_account="$(sed -n 's/^Match User //p' "$RULE")"
  known_dir="$(sed -n 's/^# Socket: \(.*\)\/hub\.sock$/\1/p' "$RULE")"
  if [ -z "$known_account" ] || [ -z "$known_dir" ]; then die "$RULE was not written by this script"; fi
fi

if [ "$command" = check ]; then
  [ -n "$known_account" ] || die 'not set up'
  # Without a token the hub answers 401, which shows that it is there.
  code="$(curl --silent --max-time 5 --output /dev/null --write-out '%{http_code}' --unix-socket "$known_dir/hub.sock" http://hub/health 2> /dev/null || true)"
  if [ "$code" = 401 ] || [ "$code" = 200 ]; then echo "the hub answers at $known_dir/hub.sock"; exit 0; fi
  echo "nothing answers at $known_dir/hub.sock: the worker is off or not connected"
  exit 2
fi

if [ "$command" = remove ]; then
  [ -n "$known_account" ] || { echo 'nothing to remove'; exit 0; }
  old="$(mktemp)"; cp "$RULE" "$old"; rm "$RULE"
  if ! sshd -t; then cp "$old" "$RULE"; die 'sshd refuses its configuration without the rule; nothing was removed'; fi
  rm -f "$old" "$SSH_DIR/authorized_keys.d/$known_account"
  reload_sshd
  pkill -u "$known_account" || true
  if id "$known_account" > /dev/null 2>&1; then userdel "$known_account" || die "could not delete the account $known_account"; fi
  rm -f "$known_dir/hub.sock"
  if [ -d "$known_dir" ]; then rmdir "$known_dir" || echo "kept $known_dir: it holds other files"; fi
  echo 'removed. Change GATEWAY_TOKEN on the worker if the key may have been stolen.'
  exit 0
fi

[[ "$account" =~ ^[a-z][a-z0-9-]{0,30}$ ]] || die '--account is a lowercase account name'
if ! [[ "$dir" =~ ^/[A-Za-z0-9._/-]*[A-Za-z0-9_-]$ && "$dir" != *..* && ${#dir} -le 90 ]]; then die '--dir is an absolute path without spaces, of at most 90 characters'; fi
[[ "$key" =~ ^ssh-ed25519\ [A-Za-z0-9+/]{68}(\ [A-Za-z0-9._@-]{1,64})?$ ]] || die '--key is the one line of an ed25519 public key'
[[ "$from" =~ ^[0-9A-Fa-f:.]{2,45}(/[0-9]{1,3})?$ ]] || die '--from is an address or network such as 192.168.1.50 or 192.168.1.0/24'
if [[ "$from" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)\.([0-9]+)/([0-9]+)$ ]]; then
  bits="${BASH_REMATCH[5]}"
  [ "$bits" -le 32 ] || die '--from has a mask of at most /32'
  number=$(((BASH_REMATCH[1] << 24) | (BASH_REMATCH[2] << 16) | (BASH_REMATCH[3] << 8) | BASH_REMATCH[4]))
  [ $((number & ((1 << (32 - bits)) - 1))) -eq 0 ] || die '--from names a network by its first address, such as 192.168.1.0/24'
fi
if [[ "$group" =~ ^[0-9]+$ ]]; then gid="$group"; else gid="$(getent group "$group" | cut -d: -f3 || true)"; fi
[ -n "$gid" ] || die '--group is the existing group, or the GID, of the service that may use the socket'
keys="$SSH_DIR/authorized_keys.d/$account"
sshd -t || die 'sshd refuses the configuration it has now: repair that first'
fingerprint=''
while read -r _ path; do
  fingerprint="$(ssh-keygen -l -f "$path" 2> /dev/null | awk '$NF == "(ED25519)" { print $2 }')"
  [ -z "$fingerprint" ] || break
done < <(sshd -T | grep '^hostkey ')
[ -n "$fingerprint" ] || die 'sshd has no ed25519 host key: ssh-keygen -A makes one'
if [ -n "$known_account" ]; then
  if [ "$known_account" != "$account" ] || [ "$known_dir" != "$dir" ]; then die "already set up for $known_account in $known_dir: remove that first"; fi
else
  # Holding an account to this rule takes everything else away from it, so it has to be a new one.
  if id "$account" > /dev/null 2>&1; then die "the account $account already exists: choose a new one with --account"; fi
  if [ -e "$dir" ]; then die "$dir already exists: choose a new folder with --dir"; fi
fi

old=''
if [ -f "$RULE" ]; then old="$(mktemp)"; cp "$RULE" "$old"; fi
new="$(mktemp)"
rule > "$new"
if ! cmp -s "$new" "$RULE"; then
  mkdir -p "$SSH_DIR/sshd_config.d"
  install -m 0644 "$new" "$RULE"
  if ! applies; then
    if [ -n "$old" ]; then install -m 0644 "$old" "$RULE"; else rm -f "$RULE"; fi
    die 'the rule was taken back; nothing else was changed'
  fi
  reload_sshd
fi
rm -f "$new" "$old"
if ! id "$account" > /dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
  # No password can match. An account that is locked instead would be refused by sshd on some systems.
  usermod --password '*' "$account"
fi
install -d -m 0755 "$SSH_DIR/authorized_keys.d"
printf 'restrict,port-forwarding,from="%s" %s\n' "$from" "$key" > "$keys.new"
chmod 0644 "$keys.new"
mv "$keys.new" "$keys"
mkdir -p "$(dirname "$dir")"
install -d -o "$account" -g "$gid" -m 2750 "$dir"
echo "Ready: $account may place $dir/hub.sock from $from, and only the group $group may use it."

# This server's address on the way to the worker, and whatever differs from what the worker expects.
address="$(ip -o route get "${from%/*}" 2> /dev/null | sed -n 's/.* src \([^ ]*\).*/\1/p' || true)"
# Read to the end: with pipefail, a reader that stops early would end this script.
port="$(sshd -T | awk '$1 == "port" && !port { port = $2 } END { print port }')"
options=''
[ "$port" = 22 ] || options+=" --port $port"
[ "$account" = hub-worker ] || options+=" --account $account"
[ "$dir" = /var/lib/local-inference-hub ] || options+=" --socket $dir/hub.sock"
echo "Finish on the worker, in the hub's state directory:"
echo
echo "   local-inference-hub connect setup ${address:-<address of this server>} $fingerprint$options"
