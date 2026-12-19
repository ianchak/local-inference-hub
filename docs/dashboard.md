# Dashboard deployment (Docker)

The dashboard is a separate, single-operator React application with a small Fastify backend, designed to run on the Ubuntu studio server. The Windows worker remains the authoritative job scheduler and SQLite ledger. The dashboard can be restarted or stopped without stopping jobs, resetting usage, or weakening limits. The browser never receives the hub token. There is no Docker socket, host filesystem, CLI credential store, or ledger mount.

## 1. Prepare the Windows worker

Update the hub to v0.3.0 and run `npm ci`. Keep your existing workspaces and budget settings. Generate a **new** random token (at least 32 characters) and add it as `GATEWAY_DASHBOARD_TOKEN` to the worker's private `.env`. Do not reuse the worker or admin token. Restart the native worker as its authenticated Windows account.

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

Merge these fields into the existing worker config. On Windows, run elevated PowerShell:

```powershell
.\scripts\configure-firewall.ps1 -WorkerIp 192.168.1.50 -AllowedRemoteIp 192.168.20.10 -WhatIf
.\scripts\configure-firewall.ps1 -WorkerIp 192.168.1.50 -AllowedRemoteIp 192.168.20.10
```

The example restricts TCP 8787 to one local and one remote IP on the Private profile. Use Domain only if applicable. Confirm the network profile and audit any older broader allow rules; this script does not remove unrelated rules or override group policy. On the UniFi router, allow the actual Docker host IP from Servers VLAN to the desktop IP on TCP 8787, plus established/related return traffic. Do not allow arbitrary inter-VLAN connections or forward the port from WAN.

Default Docker bridge egress on Linux is normally masqueraded to the host's LAN IP. Verify the source seen by the worker rather than assuming it: a custom routed Docker network, Docker Desktop, VPN or NAT can behave differently. Add the actual trusted source to the worker allowlist and firewall if necessary. Keep existing Hermes sources too.

## 2. Run the dashboard container

On the Linux Docker host, from the repository root:

```bash
cp .env.dashboard.example .env.dashboard
mkdir -p secrets certs
chmod 700 secrets
openssl rand -hex 32 > secrets/dashboard-password
# Place the exact GATEWAY_DASHBOARD_TOKEN from Windows in secrets/dashboard-token
# Copy the worker's public CA certificate to certs/hub-ca.pem.
# Edit HUB_URL in .env.dashboard to match the actual certificate's SAN.
# The container is non-root (uid 1000). Compose file secrets are bind mounts;
# use restrictive file permissions readable only by that uid and authorized host administrators.
sudo chown 1000:1000 secrets/dashboard-password secrets/dashboard-token
sudo chmod 400 secrets/dashboard-password secrets/dashboard-token
chmod 644 certs/hub-ca.pem
docker compose --env-file .env.dashboard -f compose.dashboard.yaml up -d --build
docker compose --env-file .env.dashboard -f compose.dashboard.yaml ps
```

Do not copy the worker's private TLS key, CLI login files, or general admin token. Store the generated dashboard password in your password manager before setting root-owned permissions. For rootless Docker/user namespace remapping, adjust the file ownership to the container's mapped uid; keep them inaccessible to unrelated host users. On Windows Docker Desktop the secret file access is controlled by Windows ACLs and the file-sharing backend.

### Browser access

Default binding is loopback-only on the Docker host. For remote administration over an SSH tunnel:

```bash
ssh -N -L 8788:127.0.0.1:8788 your-user@your-studio-server
```

Open `http://localhost:8788/dashboard/`. Use the dashboard password, not a hub bearer token. No direct LAN HTTP access is supported.

For always-on LAN access, use a TLS reverse proxy such as the studio's Nginx Proxy Manager. Set `DASHBOARD_ORIGIN=https://hub-dashboard.your-private-domain` (exact origin, including nonstandard port if used). Preserve the public Host header. Proxy upstream HTTP only via loopback or a private Docker network; if the proxy is on a different host, use a protected tunnel/private network and restrict the published port to that proxy at the host and router firewalls. The browser connection must be HTTPS, with secure cookies. Prefer a shared private Docker network if the reverse proxy is itself a container; avoid publishing the backend port on the LAN. If binding the published port to a host interface, audit Docker's own firewall forwarding rules (published ports can bypass ordinary UFW rules) and use Docker-aware restrictions. Do not expose this service to the internet.

Docker Desktop on Windows is also possible: use an HTTPS hub hostname resolving to the Windows worker IP (or host.docker.internal with a matching TLS certificate), confirm the worker-observed source IP and allow only that source. This does not move the logged-in CLI into Docker. For the studio, deploying the dashboard on the Ubuntu server remains recommended.

## 3. What to expect

- Live provider/route readiness, admitted/completed/failed usage, token counts, and USD charged, reserved, and remaining for metered providers.
- Daily/monthly UTC request allowances; 14-day interactive usage trends and running/queued workload counts.
- Recent metadata-only CLI jobs (search and status filter); no prompt or result content. API inference is represented by in-flight counts, not individual job records.
- Edit existing provider limits independently of other providers, pause/resume new admissions, and reject concurrent stale edits. All changes are persisted and audited by the Windows ledger. Lowering a limit does not cancel already admitted work. Pausing immediately cancels queued CLI jobs using that budget provider and blocks new admissions; running work may finish.
- Explicit offline/stale-data warning. On upstream failure the dashboard cannot change budgets; the native worker continues enforcing its last persisted settings. Sessions expire and are cleared on restart.
- Subscription quotas/credits are **local request allowances**, not vendor-reported remaining balances. Metered USD is a conservative gateway estimate or reconciled amount; other clients and provider fees may not be reflected.

## 4. Acceptance and maintenance

- Confirm the dashboard works from the intended LAN client or SSH tunnel, but its HTTP port is not reachable by unauthorized clients.
- Confirm TLS verification succeeds without bypass flags; a wrong CA or host name fails closed.
- Test login, provider status, start a read-only test job, observe it running and completed, adjust a harmless budget, check audit and restart persistence, then restore the intended limit.
- Test disconnecting the dashboard from the worker. Verify the stale-state indication, that edits fail, and that Hermes retains independent access and budget enforcement.
- Rotate dashboard token/password by replacing the private files and restarting the respective services. Restart the worker for token rotation; recreate the dashboard container for updated file-backed credentials. Docker healthcheck only measures the dashboard process; upstream reachability is displayed separately.
- Update with `git pull`, then repeat `docker compose --env-file .env.dashboard -f compose.dashboard.yaml up -d --build`. Dashboard has no database to back up; maintain the Windows ledger backups as before.

The dashboard is a scoped operator interface, not a multi-user authentication system or a complete provider billing console. Keep both services private and verify real CLI billing/provider behavior on your machine.
