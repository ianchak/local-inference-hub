# Use it from another machine

| Who wants to use the hub | Way |
| - | - |
| Services or containers on one server that the worker can reach over SSH | **Server connection.** Nothing listens on the worker's network, no certificate, no firewall rule. Also works across VLANs and behind NAT |
| Several machines, or a client that can only use a URL | [LAN listener with TLS](#lan-listener-with-tls) |
| Only the user's browser, for the dashboard | [Dashboard from elsewhere](#dashboard-from-elsewhere) |

If somebody struggles with certificates, a 403 or a firewall, and the client is a service on one Linux server, change to the server connection: it takes a few minutes and has none of these. Turning off certificate checks (`curl -k`, `NODE_TLS_REJECT_UNAUTHORIZED=0`) or setting `allowInsecureLanHttp` gives the token, the tasks and the answers to everybody who can read the traffic.

## Server connection

The worker opens an SSH connection to the server. There it ends in one Unix socket that leads back to the hub. The key can place this socket and do nothing else.

You need: a Debian or Ubuntu server with OpenSSH, root on it once, and the OpenSSH client on the worker, which Windows 10 and 11 have. In this example the worker is `192.168.1.50`, the server `192.168.20.10`, and the service runs in a container as user and group `10001`.

**1. Worker: listen on this machine only.** In `gateway.config.json`: `"host": "127.0.0.1"`, no `tls`, `"allowedIps": []`. Restart the gateway.

**2. Worker: create the key.** In the state directory:

```sh
local-inference-hub connect key
```

It prints the path of a script for the server and the command to run there, with the key already in it.

**3. Server: allow the worker.** Copy the script there, for example with `scp <path it printed> user@192.168.20.10:connect-server.sh`, then run the printed command as root with the two missing values:

```sh
sudo bash connect-server.sh setup --key 'ssh-ed25519 AAAA... hub-worker' --from 192.168.1.50 --group 10001
```

`--from` is the worker's address as the server sees it, or its network such as `192.168.1.0/24` if the address changes. `--group` is the group of the service: a name, or the number for a container. It creates the account `hub-worker`, a rule for it in the SSH configuration and the socket's folder, and takes the rule back if the SSH server does not accept it. Other accounts sign in as before.

**4. Worker: confirm the server.** Run the command that step 3 printed. It holds the server's fingerprint:

```sh
local-inference-hub connect setup 192.168.20.10 SHA256:...
```

`It works.` means that the socket was placed.

**5. Worker: keep it open** with `local-inference-hub connect`. It is a program of its own, next to the gateway, and comes back by itself after an interruption. [setup.md](setup.md#6-start-it-with-the-machine) shows how to start it with the machine: add `connect` to the parts.

**6. Server: use it.** The worker token is `GATEWAY_TOKEN` from the hub's `.env`. The user copies it into the secret store of the service; the other two tokens stay on the worker.

```sh
read -rsp 'Worker token: ' GATEWAY_TOKEN; echo
sudo curl --unix-socket /var/lib/local-inference-hub/hub.sock -fsS http://hub/v1/providers -H "Authorization: Bearer $GATEWAY_TOKEN"
```

For a container, mount the folder and not the socket, because each new connection makes a new socket:

```yaml
services:
  app:
    user: "10001:10001"
    volumes:
      - { type: bind, source: /var/lib/local-inference-hub, target: /run/local-inference-hub, read_only: true }
```

In Node.js pass `socketPath: '/run/local-inference-hub/hub.sock'` to `http.request`; in Python use an HTTP client with Unix sockets, such as `httpx.HTTPTransport(uds=...)`. Any host name in the URL will do.

`sudo bash connect-server.sh check` on the server says whether the hub answers. A worker that is switched off is a normal state: the service should then go on without it.

**Change or remove it.** Run `setup` again to change the key, address or group. `sudo bash connect-server.sh remove` takes the account, the rule and the folder away; then stop `connect` on the worker and delete the files named `connection*` in the state directory.

What `connect` says when it does not work is in [troubleshooting.md](troubleshooting.md#the-server-connection).

## LAN listener with TLS

Four things have to fit together. The full commands for Windows, with OpenSSL and the firewall, are in sections 4 to 6 of `docs/windows.md` in the installed package, or [online](https://local-inference-hub.imrecsige.dev/docs/windows).

1. **A fixed address** for the worker (DHCP reservation in the router).
2. **A certificate that names this address** in its Subject Alternative Name, signed by a private CA. Clients get the CA's public certificate only. The keys stay on the worker, and the CA's key best offline.
3. **The configuration:**

   ```json
   {
     "host": "192.168.1.50",
     "allowedIps": ["192.168.20.10"],
     "tls": { "keyFile": "C:\\...\\certs\\hub.key", "certFile": "C:\\...\\certs\\hub.pem" }
   }
   ```

4. **A firewall rule** for TCP 8787 from these clients only. On Windows an administrator runs `scripts/configure-firewall.ps1` of the package.

Clients then name the CA: `curl --cacert hub-ca.pem`, `NODE_EXTRA_CA_CERTS=hub-ca.pem` for Node.js, `REQUESTS_CA_BUNDLE=hub-ca.pem` for Python's requests.

| What the client sees | Reason |
| - | - |
| Unable to get local issuer certificate, self-signed certificate | The client does not know the CA: give it `hub-ca.pem` |
| Host name or IP does not match | The certificate does not name the address in the URL. Sign a new one |
| Certificate has expired | Sign a new one with the same CA |
| 403 `Client IP is not allowed` | The address the hub sees is not in `allowedIps`. The worker itself counts as well: a test there comes from its own LAN address. A container usually comes from its host's address |
| 401 `Unauthorized` | Not the worker token |
| No answer | The hub is not running, the firewall, or a Windows network with the profile Public |

## Dashboard from elsewhere

The dashboard listens on the worker only, and its page works under exactly the address in `DASHBOARD_ORIGIN`.

- **With SSH access to the worker:** `ssh -N -L 8788:127.0.0.1:8788 user@worker`, then open `http://localhost:8788/dashboard/`.
- **Always on, on a Linux server:** the Docker dashboard. It needs the LAN listener with TLS, the token `GATEWAY_DASHBOARD_TOKEN`, and for other browsers an HTTPS proxy in front and a dashboard password. The steps are in `docs/dashboard.md`, or [online](https://local-inference-hub.imrecsige.dev/docs/dashboard).
