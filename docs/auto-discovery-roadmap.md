# VMCC Auto Discovery and Inventory Roadmap

**Companion design:** [auto-discovery-design.md](./auto-discovery-design.md)
**Status:** Proposed phased delivery plan
**Planning rule:** Deliver one end-to-end capability at a time. Do not build every provider before the review and import workflow is proven.

## Outcomes

The roadmap turns the specification into releasable increments while preserving current VMCC behavior. The first useful release should discover a standalone SSH-managed Linux server, persist the results separately, and let the user review them. Proxmox and container platforms are optional extensions, not prerequisites.

## Baseline and constraints

- Reuse the existing SSH transport, systemd parsing, managed registry, network utilities, Express routes, frontend patterns, and SSE infrastructure.
- Current persistent app data is JSON-file based. Introduce SQLite for discovery-specific durable jobs and inventory, with migrations and backup/restore tests. Keep unrelated configuration in its existing store until there is a separate reason to migrate it.
- Existing systemd discovery currently writes directly to the managed registry. Do not redirect it abruptly or dual-write. Build the separate inventory path first, then implement and test the compatibility/import bridge.
- The working branch includes Proxmox API connection, guest inventory, and lifecycle work in progress. Treat this as a reusable integration boundary, not as proof that the new read-only Discovery Provider, guest recursion, or import flow is implemented.

## Phase plan

### Phase 0 — Architecture decisions and safety contract

**Goal:** Remove ambiguous decisions before schema and API work.

**Work:**
- Finalize SQLite choice, migration versioning, backup/restore, and local data-directory behavior.
- Define resource identity keys, relationship invariants, job/stage state transitions, retry/recovery rules, and detected-vs-override merge semantics.
- Define provider resource/output limits, timeouts, concurrency, cancellation boundaries, logging redaction, and endpoint testing policy.
- Specify how existing systemd discovery and managed records coexist during rollout.
- Define how Proxmox API lifecycle actions are separated from read-only discovery.

**Exit criteria:** Reviewed design decisions and schema/API contracts; no provider implementation depends on unspecified resource identity or import semantics.

### Phase 1 — Durable storage and job engine

**Goal:** Create persistent backend foundations independent of a long-lived browser request.

**Work:**
- Add SQLite setup, schema migrations, restrictive file permissions, and backup/restore support.
- Add repositories for jobs, provider stages, and job events/history.
- Implement bounded single-process scheduling, persisted state transitions, progress retrieval, retry of safe stages, cancellation, pause-at-stage-boundary, and startup recovery.
- Add REST endpoints for creating/listing/reading/control of jobs. Persist before enqueueing.
- Use SSE notifications where useful; always reload authoritative state through REST after reconnect.

**Exit criteria:** A synthetic job continues after browser disconnect; survives backend restart; has tested state transitions; partial results/stages are not lost; duplicate job commands are safe.

### Phase 2 — Inventory model and first provider slice

**Goal:** Persist real discoveries without importing them.

**Work:**
- Add resources, observations, relationships, provider warnings, import state, and history tables/repositories.
- Add provider interface, registry, applicability checks, and common validated types.
- Implement platform identification and adapt existing systemd discovery/parsers as an inventory provider using the existing SSH transport.
- Add deterministic identity/reconciliation and per-provider partial success.
- Add an explicit run mode (manual/no job, selective, or full) and provider selection snapshot on each job.

**Exit criteria:** On a standalone Linux host, platform and systemd results appear in inventory; repeat runs reconcile rather than duplicate; no discovery result is automatically added to the managed catalog; failure of one provider preserves other results.

### Phase 3 — Discovery Center MVP

**Goal:** Let users see jobs and their persistent results.

**Work:**
- Add permanent Discovery Center navigation.
- Implement multi-server job list, status/progress/provider summaries, warnings, resource counts, timestamps, and state-appropriate controls.
- Implement job detail and a basic hierarchical resource tree with status/import indicators, search/filter, expansion, and selection.
- Add reconnect/polling behavior so navigation and refresh restore the current state.
- Add accessible responsive layouts, including a usable mobile tree/detail flow.

**Exit criteria:** Users can navigate away and return; jobs and all discovered resources remain visible; tree actions and selection behavior are consistent; no provider requires a live page to complete.

### Phase 4 — Review, configuration overrides, and endpoint tests

**Goal:** Make discovered results safe and useful to evaluate before import.

**Work:**
- Add resource details and evidence/provenance display.
- Add editable overrides separate from detected configuration and a defined nested merge strategy.
- Validate URLs, hostnames, ports, protocols, and resource-specific fields.
- Add safe test actions using existing network helpers where possible; constrain targets/redirects to authorized endpoints.
- Add Open URL only when a real, validated effective URL exists.
- Show changes between newly detected values and user overrides without overwriting the latter.

**Exit criteria:** Editing persists to inventory without importing; tests are non-destructive and SSRF-restricted; missing URLs are never guessed; failures do not prevent review.

### Phase 5 — Explicit individual and bulk import

**Goal:** Move selected, reviewed resources into the existing service catalog safely.

**Work:**
- Define eligible resource-to-managed-service mapping and required fields.
- Implement idempotent single-resource import with provenance, discovery link, imported status, and recoverable failure handling.
- Add selection toolbar, bulk preflight summary, confirmation, per-resource results, and retry of failed items.
- Add duplicate detection against both discovery import links and existing managed records.
- Define/implement the systemd compatibility transition so existing services do not appear twice or lose user metadata.
- Add service provenance for manual vs discovery-imported resources where the current model supports it.

**Exit criteria:** Single and bulk imports are explicit and repeat-safe; already managed resources are skipped/linked; partial success is reported; successful imports appear in the existing service UI; manual service management remains unchanged.

### Phase 6 — Standalone and container host coverage

**Goal:** Deliver broad discovery without requiring a hypervisor.

**Work, in order:**
1. Docker provider: containers, image, state, published ports, network/mount metadata, Compose labels, restart/health state; exclude environment secrets.
2. Network provider: local interfaces and listeners only; no remote network scan.
3. Process provider: limited process identity evidence with sensitive command-line and environment redaction.
4. HTTP identification provider: confidence-based application identification on discovered/authorized endpoints.
5. Reconciliation between container, process, endpoint, and application observations.

**Exit criteria:** Standalone Linux + Docker inventory is useful when Proxmox is absent; Docker/provider failures do not break systemd; evidence merges only when identity is sufficiently strong; uncertain matches remain reviewable.

### Phase 7 — Optional Proxmox and authorized recursive targets

**Goal:** Add virtualization inventory without making guest access assumptions.

**Work:**
- Adapt Proxmox API integration to a read-only discovery provider for nodes, QEMU VMs, and LXC containers.
- Preserve guests in inventory when guest OS access is unavailable.
- Support explicit guest discovery targets using separately configured SSH first; do not silently infer or enable guest credentials.
- Enforce depth/target/concurrency limits and parent relationships.
- Keep any Proxmox start/shutdown/reboot operations in the separate management integration, not the discovery job provider.

**Exit criteria:** Proxmox is optional; standalone hosts still work; guests appear under the correct node; accessible guests can be discovered only through an explicit authorized method; inaccessible guests yield partial results, not job-wide failure.

### Phase 8 — Additional providers and historical review

**Goal:** Extend coverage and make changes over time understandable.

**Work:**
- Add Podman including rootless/rootful access distinctions.
- Add Kubernetes only with an explicitly configured, authorized API/context.
- Add resource change comparisons, not-seen states, provider-aware disappearance handling, confidence/ambiguity review, and historical job views.
- Add ignore/unignore and richer provider diagnostics.

**Exit criteria:** Provider failures do not mark all their prior resources deleted; user overrides persist; ambiguous matches are not silently merged; no automatic deletion of imported services occurs.

### Phase 9 — Performance, operations, and release hardening

**Goal:** Make the subsystem reliable and usable at realistic scale.

**Work:**
- Measure tree and job-list performance; add virtualization/lazy expansion only where needed.
- Tune job/resource retention and cleanup; ensure history retention preserves provenance and does not discard active jobs.
- Complete backup/restore and upgrade tests, observability, mobile/accessibility review, and deployment resource limits.
- Run end-to-end tests against fixtures for standalone Linux, Docker, Proxmox, partial permissions, unreachable targets, and backend restarts.

**Exit criteria:** Release checklist passes; migration/restore is documented; jobs are bounded; user data is preserved; operational diagnostics are useful without leaking secrets.

## Release gates

| Gate | Included phases | Release statement |
|---|---|---|
| **A — Durable discovery core** | 0–2 | Jobs and inventory persist; standalone platform/systemd discovery works; discovery never imports automatically. |
| **B — Reviewable inventory** | 3–4 | Users can review, override, test, and revisit results. |
| **C — Controlled import** | 5 | Explicit imports reach the existing managed catalog without duplicates or loss of manual behavior. |
| **D — Broader infrastructure** | 6–8 | Optional providers expand coverage under the same inventory and safety contracts. |
| **E — Production hardening** | 9 | Recovery, performance, accessibility, backups, and diagnostics meet release criteria. |

Do not block Gate A on Proxmox, Docker, Kubernetes, bulk import, or tree virtualization. Do not advertise a capability as complete until its exit criteria and failure modes are tested.

## Cross-phase quality requirements

- **Compatibility:** Existing VM registration, SSH, terminal, systemd/service views, service metadata, and manual management keep working throughout.
- **Persistence:** Test backend restart, interrupted stage recovery, migration, backup, restore, and repeat discovery.
- **Security:** Test command argument safety, secret redaction, endpoint authorization, redirect handling, and job resource caps.
- **Idempotency:** Repeat provider runs, import retries, and repeated control requests must not duplicate records.
- **Partial failure:** Simulate missing commands, permission denied, timeouts, unreachable hosts, one failed provider among successful providers, and inaccessible guests.
- **Frontend:** Test reconnect, filters, parent/child selection, override editing, import results, and mobile layouts.
- **No destructive defaults:** Discovery remains read-only; disappearance never auto-deletes; import remains user-confirmed.

## Initial implementation recommendation

Start with Phase 0 decisions and then implement Phases 1–3 as the first coherent milestone. That produces the smallest useful product: a durable job runner, a separate inventory, platform/systemd discovery, and a Discovery Center that can be revisited. Only after that flow is stable should implementation move to review/import and additional providers.

Phase 1 progress: [storage, internal runner, and opt-in synthetic REST API](./discovery-foundation.md). Jobs and their progress persist independently of the browser.

Phase 2 started: schema v2 and the validated observation contract are in place. Platform and systemd collection and per-job inventory reads are now available in opt-in demo mode. An operator allowlist now enables opt-in SSH discovery. Standalone Linux SSH validation passed: two runs returned 145 stable resource IDs, and inventory survived a VMCC restart.

Phase 3 progress: the permanent Discovery Center can submit a single discovery job, browse saved jobs, poll a selected active job, and pause, resume, or cancel eligible jobs. Inventory is grouped by target and resource type, with search, selection, and read-only observation details. Browser accessibility and mobile acceptance testing, and richer progress and import indicators, remain pending.

Phase 4 started: completed discovery jobs expose editable resource display names and review notes, stored separately from detected observations. Endpoint settings and authorization for endpoint tests remain pending.

Phase 4 progress: resources support explicit HTTP(S) URL overrides and a browser-only Open URL action. Backend reachability tests are opt-in and use exact operator-approved private IPv4 URLs, strict TLS, and no redirects.

Phase 5 started: confirmed single-service import uses the existing catalog identity and persists new-entry provenance. Bulk selection now supports bounded, per-job batches with read-only preflight, explicit confirmation, per-item outcomes, and preflight before retrying failed entries.

Phase 6 started: optional Docker listing captures bounded container identity, image, state, and port metadata from operator-approved SSH targets. Richer Docker metadata and the network/process/HTTP providers remain pending.

Phase 6 progress: optional local interface and listener inventory is available for separately approved targets. Live host validation and the process/HTTP providers remain pending.

Phase 6 progress: opt-in process groups record bounded task-name counts without collecting arguments, environments, or PIDs. HTTP identification and cross-provider reconciliation remain pending.

Phase 6 progress: opt-in HTTP identification records bounded, low-confidence server-header hints for saved operator-approved endpoints only. Cross-provider relationship reconciliation and live validation remain pending.

Phase 6 progress: stored, same-target source associations connect HTTP observations to the resources that explicitly supplied their URL. Ambiguous sources remain separate; inferred container/process/listener matches remain pending.

Phase 6 progress: inventory now records explicit `hosts` relationships between a platform observation and non-HTTP resources observed on that same registered target in the same job. Links reconcile regardless of provider stage order and are exposed in resource details. This is target-scope evidence only: it does not infer which process serves a listener, which container owns a port, or which resource answered an HTTP probe. Fine-grained cross-provider identity reconciliation remains pending.

Phase 7 started: an operator-allowlisted, read-only Proxmox provider inventories bounded node, QEMU, and LXC guest snapshots into the Discovery Inventory, with explicit connection → node → guest containment. Per-node listing failures retain successful inventory with a generic warning.

Phase 7 progress: explicit Proxmox guest → existing SSH target mappings can launch a separate platform/systemd discovery job using only the registered VM's SSH settings. The guest and SSH observations are linked with explicit-operator evidence; no credentials or addresses are inferred and no recursive fan-out occurs. Multiple-connection operational validation and deeper target/depth/concurrency acceptance remain pending.

Phase 8 started: an opt-in Podman provider records bounded container identity, image, state, published-port summary, and Podman's rootless/rootful scope. Collection unsets remote-connection environment variables, does not use sudo, and does not capture commands, labels, environment variables, or mount data. Podman targets remain separately allowlisted. The full server test suite, server/web typechecks, production build, and whitespace checks pass; live Podman host validation remains pending.

Phase 8 progress: historical inventory comparisons report first-seen, added, changed-field, unchanged, and not-seen resources against the previous complete successful snapshot for that provider and target. Failed or partial provider runs are not used as baselines and never imply resources disappeared. Reviewers can now ignore and unignore resources across historical runs; this only affects review filtering and never changes collection or deletes inventory. An opt-in Kubernetes provider now uses a per-registered-SSH-target context allowlist, fixed read-only `kubectl` list queries, bounded metadata output, and generic namespace/workload partial-failure warnings. Live Podman and Kubernetes host validation, richer diagnostics for additional providers, and multiple-context Kubernetes support remain pending.

Phase 9 progress: added a descending `(created_at, id)` history index for paginated job-list ordering, with a query-plan regression check. A reproducible `npm run benchmark:discovery -w server` fixture measures job-list pages, inventory row loading, and historical comparisons. On Node 22.22.3 in the development sandbox, the latest run against 5,002 jobs and 2,000 inventory rows measured p95 0.04 ms for a 25-row job page at offset 4,000, 0.15 ms for inventory loading, and 0.02 ms for historical comparison; an earlier run was slower (0.23/11.37/22.99 ms respectively). These are local synthetic measurements, not release thresholds or production guarantees. The inventory UI renders rows only for expanded resource-type groups, initially caps each expanded group's DOM to 100 rows with an accessible show-more button, and expands matching groups for searches. Terminal job retention now removes history beyond 100 non-provenance jobs or 180 days while protecting active work, imported provenance, and user review data; verified backup/restore commands and an operations/release checklist are documented in [discovery-operations.md](./discovery-operations.md). Automated tests cover provider fixtures, partial failures, generic diagnostics, unreachable/error handling, backup/restore, interrupted-job recovery, and retention. Manual mobile/screen-reader review, live Podman/Kubernetes validation, production-like resource sizing, and coordinated deployment backup/restore remain environment-dependent release gates.
