# Discovery operations and release checks

## Retention and data ownership

VMCC prunes terminal discovery history at startup, before accepting a new job, and after each stage completes. By default it keeps at most the 100 newest non-provenance terminal jobs and removes terminal jobs older than 180 days, whichever condition removes them first. Queued, running, and paused jobs are never eligible. Jobs referenced by imported services' `discoveryOrigin` are always retained, even when that means the database exceeds the history count or age window. Their source resource identities are protected as well. This preserves the job/resource IDs that managed catalog records use as provenance.

When a job is pruned, SQLite cascades its stage events and observations. Resource identities are removed only when they have no observations, relationships, endpoint-source references, user overrides, endpoint settings, review state, or imported provenance. Overrides, endpoint settings, ignore state, active jobs, and imported service records are not retention targets. History pruning is not a deletion or cleanup operation on the managed service catalog.

The 100-job and 180-day limits are operational defaults, not an SLA. A deployment with unusually large inventories or long audit requirements should take regular backups and adjust the retention constants deliberately before rollout. The work queue also has a separate hard maximum of 100 active jobs; individual jobs accept at most 16 provider stages and a provider stage is validated to a maximum of 2,000 observations.

## Backup, restore, and upgrade verification

The discovery SQLite database is at `$VMCC_DATA_DIR/discovery/discovery.sqlite` (default `data/discovery/discovery.sqlite`). These commands require Node.js 22.13+ and run from the repository root. Use a new destination path; backup and restore deliberately refuse to overwrite files.

```sh
# Stop VMCC first when taking a coordinated backup with its JSON stores.
npm run discovery:backup -w server -- backup /srv/vmcc-data /srv/backups/discovery-2026-12-20.sqlite

# Restore only into a fresh data directory, then point VMCC at it for verification.
npm run discovery:backup -w server -- restore /srv/backups/discovery-2026-12-20.sqlite /srv/vmcc-restore-check
VMCC_DATA_DIR=/srv/vmcc-restore-check npm run start -w server
```

The SQLite backup API takes a consistent snapshot of committed database changes. Stop VMCC to ensure discovery and the separate JSON configuration/catalog stores are a coordinated point-in-time backup; this command only backs up discovery SQLite. Store backup files with permissions appropriate for VMCC state (created files are mode `0600`). Restore validates the application ID, supported schema version, SQLite integrity, and foreign keys, and writes into a fresh directory. On next startup the application applies any pending migrations transactionally. Do not restore over a live data directory.

For release verification after code or schema changes:

```sh
npm run typecheck
npm test -w server
npm run build
npm run benchmark:discovery -w server
git diff --check
```

Storage tests cover backup/restore, permissions, data survival, integrity rejection, and schema upgrades from older versions. The benchmark is a reproducible fixture, not a production performance guarantee. Before upgrading a real installation, create and retain a verified backup; after upgrading, check `/healthz`, submit a small opt-in discovery job, and confirm its prior history and imported service provenance remain available.

## Resource limits and accessibility review

Discovery is bounded by per-provider command/API timeouts and output caps, provider-specific row limits, 2,000 observations per stage, 16 stages per job, 100 active jobs, and retained terminal history. The app does not ship a universal container/orchestrator manifest; apply deployment limits in the deployment you actually use. For a small single-operator deployment, begin with a 1 vCPU / 512 MiB memory container limit and at least 1 GiB of persistent free disk for state, then load-test and size from measured database growth and concurrent SSH/API latency. Keep the SQLite database on a local persistent filesystem, not a network filesystem. Configure disk alerts and include the entire data directory plus separate JSON stores in backup plans.

Release review checklist:

- Exercise Discovery Center at narrow mobile widths; verify job actions, provider summaries, expanded inventory, search, details, and show-more remain usable without horizontal page scrolling.
- Navigate the workflow with keyboard only. Confirm visible focus, useful accessible names, heading order, button state, and that expanded groups/show-more controls expose their state.
- Use a screen reader to check job state and warning descriptions; color must not be the sole status indicator.
- Test a large saved job with groups collapsed and expanded; verify collapsed groups do not render resource rows and pagination/show-more does not silently omit results.
- Verify queue-full, partial provider, and unreachable-target outcomes remain generic and useful; never expose credentials, raw command output, stderr, kubeconfig content, or unredacted target secrets in job events or logs.
- On the deployment platform, confirm CPU/memory/disk limits, process restart behavior, persistent volume permissions, startup recovery, and backup/restore are exercised with production-like data.

Browser-based assistive-technology and live provider checks are environment-dependent release gates; the repository's automated tests do not claim to substitute for them.
