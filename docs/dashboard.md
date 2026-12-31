# Dashboard deployment (Docker)

The dashboard is a separate, single-operator React application with a small Fastify backend, designed to run on the Ubuntu studio server. The Windows worker remains the authoritative job scheduler and SQLite ledger. The dashboard can be restarted or stopped without stopping jobs, resetting usage, or weakening limits. The browser never receives the hub token. There is no Docker socket, host filesystem, CLI credential store, or ledger mount.

![The dashboard with example data: request and spend totals, provider budgets, usage of the last 14 days, agent jobs and the server connection](../website/public/dashboard.png)

## 1. Prepare the Windows worker

Complete the [Windows installation](windows.md) through the LAN health check, or deploy the worker using the [npm guide](npm.md). `local-inference-hub init` generates a dedicated `GATEWAY_DASHBOARD_TOKEN` in the worker's private `.env`. For an older installation without one, generate a new random token with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` in a private terminal and add it to `.env`. Do not reuse the worker or admin key; restart the native worker as its authorized account after adding it.

Use a trusted HTTPS certificate with a SAN matching the actual hostname/IP in HUB_URL; retain its private key on Windows and copy only its public CA certificate (or trusted self-signed certificate) to the dashboard host. See [Windows deployment](windows.md). Never disable TLS verification.

Example for a desktop in LAN and a Docker host in Servers VLAN (replace all addresses):

```json
{
  "host": "192.168.1.50",
  "port": 8787,
  "allowedIps": ["192.168.20.10"],
  "tls": {
    "keyFile": "C:\\AI\\certs\\key.pem",
    "certFile": "C:\\AI\\certs\\cert.pem"
  }
}
```

Merge these fields into the existing worker config. Follow [Windows firewall setup](windows.md#5-restrict-windows-and-network-firewalls) for the exact elevated commands, including inspection and the native alternative. The example restricts TCP 8787 to one local and one remote IP on the Private profile. Use Domain only if applicable. Confirm the network profile and audit any older broader allow rules; the firewall script does not remove unrelated rules or override group policy. On the UniFi router, allow the actual Docker host IP from Servers VLAN to the desktop IP on TCP 8787, plus established/related return traffic. Do not allow arbitrary inter-VLAN connections or forward the port from WAN.

Default Docker bridge egress on Linux is normally masqueraded to the host's LAN IP. Verify the source seen by the worker rather than assuming it: a custom routed Docker network, Docker Desktop, VPN or NAT can behave differently. Add the actual trusted source to the worker allowlist and firewall if necessary. Keep existing Hermes sources too.

## 2. Install Docker and clone the dashboard

On Ubuntu, Docker Engine with Compose v2 is required. If it is not installed, follow [Docker's official Ubuntu installation guide](https://docs.docker.com/engine/install/ubuntu/) to configure its signed apt repository. On a host already configured with that repo:

```bash
sudo apt update
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin git curl openssl
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
```

On an existing Docker host, do not reinstall or remove packages; check `docker compose version`. Examples below use `sudo docker` if the account requires it. Docker daemon access is privileged; do not grant it casually to agent accounts.

```bash
git clone https://github.com/ianchak/local-inference-hub.git
cd local-inference-hub
# For a reproducible installation, optionally check out the matching published release tag.
cp .env.dashboard.example .env.dashboard
chmod 600 .env.dashboard
mkdir -p secrets certs
chmod 700 secrets
```

In `.env.dashboard`, set the actual worker HTTPS origin (without `/v1`), browser origin, local bind address and file paths:

```dotenv
HUB_URL=https://192.168.1.50:8787
DASHBOARD_BIND_IP=127.0.0.1
DASHBOARD_ORIGIN=http://localhost:8788
DASHBOARD_SESSION_MINUTES=480
HUB_CA_FILE=./certs/hub-ca.pem
DASHBOARD_TOKEN_FILE=./secrets/dashboard-token
DASHBOARD_PASSWORD_FILE=./secrets/dashboard-password
```

Keep the default loopback binding. Transfer the worker's **public CA certificate** using the trusted channel and fingerprint check in the Windows guide. Place it at `certs/hub-ca.pem`. Enter the scoped worker dashboard token under a hidden prompt (Bash).

A password for the browser is optional as long as only this host can reach the dashboard, which is the default. Without one the dashboard opens directly, and everyone with an account on this host, or an SSH tunnel to it, can see it and change budgets. The commands below create an empty password file, which means no password; an existing one keeps its password. To set one, run the `openssl` line as well and store the password in a private password manager.

```bash
umask 077
read -rsp 'Paste the Windows GATEWAY_DASHBOARD_TOKEN: ' token; echo
printf '%s' "$token" > secrets/dashboard-token
unset token
touch secrets/dashboard-password
# Optional, but required for access through a reverse proxy:
# openssl rand -hex 32 > secrets/dashboard-password
chmod 644 certs/hub-ca.pem
# The image runs as uid 1000. Use the actual mapped uid for rootless/userns Docker.
sudo chown 1000:1000 secrets/dashboard-password secrets/dashboard-token
sudo chmod 400 secrets/dashboard-password secrets/dashboard-token
sudo docker compose --env-file .env.dashboard -f compose.dashboard.yaml config -q
sudo docker compose --env-file .env.dashboard -f compose.dashboard.yaml up -d --build
sudo docker compose --env-file .env.dashboard -f compose.dashboard.yaml ps
curl -fsS http://127.0.0.1:8788/healthz
```

Use `sudo docker compose --env-file .env.dashboard -f compose.dashboard.yaml logs --tail=100 dashboard` to inspect startup problems. `healthz` reports only dashboard process health, not gateway connectivity; verify the UI in the browser. Do not copy the worker's TLS private key, CLI login files, or general admin token. For rootless Docker/user namespace remapping, adjust the file ownership to the container's mapped uid; keep them inaccessible to unrelated host users. On Windows Docker Desktop the secret file access is controlled by Windows ACLs and the file-sharing backend.

### Browser access

Default binding is loopback-only on the Docker host. For remote administration over an SSH tunnel:

```bash
ssh -N -L 8788:127.0.0.1:8788 your-user@your-studio-server
```

Open `http://localhost:8788/dashboard/`. If you set a password, sign in with the one in `secrets/dashboard-password`, not a hub token. Keep the browser hostname exactly `localhost` to match `DASHBOARD_ORIGIN`. No direct LAN HTTP access is supported.

For always-on LAN access, use a TLS reverse proxy such as the studio's Nginx Proxy Manager. This needs a password: with an HTTPS origin or a `DASHBOARD_BIND_IP` other than loopback, the dashboard does not start without one. Set `DASHBOARD_ORIGIN=https://hub-dashboard.your-private-domain` (exact origin, including nonstandard port if used). Preserve the public Host header. Proxy upstream HTTP only via loopback or a private Docker network; if the proxy is on a different host, use a protected tunnel/private network and restrict the published port to that proxy at the host and router firewalls. The browser connection must be HTTPS, with secure cookies. Prefer a shared private Docker network if the reverse proxy is itself a container; avoid publishing the backend port on the LAN. If binding the published port to a host interface, audit Docker's own firewall forwarding rules (published ports can bypass ordinary UFW rules) and use Docker-aware restrictions. Do not expose this service to the internet.

Docker Desktop on Windows is also possible: use an HTTPS hub hostname resolving to the Windows worker IP (or host.docker.internal with a matching TLS certificate), confirm the worker-observed source IP and allow only that source. This does not move the logged-in CLI into Docker. For the studio, deploying the dashboard on the Ubuntu server remains recommended.

## 3. What to expect

- Live provider/route readiness, admitted/completed/failed usage, token counts, and USD charged, reserved, and remaining for metered providers.
- How full the plan of each subscription is, as its CLI reports it, when its limits reset and [where jobs stop](providers.md#plan-limits-of-codex-and-claude).
- Daily/monthly UTC request allowances; 14-day interactive usage trends and running/queued workload counts.
- Recent metadata-only CLI jobs (search and status filter); no prompt or result content. API inference is represented by in-flight counts, not individual job records.
- The [server connection](connect.md), once one is set up: its state and duration, the server, account and socket, reconnects and the last problem.
- Edit existing provider limits independently of other providers, pause/resume new admissions, and reject concurrent stale edits. All changes are persisted and audited by the Windows ledger. Lowering a limit does not cancel already admitted work. Pausing immediately cancels queued CLI jobs using that budget provider and blocks new admissions; running work may finish.
- Explicit offline/stale-data warning. On upstream failure the dashboard cannot change budgets; the native worker continues enforcing its last persisted settings. With a password, sessions expire and are cleared on restart.
- Request allowances are **the hub's own limits**, not the plan's. Plan usage is what the CLI said last, up to 10 minutes ago. Metered USD is a conservative gateway estimate or reconciled amount; other clients and provider fees may not be reflected.

## 4. Acceptance and maintenance

- Confirm the dashboard works from the intended LAN client or SSH tunnel, but its HTTP port is not reachable by unauthorized clients.
- Confirm TLS verification succeeds without bypass flags; a wrong CA or host name fails closed.
- Test login if you set a password, provider status, start a read-only test job, observe it running and completed, adjust a harmless budget, check audit and restart persistence, then restore the intended limit.
- Test disconnecting the dashboard from the worker. Verify the stale-state indication, that edits fail, and that Hermes retains independent access and budget enforcement.
- Rotate dashboard token/password by replacing the private files and restarting the respective services. Restart the worker for token rotation; recreate the dashboard container for updated file-backed credentials. Docker healthcheck only measures the dashboard process; upstream reachability is displayed separately.
- Update a main-branch checkout with `git pull --ff-only`, then repeat `sudo docker compose --env-file .env.dashboard -f compose.dashboard.yaml up -d --build`. If you deploy pinned tags, fetch tags and check out the matching new release tag instead. To stop the dashboard only: `sudo docker compose --env-file .env.dashboard -f compose.dashboard.yaml down`. Dashboard has no database to back up; maintain the Windows ledger backups as before.

The dashboard is a scoped operator interface, not a multi-user authentication system or a complete provider billing console. Keep both services private and verify real CLI billing/provider behavior on your machine.
