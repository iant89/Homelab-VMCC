# VMCC Optional Auto Discovery, Infrastructure Inventory, and Service Import

**Project:** Homelab-VMCC
**Status:** Proposed design specification
**Audience:** VMCC maintainers and implementers
**Scope:** Optional, read-only infrastructure discovery, durable review inventory, and explicit import into the existing managed service catalog.

## 1. Purpose and product principles

VMCC should help users understand what exists across their homelab without requiring automatic discovery or taking control away from them. Discovery results are evidence to review—not managed services until the user explicitly imports them.

Principles:

1. Manual server and service management remains available and independent of discovery.
2. Discovery is optional at server registration and can be started later.
3. Jobs run in the backend; browser navigation, refresh, or disconnect does not stop them.
4. Discovery results are persisted separately from managed service records.
5. Discovery is read-only. It does not install software, alter guest configuration, or change service state.
6. Providers are independent. One provider's failure does not discard another provider's successful results.
7. Repeated discovery is safe and reconciles evidence instead of creating duplicates.
8. User overrides are distinct from detected values and are never silently overwritten.
9. Import is explicit, supports individual and bulk workflows, and is idempotent.
10. Proxmox, Docker, Podman, Kubernetes, and other platforms are optional; a standalone Linux host must still be useful.
11. Only authorized, explicitly configured targets may be explored. No unrestricted network scans or arbitrary recursive crawling.
12. Disappearing resources are marked for review; they are not automatically deleted from the inventory or managed catalog.

## 2. Repository context and compatibility

The current application is React + TypeScript with an Express/Node.js backend. It already has an SSH transport, VM/server configuration, systemd service discovery, a managed service registry, service URL testing, API routes, and SSE-based updates. Persistent application state currently uses JSON files.

The discovery subsystem must reuse the existing SSH transport, service parsing/categorization, network helpers, and managed service schema where practical. It must not create a second active service registry or require a second SSH implementation.

There is an important behavioral boundary: current systemd discovery writes into the managed registry. The new discovery pipeline must write to the Discovery Inventory instead. During migration, preserve existing behavior behind a clear compatibility boundary; do not dual-import or create duplicate service records. Define an explicit migration/bridge before switching the existing systemd path to the new provider.

### Persistence proposal

Use SQLite for discovery jobs, stages, resources, observations, relationships, import links, and history. JSON files are adequate for the current small configuration stores but are not a sound concurrency/transaction foundation for durable jobs and a relational inventory. Keep existing JSON-backed configuration in place initially; do not require a whole-application persistence rewrite as a prerequisite. Provide backups and schema migrations for SQLite. Define an idempotent import bridge across SQLite and the current managed-service persistence; a later phase may migrate the managed registry if that materially simplifies atomic import.

Start with a single backend process and a bounded in-process worker that persists its authoritative state in SQLite. Do not introduce Redis or distributed queues until multiple backend replicas are an actual requirement.

## 3. System boundaries

### Server Manager

Owns server registration, connection/authentication configuration, SSH connectivity tests, editing/removal, and optional creation of discovery jobs. Registering a server must succeed even when discovery is disabled or no provider applies.

### Discovery Engine

Owns job execution and recovery, capability detection, provider scheduling, result collection, partial failure handling, and reconciliation. It writes only to the Discovery Inventory; it must not create managed service records.

### Discovery Inventory

Owns discovered resources, observations, relationships, detected configuration, user overrides, import state, and history. It is persistent and independently reviewable.

### Import Service

Is the only boundary that transfers an eligible inventory resource to the existing managed service registry. It validates configuration, prevents duplicates, persists provenance, and reports per-resource outcomes.

### Managed Service Registry

Remains the single source of truth for services actively managed by VMCC, including existing operations such as service details, logs, URL testing, and lifecycle actions where supported.

## 4. Server registration and discovery configuration

Server creation supports three explicit modes:

- **Manual:** register only; create no discovery job.
- **Selective:** register and enqueue only selected provider IDs that apply.
- **Full:** register and enqueue all supported providers that apply to that server and are permitted by settings.

Discovery can also be started later from server details or the Discovery Center. Each job stores a snapshot of the provider selection and effective limits used at creation. Server-level defaults may include enabled state, default mode/providers, maximum depth, target cap, provider concurrency, provider timeout, and whether network endpoint identification is enabled. These defaults never alter manual management.

Full discovery is limited to the registered host and explicitly authorized infrastructure it exposes. It is not a network-range scan.

## 5. Job engine

### 5.1 Lifecycle and states

A job is persisted before execution and transitions through `queued`, `running`, `pausing`, `paused`, `cancelling`, and one of `completed`, `completed_with_warnings`, `failed`, `cancelled`, or `interrupted`.

Each provider execution is a persisted stage with start/end timestamps, state, warnings/errors, and a safe checkpoint. Job progress must be based on known stages/work; report an indeterminate state rather than inventing precise percentages when the workload is unknown.

### 5.2 Background execution and recovery

HTTP requests only create/read/control jobs. They do not own job lifetime. On startup, inspect unfinished jobs, mark unsafe in-flight stages interrupted, and re-queue or resume only at safe stage boundaries. Providers are read-only and idempotent so retries can safely reconcile results. Preserve all completed stage output when later stages fail.

Pause stops scheduling new provider work and waits for active bounded operations to complete or cancel. Resume continues from the last safe checkpoint. Cancellation stops scheduling, signals active providers, retains partial results, and does not import anything. Apply bounded per-command, per-provider, and overall job timeouts, plus maximum depth, targets, SSH connections, and provider concurrency.

Initial defaults proposed: depth 3, 250 targets/job, 4 concurrent targets, 3 concurrent providers, 30-second command timeout, 5-minute provider timeout. These are configurable and must be reviewed against actual workload and resource limits.

### 5.3 Progress and events

Persist job/stage state and expose it through REST. Reuse the existing SSE mechanism where suitable; polling is the fallback. Events are a notification that state changed, not the source of truth. At minimum report job created/updated, stage started/completed/failed, resource discovered/updated, and job completed/failed/cancelled. Frontend reconnect always reloads authoritative state.

## 6. Provider architecture

Providers are independently registered, testable modules with fixed IDs, names, categories, and descriptions. A provider determines applicability from a `DiscoveryContext`, then returns resources, observations, warnings, and completion status. It receives the existing SSH/transport abstractions and an `AbortSignal`; it must respect timeouts and cancellation.

Provider manager responsibilities:

1. Resolve the selected providers and check applicability.
2. Enforce job limits and concurrency.
3. Persist stage state and incremental results.
4. Continue after isolated provider errors.
5. Reconcile results and update progress.
6. Keep diagnostics actionable without recording secrets or sensitive command output.

Initial provider order:

1. **Platform:** OS/distribution/version, kernel, architecture, hostname, virtualization hints, systemd/runtime availability.
2. **systemd:** integrate the existing unit discovery/parser as an inventory provider, preserving current metadata/categorization behavior.
3. **Docker:** containers, image, state, ports, networks, mounts, Compose metadata, restart/health state. Never store environment secrets by default.
4. **Network:** host interfaces and local listeners only; no arbitrary range scanning.
5. **Process:** supporting evidence for applications, with command-line and environment redaction.
6. **HTTP identification:** test known authorized endpoints, classify with confidence, and preserve an unidentified endpoint when evidence is insufficient.
7. **Proxmox:** optional read-only inventory of nodes, QEMU VMs, and LXC containers. Guest OS/service discovery is a separate explicitly authorized target action (e.g. a separately configured SSH connection); a guest remains visible if inaccessible.
8. **Podman and Kubernetes:** optional later providers with rootless/context limitations represented as partial results.

Proxmox lifecycle controls, if available in the product, are management actions outside this read-only discovery pipeline.

## 7. Inventory model and reconciliation

### 7.1 Resource types

The model is extensible and initially includes: `server`, `virtual-machine`, `lxc-container`, `docker-container`, `podman-container`, `kubernetes-cluster`, `kubernetes-node`, `kubernetes-workload`, `application`, `system-service`, `process`, `network-endpoint`, `database`, `storage`, and `unknown`.

A resource records stable ID, server ID, optional parent ID, type, name/description, status, import status, detected configuration, user overrides, effective configuration, confidence, first/last discovery timestamps, source provider IDs, and an identity key. Validate persisted/API data with schemas; do not treat arbitrary provider JSON as trusted configuration.

Store provider evidence as separate observations linked to a logical resource. Relationships are explicit and typed (`contains`, `runs`, `exposes`, `depends-on`, `hosts`). Enforce acyclic containment relationships.

### 7.2 Identity and reconciliation

Identity resolution should prioritize stable infrastructure IDs (registered server ID, VM/container ID, container ID) and provider identifiers. Combine parent identity, application metadata, executable/image identity, and endpoint/port as evidence. Display name alone is never sufficient. If a match is uncertain, retain separate resources and flag the ambiguity rather than silently merging.

Repeated observations of the same resource update the logical resource and append/refresh observations. Provider failure does not mark that provider's previous resources missing. A successful run that does not see a prior resource marks it `not-seen`/`potentially-removed`, never deletes it automatically.

### 7.3 Overrides and change tracking

Keep `detectedConfiguration` and `userOverrides` separate. Compute effective configuration using a documented nested merge strategy. A new detected value must not overwrite an override. Show when detected values diverge from the user's effective values. Save user changes to the inventory without importing them.

## 8. Discovery Center UX

Permanent navigation entry. Main view shows multiple jobs across servers, mode, status/progress, resource/unreviewed/warning counts, timestamps, and state-appropriate actions. Job details provide summary, stage/provider status, tree, resource detail panel, selection, and import controls.

The tree is the primary infrastructure view. Nodes distinguish operational status from import status and show type, name, description, and parent/child structure. Support expand/collapse, search/filter, selection of individual nodes and eligible descendants, select/deselect all, selection counts, and accessible context actions. Avoid accidental selection changes when opening details. Preserve selection across filters unless explicitly cleared.

Responsive behavior: desktop split tree/details; collapsible panels on tablet; separate navigable tree/details on mobile with touch-sized actions and no horizontal overflow. Add virtualization only when measured inventory sizes justify it.

Resource details show type, parent/server, status, import state, confidence, provider evidence, last discovery, detected/effective values, and applicable actions. Editing and testing must not implicitly import. Open URL only for a validated effective endpoint; never guess a port.

## 9. Connectivity testing and URL security

Reuse existing networking helpers where possible. Tests are non-destructive and may include DNS, TCP, HTTP(S), response status/time, and TLS facts. Restrict tests to endpoints derived from authorized discovery or explicitly approved by the user. Validate addresses and redirects to prevent SSRF, including loopback/link-local/private-address policy as appropriate to the deployment. A failed test does not block import.

Never allow resource metadata, provider output, or an untrusted URL to trigger arbitrary server-side access. Log only safe, bounded error summaries.

## 10. Import semantics

### 10.1 Individual import

Validate the resource and effective config; resolve identity and existing import links; create the managed record; persist a discovery-to-managed provenance link and import snapshot; mark inventory status imported; return the managed record. Repeated requests return the existing link or a clear already-imported result.

### 10.2 Bulk import

Validate each selected resource independently and present an accurate preflight summary. Confirmation imports valid resources independently, skips already imported records, reports invalid/failed items, and retains successful imports. A failure must not roll back unrelated successful records. Preserve parent references without requiring users to import every infrastructure parent.

The managed registry and Discovery Inventory currently use separate persistence conventions. The import design must explicitly address cross-store failure: use stable idempotency keys/provenance and a recoverable per-resource workflow, or migrate the relevant managed records to the same transactional store before claiming atomic transactions. Never report success until both sides can be reconciled after a crash.

Imported resources remain visible in the Discovery Center and link to their managed record. Existing managed service behavior remains unchanged. Discovery does not create a parallel operations system.

## 11. API surface

Follow the existing Express route/error conventions. Logical endpoints:

- `POST /api/discovery/jobs`, `GET /api/discovery/jobs`, `GET /api/discovery/jobs/:id`
- `POST /api/discovery/jobs/:id/{pause,resume,cancel,retry,rerun}`
- `GET /api/discovery/jobs/:id/{tree,history}`
- `GET /api/discovery/resources/:id`, `PATCH /api/discovery/resources/:id`
- `GET /api/discovery/resources/:id/observations`, `GET /api/discovery/resources/:id/changes`
- `POST /api/discovery/resources/:id/{test,ignore,unignore,import}`
- `POST /api/discovery/import` for bulk import; `GET /api/discovery/import/:id` if imports become asynchronous
- `GET /api/discovery/providers`, `GET /api/discovery/providers/:id`
- `GET/PATCH /api/discovery/servers/:id/settings`

Validate all inputs, enforce registered server/authorized resource ownership, bound request sizes, and keep credentials out of responses/events/logs.

## 12. Security and operations

- Discovery defaults to read-only; use fixed command templates and safe argument handling.
- Never collect container environment variables or full process command lines by default.
- Do not include credentials or sensitive command output in resource metadata, job logs, errors, SSE events, or client diagnostics.
- Apply server-side limits for depth, resource count, target count, concurrency, timeouts, output size, and job retention.
- Reflect limited permissions as provider warnings/partial success; do not automatically ask for broader access.
- Use HTTPS for credential-bearing external integrations where possible; support explicit trust configuration for local self-signed endpoints without disabling certificate validation globally.
- Database and backups must have restrictive filesystem permissions. Include migration/backup/restore testing.

## 13. Testing and acceptance

Unit tests cover provider applicability/parsers, schema validation, identity/reconciliation, relationships, override merge, job state transitions/recovery, selection behavior, import idempotency, and URL/SSRF policy. Provider fixtures must make ordinary tests independent of live homelab services. Integration tests include standalone Linux, Docker, Proxmox with accessible/inaccessible guests, limited SSH permissions, unreachable hosts, partial provider failures, and repeated jobs. Persistence tests cover restarts, partial imports, overrides, and duplicate prevention. Frontend tests cover job progress/reconnect, tree filtering/selection, edit/test/import flows, and mobile layouts.

The feature is ready only when: discovery is optional; jobs survive browser/backend lifecycle as designed; results persist separately; providers fail independently; inventory can be reviewed and edited; imports are explicit/idempotent; manual management works; existing managed operations continue; and disappearance never deletes managed records.

## 14. Explicit non-goals for the initial release

No mandatory discovery, automatic import, arbitrary network scanning, automatic software installation, automatic firewall/configuration changes, automatic deletion, requirement for Proxmox/Docker/Kubernetes, assumption that every guest is reachable, or replacement of the existing managed registry.