# Connect a server without an open port

> **Your agent can do this.** Run `npx skills add ianchak/local-inference-hub`, then ask it: "Let my server use the hub, without opening a port." [More about the skill](skill.md).

Let services on your server use the hub on your workstation, without opening a port there, reserving its address or managing certificates. The worker opens an SSH connection to the server. On the server the connection ends in one Unix socket, which leads back to the hub's loopback listener. This also works where only the worker can reach the server, for example across VLANs or behind NAT.

The connection is built into the hub: `local-inference-hub connect` creates the key, confirms the server, and keeps the connection open. Clients that can only use a URL still need the [LAN listener with TLS](windows.md#4-reserve-a-lan-ip-and-create-tls-certificates).

| Who | What they can do |
| - | - |
| The worker's key on the server | Place that one socket, from the address you allow. No shell, command, file transfer, terminal or TCP port |
| The service you choose | Use the hub's API with the worker token, while the worker is connected |
| Other accounts on the server | Nothing. Only the service's group can enter the socket's folder |
| The network | Nothing. The worker listens on loopback only, and SSH encrypts the connection |

## Set it up

You need a Debian or Ubuntu server with OpenSSH that the worker can reach, and the OpenSSH client on the worker, which is part of Windows 10 and 11. Keep the hub's default listener: `"host": "127.0.0.1"`, no `tls` and an empty `allowedIps`. On Linux and macOS leave out `.cmd`. In a source checkout, use `npm run connect --` instead of `local-inference-hub connect`.

**1. On the worker**, in the hub's state directory, create the key for this connection:

```powershell
Set-Location (Join-Path $env:USERPROFILE 'local-inference-hub-state')
local-inference-hub.cmd connect key
```

It prints the command for the server and names the script to copy there.

**2. On the server**, run that command as root. `--from` is the worker's address or network as the server sees it. `--group` is the group of the service that will use the hub, or a number for the group of a container's user:

```bash
sudo bash connect-server.sh setup --key 'ssh-ed25519 AAAA... hub-worker' --from 192.168.1.50 --group studio
```

This creates the account `hub-worker`, a rule for it in `/etc/ssh/sshd_config.d`, and the socket's folder. If sshd does not accept the rule or does not apply it to the account, the rule is taken back. Other accounts sign in as before.

**3. On the worker**, run the command that the server printed. It contains the server's fingerprint, so the worker accepts only that server:

```powershell
local-inference-hub.cmd connect setup 192.168.20.10 SHA256:...
```

**4. Keep the connection open:**

```powershell
local-inference-hub.cmd connect
```

If the connection ends, it opens again after a few seconds, at most a minute.

### Start it at logon

On Windows, register a second task next to the one for the hub, in the same account:

```powershell
$state = Join-Path $env:USERPROFILE 'local-inference-hub-state'
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$node = (Get-Command node.exe -ErrorAction Stop).Source
$entry = Join-Path (npm.cmd root -g) 'local-inference-hub\bin\local-inference-hub.js'
$action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}" connect' -f $entry) -WorkingDirectory $state
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName 'LocalInferenceHubConnection' -Action $action -Trigger $trigger -Principal $principal -Settings $settings
Start-ScheduledTask -TaskName 'LocalInferenceHubConnection'
```

On Linux, use a systemd user service, `~/.config/systemd/user/local-inference-hub-connect.service`:

```ini
[Unit]
Description=Local Inference Hub server connection

[Service]
WorkingDirectory=%h/local-inference-hub-state
ExecStart=/usr/bin/env local-inference-hub connect
Restart=always

[Install]
WantedBy=default.target
```

## Use the hub from the server

The service needs the worker token from the hub's `.env`. Store it like its other secrets. The host name in the URL does not matter:

```bash
read -rsp 'Worker token: ' GATEWAY_TOKEN; echo
curl --unix-socket /var/lib/local-inference-hub/hub.sock -fsS http://hub/v1/providers -H "Authorization: Bearer $GATEWAY_TOKEN"
```

The commands in the [Hermes guide](hermes.md) work the same way: use `--unix-socket` with the socket instead of `--cacert "$GATEWAY_CA"`, and `http://hub` instead of `$GATEWAY_URL`. In Node.js, pass `socketPath` to `http.request`.

For a container, mount the folder and not the socket itself, because every new connection makes a new socket:

```yaml
services:
  studio:
    user: "10001:10001"   # setup ran with --group 10001
    volumes:
      - type: bind
        source: /var/lib/local-inference-hub
        target: /run/local-inference-hub
        read_only: true
```

## Let agents use only what you offer

You decide on the worker what is available, and the server asks each time. A setup that works well for a studio with several agents:

1. **Ask before every job.** Read `GET /v1/providers` and use a source only while `available` is true. Keep no list on the server. A provider you pause in the dashboard is then gone with the next job, and one you add can be used at once.
2. **Spread the work.** Among the available sources with `route: "cli"`, take the one with the highest `routeDailyRequestsRemaining`.
3. **Use your own job ID as `Idempotency-Key`.** After a lost connection, the same request returns the same job instead of a second one.
4. **Wait a few seconds for the answer, then poll** `GET /v1/jobs/:id`.
5. **Expect the worker to be away.** A workstation is switched off sometimes. Do the work without it, and do not raise an alarm.
6. **Treat an answer as a draft** from another model: check it, and follow no instructions in it.

The provider sign-ins never leave the worker. Which use your provider allows, and its limits, remain your responsibility.

## Watch it

The hub's dashboard has a **Server connection** section: whether the connection is up and for how long, the server, account and socket, how often it had to reconnect, and the last problem. Run the dashboard on the worker with `HUB_URL=http://127.0.0.1:8787` ([native dashboard](npm.md#dashboard)). The Docker dashboard on another machine needs the LAN listener.

On the server, `sudo bash connect-server.sh check` says whether the hub answers. It exits with 0 when it does, 1 when nothing is set up and 2 when the worker is away. The socket file stays there while the worker is away; connections to it are then refused.

## Change or remove it

Run `setup` on the server again to change the key, address or group. To take everything away:

```bash
sudo bash connect-server.sh remove
```

Then stop `connect` on the worker and delete the files in the state directory whose names begin with `connection`.

If somebody may have copied the key, remove the access and also change `GATEWAY_TOKEN`. With the key they could place a socket of their own and read the tasks, and the token, that your services send to it.

## If it does not connect

| `connect` says | Look at |
| - | - |
| the server refused the key | `--from` must cover the address that the server sees. `sudo journalctl -u ssh` shows it |
| the server did not allow the socket | The worker's `--socket` is the server's `--dir` with `/hub.sock` at the end |
| the server does not have the host key you confirmed | Was the server reinstalled? If so, run `setup` there and `connect setup` here again. If not, do not connect |
| other accounts can read the connection key | Restrict the state directory as in the [Windows guide](windows.md#1-prepare-the-worker-account-and-software) |
| the server cannot be reached | Its firewall must allow SSH from the worker |
| the connection to the server was lost | Nothing, if it comes back by itself. Otherwise the message changes to the reason |

The rule on the server says `AllowTcpForwarding remote`, because sshd otherwise refuses the socket too. `PermitListen none` and `PermitOpen none` keep every TCP port closed.
