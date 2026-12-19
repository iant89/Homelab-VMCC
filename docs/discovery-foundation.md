# Discovery foundation: initial decisions

Phase 1 has storage, an internal runner, and an opt-in synthetic REST API. Existing provider and managed-catalog behavior is unchanged, and the demo API cannot run against real SSH targets.

## Storage

- Use built-in `node:sqlite` with Node.js 22.13 or later for discovery. Keep existing JSON stores unchanged.
- Use `$VMCC_DATA_DIR/discovery/discovery.sqlite` (default `data/discovery/discovery.sqlite`) on a local filesystem owned by the VMCC process. New directories and files use modes `0700` and `0600` respectively; operators must restrict access to any pre-existing data directory themselves.
- Apply append-only migrations transactionally via SQLite `user_version`. An application ID distinguishes the discovery database from unrelated SQLite files. Reject unknown or newer schemas rather than resetting data.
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

Open `/?test=sshvalidation` in VMCC to run the same check from the browser. This page is not linked from navigation and does not run anything on page load. Select an eligible target and choose **Run validation**. It runs platform and systemd discovery, shows each stage and its observations, and repeats a successful run to compare IDs for resources visible in both runs. A failed or partial first run stops the comparison. If you leave the page or the browser stops waiting, submitted jobs can still finish on the server.

The query parameter is not an access-control mechanism. The server still requires the existing demo flags or an SSH target allowlist, and the API should remain on a trusted deployment. Demo results do not validate a real SSH connection.
