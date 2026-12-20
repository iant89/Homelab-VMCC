# Discovery foundation: initial decisions

Phase 1 has storage, an internal runner, and an opt-in synthetic REST API. Existing provider and managed-catalog behavior is unchanged, and the demo API cannot run against real SSH targets.

## Storage

- Use built-in `node:sqlite` with Node.js 22.13 or later for discovery. Keep existing JSON stores unchanged.
- Use `$VMCC_DATA_DIR/discovery/discovery.sqlite` (default `data/discovery/discovery.sqlite`) on a local filesystem owned by the VMCC process. New directories and files use modes `0700` and `0600` respectively; operators must restrict access to any pre-existing data directory themselves.
- Apply append-only migrations transactionally via SQLite `user_version`. An application ID distinguishes the discovery database from unrelated SQLite files. Reject unknown or newer schemas rather than resetting data. Schema v9 adds a descending `(created_at, id)` index for paginated saved-job history; a query-plan test guards use of the index for the history ordering.
- Run `npm run benchmark:discovery -w server` for a local synthetic benchmark of a 5,000-job history page and 2,000-row inventory read/comparison. It reports median and p95 timings and removes its temporary SQLite fixture afterward. Results vary by machine and are a measurement baseline, not an enforced performance SLA.
- The storage module provides a consistent SQLite backup to a new file and an offline restore into a fresh destination. Neither operation overwrites an existing file. Stop VMCC before an operator swaps in a verified restored database. Back up the JSON stores separately; a discovery snapshot excludes them.

## Contracts for upcoming increments

- Reference targets by configured VMCC ID, not address or credential. Identify resources by target, resource kind, and canonical provider-native key; attach provider observations separately. Do not merge solely by display name or URL. Parent relationships must stay within authorized inventory scope and cannot form cycles.
- Persist the ordered provider selection before enqueueing. Run one job and one stage at a time initially. Stage completion and its result/event writes must share a transaction. On restart, preserve completed stages and retry interrupted stages only when explicitly retry-safe and within a bounded attempt budget. Jobs with both successful and failed stages end as partial.
- Persist pause and cancel intent. Pause at a stage boundary; cancel prevents further stages and preserves committed results. Repeated control requests must not create new work. REST will be authoritative after reconnect; any SSE message is only a notification.
- Providers must use fixed read-only operations against explicitly configured targets and enforce deadlines and output/result caps before saving inventory. Persist structured diagnostic codes, not raw commands, stderr, environment data, or credentials. No network scanning, implicit guest access, or lifecycle actions in providers. Endpoint testing is deferred until authorization and redirect handling can be enforced.
- Keep detected values and overrides separate. Merge object fields recursively, replace arrays wholesale, and remove an override explicitly to fall back to detection. Inventory never auto-imports or deletes managed records. The legacy systemd path remains unchanged until an explicit, repeat-safe import bridge exists.

## Internal runner

Construct one `DiscoveryJobs` per database in a single backend process, after registering all available handlers. Construction recovers interrupted stages; the host must call `drain()` at startup and after creating or resuming work. Concurrent drain calls share a single worker. Creation snapshots the provider order, with up to 16 stages per job and 100 active (queued, running, or paused) jobs. An interrupted stage can run again only if its handler explicitly opts in and it has used fewer than two attempts. Ordinary handler failures are recorded without retrying and without persisting raw errors.

Pause and cancel are cooperative at stage boundaries and do not stop a handler already in flight. Before enabling real providers, enforce transport deadlines so a stalled handler cannot hold the queue. Real-provider authorization and inventory writes are not included in this increment.

## Synthetic REST smoke test

Start a development backend with a fresh data directory and Node.js 22.13 or later:

```sh
VMCC_DATA_DIR="$(mktemp -d)" VMCC_DEMO=1 VMCC_DISCOVERY_DEMO=1 HOST=127.0.0.1 npm run dev -w server
```

Submit `{ "targetId": "saturn", "providers": ["fixture"] }` as JSON to `POST /api/discovery/jobs`. The response is `202 Accepted` with a `Location` header pointing to the job detail. The fixture only checks that the target is still a configured mock; it does not connect to a host. `GET /api/discovery/jobs?limit=25&offset=0` lists jobs, and `GET /api/discovery/jobs/:id` returns job, stages, and events. `POST /api/discovery/jobs/:id/control` accepts `{"action":"pause"}`, `resume`, or `cancel` and returns `changed: false` for requests that no longer apply. Since the fixture finishes quickly, control requests may arrive after completion.

The demo API is mounted only when both demo flags are enabled. It inherits the existing origin check, not a new authentication layer. The demo database lives in `$VMCC_DATA_DIR/demo/discovery/`; reuse the same directory on restart to inspect prior jobs. The app wakes the worker at startup and after creation/resume. Clients should poll job detail or list for authoritative state; no discovery SSE events are emitted yet.

## Phase 2: inventory persistence

Schema v2 adds resource identities and per-job observations. The identity key is `(target ID, provider ID, resource kind, native key)`; it intentionally does not reconcile between providers. Repeat observations reuse the resource ID without replacing the detected fields from previous jobs. Absence from a run makes no changes to the resource. The internal provider contract currently accepts typed platform and systemd-service observations, with at most 2,000 distinct observations per stage. It rejects duplicate keys, unrecognized fields, and malformed values before writing. Observation persistence and stage completion share a single transaction.

The opt-in demo API now registers `platform` and `systemd` alongside `fixture`. To exercise the inventory path, submit `{ "targetId": "saturn", "providers": ["platform", "systemd"] }`, wait for the job to finish, and read `GET /api/discovery/jobs/:id/inventory`. These stages run fixed `uname` and `systemctl` queries against the mock transport without sudo. The SSH implementation supports a combined stdout/stderr cap, and real SSH targets are available only through the operator opt-in below. Relationships, provider warnings, and run modes remain future work. Discovery does not write to the managed service registry.

## Opt-in standalone SSH validation

On a trusted VMCC deployment, register a standalone Linux host with a least-privilege SSH account that can list systemd units without sudo. Start VMCC outside demo mode with `VMCC_DISCOVERY_SSH_TARGETS=your-vm-id` (comma-separated IDs for multiple targets). An unset or empty list leaves the SSH discovery API disabled. A malformed list disables SSH discovery and logs a warning without blocking VMCC startup. Entries must be lowercase VM IDs, not hostnames, IP addresses, or display names. To confirm an ID, open the VM detail page and look at the segment after `/vms/`. Discovery accepts only registered, non-mock IDs on this list and rechecks eligibility as each provider begins; the API does not accept addresses or credentials. This is an operator target allowlist, **not** user authentication. Keep the API behind a firewall or authenticating reverse proxy, as with existing VMCC endpoints.

Submit `{"targetId":"your-vm-id","providers":["platform","systemd"]}` to `POST /api/discovery/jobs`. Poll the returned job location, then append `/inventory` to read its observations. Repeat the run to check that resource IDs stay stable and confirm that discovery does not import into the catalog. Clear the allowlist and restart to disable this API without deleting inventory. Demo mode cannot enable real targets and uses a separate database.

For each SSH exec, the timeout now includes connection setup and channel queueing, not just command execution. Discovery uses a 10-second budget per command, with separate output limits. Loopback integration tests exercise the real SSH client against canned Linux responses; they do not replace validation against a standalone Linux/systemd host.

### Hidden validation page

Open `/?test=sshvalidation` in VMCC to run the platform/systemd stability check from the browser. This page is not linked from navigation and does not run anything on page load. Select an eligible target and choose **Run validation**. It runs platform and systemd discovery, shows each stage and its observations, and repeats a successful run to compare IDs for resources visible in both runs. A failed or partial first run stops the comparison. If you leave the page or the browser stops waiting, submitted jobs can still finish on the server.

For a broader live provider suite, open `/?test=discoverylive`. This hidden page is also not linked from navigation and never starts on page load. Select one eligible target, choose which allowlisted provider stages to exercise, optionally repeat successful runs, then explicitly confirm authorization. It checks submitted stage coverage, provider scope, result bounds, generic diagnostic event format, saved REST reads, and resource-ID stability across repeat snapshots. Partial/failed outcomes remain visible and are not reported as full success. Jobs and inventory are persisted just like normal Discovery Center runs; this is live read-only collection, not an isolated fixture, and its snapshots remain in history until normal retention applies. HTTP identification, if selected, still uses only saved operator-approved URLs.

The hidden URL is not an access-control boundary. It inherits VMCC's existing API origin/security model. Only targets and providers already exposed by the backend allowlists are offered, but keep VMCC behind its normal trusted firewall/authenticating proxy. The page cannot perform an actual process restart, a screen-reader audit, or a coordinated production backup/restore; those checks still require the operator/deployment steps in [Discovery operations](./discovery-operations.md).

The query parameter is not an access-control mechanism. The server still requires the existing demo flags or an SSH target allowlist, and the API should remain on a trusted deployment. Demo results do not validate a real SSH connection.

Use **Saved discovery runs** on the validation page to browse persisted jobs after refreshing or restarting VMCC. Open a run to see its stage statuses and observations without contacting the SSH host. The repeat-run comparison still applies to the two runs started together on the current page.

Standalone validation on December 19, 2026 confirmed two successful runs on one Linux x86_64 systemd host: 145 shared resource IDs were stable, with no additions or removals. The saved inventory was readable after both a browser refresh and a VMCC restart.

### Discovery Center

Open **Discovery Center** to start a single run on an eligible host or review previous jobs. The selected active job is polled for stage progress. Pause and cancel are applied at stage boundaries, so the current stage may still finish. Expand inventory by target and resource type, filter observations, and select a resource to inspect its detected fields and provider. The groups are for display; they do not imply dependency relationships. Resource rows are only rendered when their type group is expanded; each expanded group initially renders at most 100 rows and offers an accessible **Show next** button to reveal more, while a search opens matching groups. This reduces initial DOM size without adding a virtualization dependency, but browser-side rendering performance still needs measurement. Select a resource in a finished job to edit its display name or review notes. These overrides are saved once per resource and appear alongside every historical observation of that resource; they never change the detected snapshot. A blank field clears that override. Reviewers can ignore or unignore a resource; this only changes review filtering and does not stop collection or delete inventory. Individual and bounded bulk imports are available after explicit confirmation.

A resource can also have an explicitly configured **Service URL**. Discovery accepts absolute HTTP(S) URLs without embedded credentials, never guesses a URL, and only shows **Open configured URL** when it has a valid saved value. Opening it is a browser action; saving or reviewing a resource does not send a server-side request. This URL validator is not an SSRF authorization policy.

### Optional backend endpoint tests

Set `VMCC_DISCOVERY_TEST_URLS` in the backend environment to one exact approved URL or a comma-separated list, then restart VMCC. For example, `VMCC_DISCOVERY_TEST_URLS=http://192.168.1.50:8080/status`. Real SSH discovery must also be enabled, and the resource must belong to a currently eligible target. Demo mode never runs backend endpoint tests. Configure the exact same URL on the resource, then click **Test configured URL**.

Tests accept only explicitly allowlisted HTTP(S) URLs on private IPv4 literals (RFC 1918), with no query string, fragment, or credentials. An invalid allowlist disables tests without blocking startup. Each test sends one HEAD request, does not resolve DNS or follow redirects, checks TLS certificates, and has a four-second deadline. A response (including 4xx/5xx) reports the HTTP status; it is not a health guarantee. Only approve endpoints where HEAD is non-destructive. The allowlist is a destination restriction, not user authentication.

### Individual import

From a finished job in **Discovery Center**, select a systemd service and choose **Import service**, then **Confirm import**. VMCC uses the same VM ID and unit name identity as the existing catalog. Existing records are linked, not overwritten. A new entry takes its observed state and copies the inventory display name and notes, but not the URL override. It does not run commands on the target. Provenance is stored with the new registry entry and survives legacy systemd refreshes. Inventory import status is resolved against the catalog by identity, rather than writing a second link that could become inconsistent across the SQLite and JSON stores. For bulk import, select up to 50 systemd observations from one finished job and choose **Review selected services**. The read-only preview reports new, already managed, and ineligible entries. After confirmation, each service is processed independently and the result shows which entries succeeded, were skipped, or need another attempt. **Review failed services for retry** runs a fresh preflight for only the failed IDs.

### Optional Docker inventory

To expose **Include Docker containers** in Discovery Center for an SSH host, set `VMCC_DISCOVERY_DOCKER_TARGETS` to its registered VM ID (or comma-separated IDs) and restart VMCC. The host must also be in `VMCC_DISCOVERY_SSH_TARGETS`. Docker collection is opt-in per run, does not use sudo, and uses only the target's standard local Unix socket. Do not grant Docker socket access just to enable discovery; socket access is privileged. A missing binary, permission error, or timeout fails only the Docker stage.

This initial slice records container ID, name, image, state, and Docker's port summary. A rename keeps the same resource identity. The provider does not collect commands, environment variables, mount contents, or arbitrary labels; it performs no network scan. Rootless/custom Docker sockets, richer Docker metadata, and other providers are not implemented. Docker observations are review-only and cannot be imported as systemd services.

### Optional local network inventory

Set `VMCC_DISCOVERY_NETWORK_TARGETS` to registered VM IDs already listed in `VMCC_DISCOVERY_SSH_TARGETS`, then restart VMCC. Select **Include local interfaces and listeners** when starting a discovery job for an eligible target. This stage uses `ip -j address show` and `ss -H -lntu` without sudo. It records interface names, operational state, IP prefixes, and local TCP/UDP bind addresses and ports. It does not record MAC addresses, socket owners, remote peers, or process arguments. No discovered port is contacted or probed, and no scan is sent to other hosts. Listener IDs match on protocol, local address and port within the target; they are not application identities. A missing tool or malformed output fails the network stage without discarding other providers' observations. Network observations are review-only and cannot be imported as managed systemd services.

### Optional process inventory

Set `VMCC_DISCOVERY_PROCESS_TARGETS` to registered VM IDs already in `VMCC_DISCOVERY_SSH_TARGETS`, then restart VMCC. On an eligible target, select **Include process names and counts**. The provider runs a bounded `ps -e -o comm=` listing without sudo and groups recognized task names by their observed instance count. It never requests arguments, environments, full executable paths, user IDs, or PIDs. A task name is a label reported by the OS, not a verified executable identity; counts are snapshots and can include short-lived processes. Process groups are review-only. They are not automatically linked to listeners, containers, or managed services.

### Optional HTTP identification

Set `VMCC_DISCOVERY_HTTP_TARGETS` to registered IDs already in `VMCC_DISCOVERY_SSH_TARGETS`, and configure `VMCC_DISCOVERY_TEST_URLS` as described above. Restart VMCC. Save an approved URL on a discovered resource, then select **Identify saved, approved HTTP endpoints** for that target in a new job. The stage considers only distinct URLs saved on that target's existing non-HTTP inventory and also present in the operator allowlist. It never probes Docker port summaries or local listeners. It sends one bounded HEAD request per URL, shares the existing probe concurrency limit, and rejects a target with more than eight saved approved URLs before probing any of them.

The result records the HTTP status when available and a low-confidence server-family hint for recognized `Server` headers. Raw headers, product versions, response bodies, redirect destinations, and inferred application names are not stored. A server header may describe a proxy rather than the application; this stage does not automatically merge its observations with services, containers, or processes.

HTTP observations now retain the inventory resource IDs that supplied the exact approved URL at collection time. Open the HTTP observation to see those sources. More than one resource can point at a URL; they remain separate and are not identified as the application that answered the probe. Later edits to a resource's URL do not rewrite the source list for an earlier job. No association is inferred from a shared port, task name, container name, or server header.

Discovery also records `hosts` relationships from the platform observation to other non-HTTP resources collected for the same registered target in the same job. The relationship uses registered-target scope evidence, not process or socket ownership. It is persisted per job, reconciles even if the platform provider runs after another provider, and is shown in resource details. HTTP observations remain outside this relationship because an explicitly configured URL may refer to a service hosted elsewhere. This does not yet reconcile container/process/listener/application identities.

### Optional Proxmox inventory provider

To add a saved Proxmox connection to Discovery Center, set `VMCC_DISCOVERY_PROXMOX_CONNECTIONS` to its connection UUID (or a comma-separated list of UUIDs) and restart VMCC. The connection must already exist on the Proxmox page. Discovery fails closed for malformed IDs, IDs without a saved connection, and all Proxmox targets in demo mode. The Proxmox connection ID is shown on its card.

The provider makes bounded read-only inventory requests for nodes, QEMU VMs, and LXC containers. It persists a Proxmox connection → node → guest hierarchy using the API's node membership. It does not call start, shutdown, or reboot actions and does not try SSH or guest-agent access. Guests remain visible even if their guest OS is inaccessible; configure a separate SSH VM target and allowlist if you later want guest OS discovery. No guest credentials are inferred.

The inventory limit is 64 nodes and 1,935 guests per connection (2,000 resources including the connection record); each API response is capped at 1 MiB, with at most four nodes fetched concurrently. If a node's QEMU or LXC listing cannot be read, the node and other successful guest listings are retained and the job shows a generic partial-inventory warning without exposing raw API errors. Invalid or oversized top-level inventory fails the Proxmox stage without affecting other job stages. For least privilege, use a dedicated Proxmox connection/token with only the read permissions needed to list nodes and guests; existing Proxmox management controls remain separate.

To enable an explicit SSH path into selected guests, set `VMCC_DISCOVERY_PROXMOX_GUEST_SSH_TARGETS` to mappings in the form `connection-uuid:qemu:101=registered-vm-id` or `connection-uuid:lxc:102=registered-vm-id`, comma-separated. Both the Proxmox connection must be in `VMCC_DISCOVERY_PROXMOX_CONNECTIONS` and the VM ID must be in `VMCC_DISCOVERY_SSH_TARGETS`; the VM must already be registered with its own SSH settings. Invalid mappings disable the mapping list. No guest IP, username, or credentials are inferred from Proxmox.

After a Proxmox inventory job finishes, a mapped guest's detail panel offers **Start guest OS discovery over SSH**. This creates a separate platform/systemd job using only that registered VM's SSH configuration and links its platform observation back to the selected Proxmox guest. Related guest jobs and their status remain visible from the guest detail. This is explicit one-hop targeting, not automatic recursive discovery; unmapped or inaccessible guests remain in Proxmox inventory without SSH attempts.

### Optional Podman inventory provider

Set `VMCC_DISCOVERY_PODMAN_TARGETS` to registered VM IDs already listed in `VMCC_DISCOVERY_SSH_TARGETS`, then restart VMCC. Select **Include Podman containers** for an eligible SSH host. Demo mode cannot authorize real Podman targets.

The provider makes fixed, unprivileged local `podman info` and `podman ps --all` calls. It removes `CONTAINER_HOST` and `CONTAINER_CONNECTION` from those subprocess environments, does not use sudo, and formats output to collect only container ID, name, image, state, and published-port summary. It records Podman's reported rootless/rootful scope, but only inventories containers visible to the SSH user's current Podman context; it does not attempt to cross into another user's or system-wide store. Commands, labels, environment variables, mount information, and container contents are not collected. Output is capped at 512 KiB and 2,000 container rows. A missing CLI, permission issue, unsupported output, or timeout fails only the Podman stage.

### Optional Kubernetes inventory provider

Configure `VMCC_DISCOVERY_KUBERNETES_CONTEXTS` as comma-separated `registered-vm-id=context-name` mappings, then restart VMCC. Each VM must already be registered and included in `VMCC_DISCOVERY_SSH_TARGETS`; demo mode cannot authorize real Kubernetes targets. At most 100 targets can be configured, with one context per target. Select **Include Kubernetes resources** when starting a job. Context names are validated as a single safe argument; invalid configuration fails closed without logging the value.

On the remote SSH host, the provider runs fixed, unprivileged `kubectl` get/list requests using the mapped `--context`. It unsets `KUBECONFIG` and `KUBERNETES_MASTER`, so the context resolves from the SSH user's default `~/.kube/config`. Only use a kubeconfig and authentication plugins that the operator trusts: Kubernetes exec credential plugins may execute on the remote host as the SSH account. Grant least-privilege read permissions for namespaces, deployments, statefulsets, daemonsets, services, and pods.

Inventory contains namespace name/status and selected resource type, namespace, name, and pod phase only. It does not persist pod specs, container commands, environment variables, secrets, labels, image pull credentials, volumes, or raw kubectl errors. Each command is bounded to 10 seconds; responses are capped at 128 KiB for namespaces and 512 KiB for resources, with a combined maximum of 2,000 observations. If one list fails but the other succeeds, available rows are retained with a generic, provider-specific warning; if both fail, the stage fails without replacing the previous baseline. Live Kubernetes-cluster validation remains pending.

### Historical inventory comparisons

Open a saved run to see each provider compared with its previous complete, successful run on the same target. Resources are marked first-seen, added, changed (with changed detected-field names), or unchanged. Resources missing from the current complete snapshot are shown as **not seen**; this is historical information only and never deletes inventory or imported services. Failed stages cannot be compared, and partial results are explicitly marked unavailable for comparison. Partial and failed stages are never used as baselines, so missing rows in an incomplete run are not treated as disappearance. Comparison data is derived from retained observations and job events; no new database migration is required.

A finished run also lets reviewers **ignore** or **unignore** a resource. The state follows that stable resource identity across its historical observations, and ignored resources can be hidden from the current review list. Ignore does not suppress future collection or historical comparisons, alter overrides, change import eligibility, or delete inventory or managed services. The state is stored separately from detected observations and survives discovery database backup/restore.

See the [Discovery operations and release checks](./discovery-operations.md) for default history retention, database backup/restore commands, upgrade verification, deployment sizing guidance, and the manual mobile/accessibility release checklist.
