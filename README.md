# Homelab VM Control Center

Manage a fleet of Linux VMs over SSH: VM inventory, a **unified Services overview** (systemd, discovered dynamically on every VM), per-service context menus, service details/logs, and xterm.js terminals.

## Run

```bash
npm install
npm run dev:demo     # simulated VMs (incl. one that goes offline) — no SSH needed; UI on http://localhost:5173
npm run dev          # real VMs: add them under "Virtual Machines"
npm run build && npm start   # production: API + built UI on http://0.0.0.0:4000
npm run typecheck && npm test -w server
```

## Container deployment with persistent data

A production Dockerfile and Compose service are included. Compose bind-mounts a host data directory at `/data` and sets `VMCC_DATA_DIR=/data`, so `proxmox.json`, `vms.json`, service settings, known hosts, and discovery SQLite remain on the host when the application image/container is replaced.

```bash
cp .env.example .env
# Edit .env: set VMCC_HOST_DATA_DIR to a stable host path and VMCC_UID/VMCC_GID to its owner.
mkdir -p "$(grep '^VMCC_HOST_DATA_DIR=' .env | cut -d= -f2-)"
docker compose up -d --build
docker compose logs vmcc | grep '\[storage\]'
```

Use a stable absolute `VMCC_HOST_DATA_DIR` (for example `/srv/vmcc-data`) if the repository directory itself may move or be recreated. The default HTTP bind is localhost-only because VMCC has no built-in login; expose it elsewhere only behind an authenticating reverse proxy/firewall. Repeat `docker compose up -d --build` for updates and keep the host data directory. For SSH key authentication, mount the control-center key directory read-only into `/home/node/.ssh` (or configure each VM with a mounted key path); never bake private keys into the image.

SSH credentials can be reused from the **Settings → SSH credential vault** or created directly while adding a VM. Vault entries are encrypted with AES-256-GCM and API responses include metadata only, never password or passphrase values. On first start, VMCC creates a random 0600 `credentials.key` beside `credentials.vault` if `VMCC_VAULT_KEY` is not configured. For stronger protection if the data directory or its backups are exposed, set `VMCC_VAULT_KEY` to a separately stored 64-character key from `openssl rand -hex 32`. Keep that key backed up separately; losing it makes the encrypted vault unrecoverable. Existing SSH secrets in `vms.json` are migrated into the vault on startup and removed from that file. VMCC has no built-in login, so continue to restrict network access.

To migrate from an existing container, first stop it and read the `[storage] Persistent application data directory` path from its logs. Before removing that container, copy the **contents** of that whole directory (including `proxmox.json`, `vms.json`, and `discovery/`) into `VMCC_HOST_DATA_DIR`, then make the directory writable by the configured UID/GID. If the old container was already removed without a mounted volume or backup, the container's writable-layer data may no longer be recoverable.

## UI library

The frontend is built on **[@enterprise-ui/react](https://github.com/iant89/ENTERPRISE-UI)** (AppShell, Table, DropdownMenu, Dialog, Tabs, Toast, LogViewer, …). The package isn't on npm yet, so a packed tarball is vendored in `vendor/` and referenced from `web/package.json`. To refresh it from a local checkout of the library:

```bash
scripts/update-enterprise-ui.sh ../ENTERPRISE-UI
```

The script first runs a read-only freshness check: if `vendor/` already holds a tarball built from the checkout's current clean commit (and the tarball is unmodified), it exits without rebuilding or reinstalling; it also warns when the checkout is behind its upstream. Build provenance (commit + sha256) is recorded in `vendor/.enterprise-ui-build`.

The vendored build includes two additions that live on the library's `m3/log-viewer` branch (not yet merged): the `LogViewer` component and `DropdownMenu`'s `presentation="auto"` bottom-sheet mode. Only xterm.js sessions (a real PTY) remain app-specific; the library's `Terminal` is a command console.

Most app config/state lives in `data/` as JSON (`vms.json`, `proxmox.json`, `registry.json`, `service-meta.json`, `settings.json`, `known-hosts.json`). Discovery jobs and inventory use a separate SQLite database under `data/discovery/`. Set `VMCC_DATA_DIR` to a writable **persistent** directory when deploying; if VMCC runs in an ephemeral container, mount that directory as a volume or saved Proxmox connections and SSH VMs will disappear when the container is recreated. The resolved directory is printed in the server startup log.
Env: `PORT` (4000), `HOST` (0.0.0.0), `VMCC_DATA_DIR`, `VMCC_DEMO=1`, `VMCC_ALLOWED_ORIGINS`.

> The API has no login of its own. It listens on all network interfaces by default so container platforms and external health checks can reach it. Restrict access with a firewall or an authenticating reverse proxy before exposing it publicly. Mutating requests and terminal WebSockets are same-origin checked.

## Proxmox VE

Add a Proxmox VE API endpoint from the **Proxmox** navigation page using a dedicated API token ID (`user@realm!tokenid`) and secret. The integration inventories QEMU VMs and LXC containers and supports start, graceful shutdown, and reboot. Use least-privilege Proxmox ACLs: `VM.Audit` for guest inventory, `Sys.Audit` for node enumeration, `VM.PowerMgmt` for power controls, and `VM.Monitor` for QEMU Guest Agent IP lookup. When token privilege separation is enabled, grant required ACLs to both the user and token. API token secrets are stored locally in `data/proxmox.json` with owner-only file permissions and are never returned by the API. Disable TLS verification only for a trusted Proxmox server with a self-signed certificate. If guest inventory is empty, the UI explains the relevant visibility permissions; the integration also falls back from `/cluster/resources?type=vm` to per-node QEMU/LXC inventory for compatibility. **Get IP** uses the QEMU Guest Agent (install and enable it in the VM, with `VM.Monitor` permission) or the Proxmox LXC interfaces API. It excludes loopback/link-local addresses and lets you explicitly choose an address to prefill VM registration; verify that the selected address is reachable from the VMCC host.

Proxmox inventory and lifecycle controls are separate from **Virtual Machines**. Use **Add as SSH VM** beside a listed guest to open the normal VM registration form with its display name and stable Proxmox identity prefilled. Enter the guest's reachable SSH hostname/IP, username, and authentication yourself; these are never inferred from Proxmox. Once registered, the guest can use the existing discovery and terminal features.

### Proxmox Discovery Provider

To expose selected saved connections as Discovery Center targets, set `VMCC_DISCOVERY_PROXMOX_CONNECTIONS` to one or more Proxmox connection UUIDs, separated by commas, then restart VMCC. The connection ID is shown on each Proxmox card. The provider only makes bounded read-only API inventory requests for nodes, QEMU guests, and LXC guests; it never starts, stops, or reboots guests. To enable an explicit SSH path for selected guests, configure `VMCC_DISCOVERY_PROXMOX_GUEST_SSH_TARGETS` mappings to already-registered VM IDs that are separately allowlisted for SSH. The guest detail panel then offers a separate platform/systemd discovery job using that VM's saved SSH settings; addresses and credentials are never inferred from Proxmox. Use a dedicated read-only token/connection for Proxmox discovery when possible. See [discovery setup and limits](docs/discovery-foundation.md#optional-proxmox-inventory-provider) for syntax, safety bounds, and the guest-targeting boundary.

## Podman Discovery Provider

To expose Podman inventory for selected SSH hosts, set `VMCC_DISCOVERY_PODMAN_TARGETS` to registered VM IDs also present in `VMCC_DISCOVERY_SSH_TARGETS`, restart VMCC, then select **Include Podman containers** in Discovery Center. The provider reports the current SSH user's Podman scope (rootless/rootful) and does not use sudo or access another user's container store. See [discovery setup and limits](docs/discovery-foundation.md#optional-podman-inventory-provider) for collected fields and safety boundaries.

## Kubernetes Discovery Provider

To expose an explicitly selected Kubernetes context on an SSH-managed host, configure `VMCC_DISCOVERY_KUBERNETES_CONTEXTS` as `registered-vm-id=context-name` mappings and ensure each VM is also in `VMCC_DISCOVERY_SSH_TARGETS`. The context must be present in that SSH user's trusted default kubeconfig; only the configured context is queried. Select **Include Kubernetes resources** in Discovery Center. Kubernetes API permissions and kubeconfig authentication remain operator-controlled. See [discovery setup and limits](docs/discovery-foundation.md#optional-kubernetes-inventory-provider) for exact scope and safety limits. Operators should also review the [Discovery operations and release checks](docs/discovery-operations.md) for retention, backups, restores, and release hardening.

## Services feature

| Area | Implementation |
| --- | --- |
| Discovery | `systemctl list-units` + `list-unit-files` (2 batched calls) over **one pooled SSH connection per VM**; on startup, on a configurable interval, and on demand (all / per VM / per service). |
| Identity | `vmId:unitName`. Same unit on two VMs = two services; discovery is an upsert, so no duplicates. |
| Separation | Discovered state (`registry.json`) and user metadata (`service-meta.json`: display name, description, URL, tags, notes, monitoring) are stored separately; rediscovery never writes metadata. Vanished units are flagged `available: false`, not deleted. |
| Safety | Unit names validated (`*.service`, strict charset, no leading `-`) *and* must already exist in the registry; commands are argv arrays, shell-quoted, `--` before the unit; no frontend-supplied command text. Lifecycle ops refuse unreachable VMs, and always re-read real systemd state afterwards. |
| URLs | Precedence: per-service config → VM-specific template → global template (Settings). Host/port/protocol/path or full override, validated (http/https only, no credentials). Never guessed from names. |
| Ping | Fixed `ping -c4 -W2 -w10 <ip>` after DNS lookup; distinguishes DNS failure / host unreachable / packet loss / success (TCP fallback if `ping` is missing). |
| Test Connection | HTTP(S) GET with 8 s timeout; reports status, timing, TLS validity, and maps refused / timeout / DNS / TLS errors. |
| Logs | `journalctl -u … -n {50,100,250,500}`; live follow via SSE; pause/resume and search via the library's `LogViewer`. |
| Realtime | `/api/events` (SSE) pushes registry snapshots to all open browsers. |

### API
`GET /api/services` · `GET /api/services/summary` · `POST /api/services/discover` · `POST /api/services/refresh-all` · `GET /api/services/:id` · `GET …/logs?lines=` · `GET …/logs/stream` · `GET …/metrics` · `GET …/dependencies` · `PUT …/config` · `POST …/{start,stop,restart,enable,disable,ping,test-connection,refresh}`.
Types are in `shared/types.ts`. VM endpoints under `/api/vms`, settings under `/api/settings`.

### Remote host requirements
systemd, SSH access, and (for non-root users) passwordless sudo for `systemctl`/`journalctl` — enable "Use sudo" on the VM. Host keys are pinned on first connect (trust-on-first-use).
