import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MAX_DISCOVERY_IMPORT, type ImportResult } from '../../../shared/discovery-import';
import { DiscoveryBulkImport } from './DiscoveryBulkImport';
import { discoveryBrowserUrl } from '../../../shared/discovery-url';
import { discoveryRequest, type Detail, type ProviderComparison, type ResourceOverrides, type Row, type Run, type SavedJob } from '../discovery-api';

const warningCodes: Record<string, string> = {
  stage_failed: 'A provider stage failed.',
  stage_interrupted: 'A stage was interrupted and could not be retried.',
  stage_requeued: 'An interrupted stage was queued for retry.',
  provider_unavailable: 'A requested provider is no longer available.',
  provider_partial: 'A provider returned partial inventory; some resources were unavailable.',
  kubernetes_namespaces_unavailable: 'Kubernetes namespaces could not be listed; remaining namespace and workload results are partial.',
  kubernetes_resources_unavailable: 'Kubernetes workloads and services could not be listed; namespace results are partial.'
};

type ImportHandler = (rows: ImportResult[]) => void;
type EditHandler = (resourceId: number, overrides: ResourceOverrides) => void;
type ReviewHandler = (resourceId: number, ignored: boolean) => void;

export function RunResult({ run: { detail, rows, comparison }, title, onEdit, onReview, onImport, endpointTests, onGuestDiscovery }: { run: Run; title: string; onEdit?: EditHandler; onReview?: ReviewHandler; onImport?: ImportHandler; endpointTests?: boolean; onGuestDiscovery?: (jobId: string) => void }) {
  const warnings = (detail.events ?? []).filter(event => warningCodes[event.code]);
  const completed = detail.stages.filter(stage => ['succeeded', 'failed', 'skipped', 'cancelled'].includes(stage.state)).length;
  return <section>
    <h3>{title}: {detail.job.state}</h3>
    <p>Job ID: <code>{detail.job.id}</code></p>
    <p>Started or queued: {new Date(detail.job.created_at).toLocaleString()} · Last updated: {new Date(detail.job.updated_at).toLocaleString()}</p>
    <p>{completed} of {detail.stages.length} stages finished</p>
    <ul>{detail.stages.map(stage => <li key={stage.provider_id}>{stage.provider_id}: {stage.state} ({stage.attempts} attempts)</li>)}</ul>
    {warnings.length > 0 && <ul aria-label="Job warnings">{warnings.map(event => <li key={event.id}>{warningCodes[event.code]}</li>)}</ul>}
    {rows && <InventoryTree rows={rows} comparison={comparison ?? []} target={detail.job.target_id} jobId={detail.job.id} onEdit={onEdit} onReview={onReview} onImport={onImport} endpointTests={endpointTests} onGuestDiscovery={onGuestDiscovery} />}
  </section>;
}

function InventoryTree({ rows, comparison, target, jobId, onEdit, onReview, onImport, endpointTests, onGuestDiscovery }: { rows: Row[]; comparison: ProviderComparison[]; target: string; jobId: string; onEdit?: EditHandler; onReview?: ReviewHandler; onImport?: ImportHandler; endpointTests?: boolean; onGuestDiscovery?: (jobId: string) => void }) {
  const [query, setQuery] = useState('');
  const [hideIgnored, setHideIgnored] = useState(false);
  const [kind, setKind] = useState('');
  const [selected, setSelected] = useState<number>();
  const [bulkIds, setBulkIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  function selectForImport(id: number, checked: boolean) {
    setBulkIds(ids => checked ? ids.length < MAX_DISCOVERY_IMPORT ? [...ids, id] : ids : ids.filter(value => value !== id));
  }
  const needle = query.trim().toLowerCase();
  const kinds = [...new Set(rows.map(row => row.kind))];
  const visible = rows.filter(row => (!kind || row.kind === kind) && (!hideIgnored || !row.ignored) &&
    `${row.native_key} ${row.overrides?.displayName ?? ''} ${row.kind} ${row.provider_id} ${Object.values(row.detected).join(' ')}`.toLowerCase().includes(needle));
  const current = rows.find(row => row.resource_id === selected);
  const comparisonByResource = new Map(comparison.flatMap(provider => provider.changes.map(change => [change.resourceId, change] as const)));
  const endpoint = discoveryBrowserUrl(current?.overrides?.endpointUrl ?? '');
  const labels: Record<string, string> = { platform: 'Platform', 'systemd-service': 'Systemd services', 'docker-container': 'Docker containers', 'podman-container': 'Podman containers',
    'network-interface': 'Network interfaces', 'network-listener': 'Local listeners', 'process-group': 'Process groups', 'http-endpoint': 'HTTP endpoint observations',
    'kubernetes-namespace': 'Kubernetes namespaces', 'kubernetes-resource': 'Kubernetes resources',
    'proxmox-cluster': 'Proxmox connections', 'proxmox-node': 'Proxmox nodes', 'proxmox-guest': 'Proxmox guests' };
  return <details><summary>{rows.length} inventory observations</summary>
    <div className="ssh-validation-controls">
      <label>Search inventory <input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label>Resource type <select value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">All types</option>
        {kinds.map(type => <option key={type} value={type}>{labels[type] ?? type}</option>)}
      </select></label>
      <label><input type="checkbox" checked={hideIgnored} onChange={event => setHideIgnored(event.target.checked)} /> Hide ignored resources</label>
    </div>
    <p>{visible.length} of {rows.length} observations</p>
    {comparison.length > 0 && <section aria-label="Historical comparison" className="discovery-comparison">
      <h4>Comparison with previous complete runs</h4>
      <p>Only complete successful provider snapshots are compared. A resource not seen in a run is historical information, not a deletion.</p>
      {comparison.map(provider => {
        if (!provider.comparable) return <p key={provider.providerId}><strong>{provider.providerId}:</strong> comparison unavailable — {provider.reason === 'partial-results' ? 'this provider returned partial results.' : 'this provider stage did not complete successfully.'}</p>;
        const count = (status: string) => provider.changes.filter(change => change.status === status).length;
        return <div key={provider.providerId}>
          <p><strong>{provider.providerId}:</strong> {provider.previousJobId ? `compared with run ${provider.previousJobId.slice(0, 8)}` : 'first complete run'} · {count('added')} added · {count('changed')} changed · {count('unchanged')} unchanged · {count('first-seen')} first seen{provider.notSeen.length ? ` · ${provider.notSeen.length} not seen` : ''}</p>
          {provider.notSeen.length > 0 && <details>
            <summary>Resources not seen in this complete run ({provider.notSeen.length})</summary>
            <ul>{provider.notSeen.map(item => <li key={item.resourceId}>{item.name} · {item.kind} · <code>{item.nativeKey}</code></li>)}</ul>
          </details>}
        </div>;
      })}
    </section>}
    {onImport && bulkIds.length > 0 && <div>
      <p>{bulkIds.length} of {MAX_DISCOVERY_IMPORT} services selected for this batch.</p>
      <button type="button" disabled={bulkBusy} onClick={() => setBulkIds([])}>Clear selection</button>
      <DiscoveryBulkImport key={bulkIds.join(',')} jobId={jobId} resourceIds={bulkIds} onResults={onImport} onBusy={setBulkBusy} />
    </div>}
    {visible.length > 0 && <details open><summary>{target}</summary>
      {kinds.map(type => {
        const group = visible.filter(row => row.kind === type);
        if (!group.length) return null;
        return <InventoryGroup key={type} label={labels[type] ?? type} rows={group}
          initiallyOpen={type === 'platform'} expandAll={Boolean(needle || kind)} selected={selected}
          onSelect={setSelected} onSelectForImport={onImport ? selectForImport : undefined}
          bulkIds={bulkIds} bulkBusy={bulkBusy} comparisonByResource={comparisonByResource} />;
      })}
    </details>}
    {current && <section className="discovery-resource-detail" aria-label="Selected resource">
      <h4>{current.overrides?.displayName ?? current.name} (#{current.resource_id})</h4>
      <p>Detected name: <code>{current.name}</code>{current.name !== current.native_key && <> · Native ID: <code>{current.native_key}</code></>}</p>
      <p>Source: {current.provider_id} · Observed {new Date(current.observed_at).toLocaleString()}</p>
      {comparisonByResource.get(current.resource_id) && <p>Compared with prior complete run: {comparisonByResource.get(current.resource_id)!.status}
        {comparisonByResource.get(current.resource_id)!.changedFields.length ? ` · changed fields: ${comparisonByResource.get(current.resource_id)!.changedFields.join(', ')}` : ''}</p>}
      {current.ignored && <p>This resource is ignored for review only. Collection and historical comparisons continue; no inventory or managed service is deleted.</p>}
      {!visible.includes(current) && <p>This resource is hidden by the current filter.</p>}
      <dl>{Object.entries(current.detected).map(([field, value]) => <div key={field}><dt>{field}</dt><dd>{value}</dd></div>)}</dl>
      {current.relationships && current.relationships.length > 0 && <>
        <h5>Infrastructure relationships</h5>
        <p>Target links reflect registered-target scope; Proxmox containment comes from node and guest metadata; SSH guest links require an explicit operator mapping.</p>
        <ul>{current.relationships.map(link => {
          const related = rows.find(row => row.resource_id === link.relatedResourceId);
          const verb = link.relationship === 'hosts'
            ? link.direction === 'outgoing' ? 'hosts' : 'hosted on'
            : link.relationship === 'contains'
              ? link.direction === 'outgoing' ? 'contains' : 'contained by'
              : link.direction === 'outgoing' ? 'has OS discovery on' : 'guest identity for';
          return <li key={`${link.relationship}:${link.relatedResourceId}`}>
            {related ? <button type="button" onClick={() => setSelected(related.resource_id)}>{verb}: {related.overrides?.displayName ?? related.name} (#{related.resource_id})</button>
              : <span>{verb}: resource #{link.relatedResourceId}</span>}
          </li>;
        })}</ul>
      </>}
      {current.kind === 'proxmox-guest' && <GuestOsDiscovery row={current} parentJobId={jobId} onOpenJob={onGuestDiscovery} />}
      {onReview && <IgnoreResource row={current} jobId={jobId} onReview={onReview} />}
      {current.overrides?.notes && <p className="discovery-review-notes"><strong>Review notes:</strong> {current.overrides.notes}</p>}
      {endpoint && <p><a href={endpoint} target="_blank" rel="noopener noreferrer">Open configured URL (new tab)</a></p>}
      {endpoint && endpointTests && <EndpointTest key={`${current.resource_id}:${endpoint}`} jobId={jobId} resourceId={current.resource_id} />}
      {current.managedServiceId && !onEdit && <Link to={`/services/${encodeURIComponent(current.managedServiceId)}`}>Open managed service</Link>}
      {onEdit && current.kind === 'systemd-service' && current.provider_id === 'systemd' &&
        <ImportResource key={`${jobId}:${current.resource_id}`} jobId={jobId} row={current} onImported={onImport} />}
      {current.kind === 'http-endpoint' && <>
        <p>Server headers are hints about the responding server, not proof of application identity.</p>
        {current.endpointSources && current.endpointSources.length > 0 && <>
          <h5>Resources that supplied this URL</h5>
          <p>These associations reflect the saved URL at discovery time. They do not identify which resource served the response.</p>
          <ul>{current.endpointSources.map(source => <li key={source.resourceId}>
            {rows.some(row => row.resource_id === source.resourceId)
              ? <button type="button" onClick={() => setSelected(source.resourceId)}>{source.nativeKey} (#{source.resourceId})</button>
              : <><code>{source.nativeKey}</code> (#{source.resourceId}, {labels[source.kind] ?? source.kind})</>}
          </li>)}</ul>
        </>}
      </>}
      {onEdit && <OverrideEditor key={current.resource_id} row={current} jobId={jobId} onEdit={onEdit} />}
    </section>}
  </details>;
}

function InventoryGroup({ label, rows, initiallyOpen, expandAll, selected, onSelect, onSelectForImport, bulkIds, bulkBusy, comparisonByResource }: {
  label: string;
  rows: Row[];
  initiallyOpen: boolean;
  expandAll: boolean;
  selected?: number;
  onSelect: (resourceId: number) => void;
  onSelectForImport?: (resourceId: number, checked: boolean) => void;
  bulkIds: number[];
  bulkBusy: boolean;
  comparisonByResource: Map<number, ProviderComparison['changes'][number]>;
}) {
  const [opened, setOpened] = useState(initiallyOpen);
  const [visibleCount, setVisibleCount] = useState(100);
  const rowSignature = `${rows.length}:${rows[0]?.resource_id ?? ''}:${rows.at(-1)?.resource_id ?? ''}`;
  useEffect(() => { if (expandAll) setOpened(true); }, [expandAll]);
  useEffect(() => { setVisibleCount(100); }, [rowSignature]);
  return <details open={opened} onToggle={event => setOpened(event.currentTarget.open)} className="discovery-resource-group">
    <summary>{label} ({rows.length})</summary>
    {opened && <>
      {rows.length > 100 && <p>Showing {Math.min(visibleCount, rows.length)} of {rows.length} resources.</p>}
      <ul>{rows.slice(0, visibleCount).map(row => <li key={row.resource_id}>
      {onSelectForImport && row.kind === 'systemd-service' && row.provider_id === 'systemd' && <input type="checkbox"
        aria-label={`Select ${row.native_key} for import`} checked={bulkIds.includes(row.resource_id)}
        disabled={bulkBusy || (!bulkIds.includes(row.resource_id) && bulkIds.length >= MAX_DISCOVERY_IMPORT)}
        onChange={event => onSelectForImport(row.resource_id, event.target.checked)} />}
      <button type="button" aria-pressed={selected === row.resource_id} onClick={() => onSelect(row.resource_id)}>
        {row.overrides?.displayName ?? row.name}{(row.detected.activeState || row.detected.state || row.detected.phase) ? ` · ${row.detected.activeState || row.detected.state || row.detected.phase}` : ''}
      </button>
      {comparisonByResource.get(row.resource_id) && <small> · {comparisonByResource.get(row.resource_id)!.status}</small>}
      {row.ignored && <small> · ignored</small>}
    </li>)}</ul>
      {visibleCount < rows.length && <button type="button" onClick={() => setVisibleCount(count => Math.min(count + 100, rows.length))}>
        Show next {Math.min(100, rows.length - visibleCount)} resources
      </button>}
    </>}
  </details>;
}

function GuestOsDiscovery({ row, parentJobId, onOpenJob }: { row: Row; parentJobId: string; onOpenJob?: (jobId: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [startedJob, setStartedJob] = useState('');
  async function start() {
    if (busy || !row.guestSshTarget) return;
    setBusy(true);
    setError('');
    try {
      const result = await discoveryRequest<{ job: Detail }>(
        `/jobs/${encodeURIComponent(parentJobId)}/inventory/${row.resource_id}/guest-discovery`,
        AbortSignal.timeout(10_000), {},
      );
      const childJobId = result.job.job.id;
      setStartedJob(childJobId);
      onOpenJob?.(childJobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start guest OS discovery.');
    } finally { setBusy(false); }
  }
  return <section aria-label="Guest operating system discovery">
    <h5>Guest OS discovery over SSH</h5>
    {row.guestSshTarget ? <>
      <p>Explicit mapping: {row.guestSshTarget.targetName} ({row.guestSshTarget.targetId}). Uses that registered VM's SSH settings; no credentials or address are inferred from Proxmox.</p>
      <button type="button" disabled={busy} onClick={() => void start()}>{busy ? 'Submitting…' : 'Start guest OS discovery'}</button>
    </> : <p>No explicit, allowlisted SSH target is mapped to this Proxmox guest.</p>}
    {startedJob && <p role="status">Started discovery job {startedJob}.</p>}
    {(row.guestDiscoveryJobs ?? []).length > 0 && <>
      <h6>Guest discovery jobs</h6>
      <ul>{row.guestDiscoveryJobs!.map(child => <li key={child.jobId}>
        {onOpenJob ? <button type="button" onClick={() => onOpenJob(child.jobId)}>Open {child.state} job on {child.targetId} ({child.jobId.slice(0, 8)})</button>
          : <span>{child.state} job on {child.targetId} ({child.jobId.slice(0, 8)})</span>}
      </li>)}</ul>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function IgnoreResource({ jobId, row, onReview }: { jobId: string; row: Row; onReview: ReviewHandler }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function setIgnored(ignored: boolean) {
    if (busy || ignored === row.ignored) return;
    setBusy(true);
    setError('');
    try {
      await discoveryRequest<{ ignored: boolean }>(
        `/jobs/${encodeURIComponent(jobId)}/inventory/${row.resource_id}/review-state`, AbortSignal.timeout(10_000), { ignored },
      );
      onReview(row.resource_id, ignored);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update review state.');
    } finally { setBusy(false); }
  }
  return <div>
    <h5>Review state</h5>
    <p>Ignoring only changes review filtering. The provider continues collecting this resource; inventory and imported services are never deleted.</p>
    <button type="button" disabled={busy} onClick={() => void setIgnored(!row.ignored)}>
      {busy ? 'Saving…' : row.ignored ? 'Unignore resource' : 'Ignore resource'}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function ImportResource({ jobId, row, onImported }: { jobId: string; row: Row; onImported?: ImportHandler }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ outcome: 'imported' | 'already_managed'; serviceId: string }>();
  const serviceId = result?.serviceId ?? row.managedServiceId;
  async function submit() {
    setBusy(true);
    setError('');
    try {
      const imported = await discoveryRequest<{ outcome: 'imported' | 'already_managed'; serviceId: string }>(
        `/jobs/${encodeURIComponent(jobId)}/inventory/${row.resource_id}/import`, AbortSignal.timeout(10_000), { confirm: true },
      );
      setResult(imported);
      onImported?.([{ resourceId: row.resource_id, name: row.native_key, ...imported }]);
      setConfirming(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import this resource.');
    } finally { setBusy(false); }
  }
  if (serviceId) return <p role="status">{result?.outcome === 'imported' ? 'Imported. ' : 'Already managed. '}
    <Link to={`/services/${encodeURIComponent(serviceId)}`}>Open managed service</Link></p>;
  return <div>
    {confirming ? <>
      <p>Add <strong>{row.native_key}</strong> to the managed service catalog? This copies the saved display name and notes, but not the service URL. It does not run anything on the target.</p>
      <div className="ssh-validation-controls">
        <button type="button" disabled={busy} onClick={() => void submit()}>{busy ? 'Importing…' : 'Confirm import'}</button>
        <button type="button" disabled={busy} onClick={() => { setConfirming(false); setError(''); }}>Back</button>
      </div>
    </> : <button type="button" onClick={() => setConfirming(true)}>Import service</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function EndpointTest({ jobId, resourceId }: { jobId: string; resourceId: number }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  async function test() {
    setBusy(true);
    setResult('');
    setError('');
    try {
      const response = await discoveryRequest<{ outcome: string; statusCode?: number }>(
        `/jobs/${encodeURIComponent(jobId)}/inventory/${resourceId}/test-endpoint`, AbortSignal.timeout(8000), {},
      );
      if (response.outcome === 'redirect') setResult(`HTTP ${response.statusCode}: redirect not followed.`);
      else if (response.outcome === 'responded') setResult(`Endpoint responded to HEAD with HTTP ${response.statusCode}.`);
      else if (response.outcome === 'timeout') setError('The endpoint did not respond before the test timed out.');
      else setError('Could not connect to the endpoint or verify its TLS certificate.');
    } catch (err) { setError(err instanceof Error ? err.message : 'Endpoint test failed.'); }
    finally { setBusy(false); }
  }
  return <div>
    <button type="button" disabled={busy} onClick={() => void test()}>{busy ? 'Testing…' : 'Test configured URL'}</button>
    {result && <p role="status">{result}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function OverrideEditor({ row, jobId, onEdit }: { row: Row; jobId: string; onEdit: EditHandler }) {
  const [name, setName] = useState(row.overrides?.displayName ?? '');
  const [notes, setNotes] = useState(row.overrides?.notes ?? '');
  const [endpoint, setEndpoint] = useState(row.overrides?.endpointUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const dirty = name !== (row.overrides?.displayName ?? '') || notes !== (row.overrides?.notes ?? '') || endpoint !== (row.overrides?.endpointUrl ?? '');

  async function save() {
    if (!dirty || busy) return;
    if (endpoint.trim() && !discoveryBrowserUrl(endpoint)) {
      setError('Enter an absolute HTTP or HTTPS URL without credentials and with a valid port.');
      return;
    }
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const result = await discoveryRequest<{ overrides: ResourceOverrides }>(
        `/jobs/${encodeURIComponent(jobId)}/inventory/${row.resource_id}/overrides`,
        AbortSignal.timeout(10_000), { displayName: name, notes, endpointUrl: endpoint },
      );
      setName(result.overrides.displayName ?? '');
      setNotes(result.overrides.notes ?? '');
      setEndpoint(result.overrides.endpointUrl ?? '');
      onEdit(row.resource_id, result.overrides);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save inventory overrides.');
    } finally { setBusy(false); }
  }

  return <form className="discovery-overrides" onSubmit={event => { event.preventDefault(); void save(); }}>
    <h5>Inventory overrides</h5>
    <p>Edits apply to this resource across discovery runs. Leave a field blank to clear its override.</p>
    <label>Display name <input value={name} maxLength={100} disabled={busy} onChange={event => { setName(event.target.value); setSaved(false); }} /></label>
    <label>Review notes <textarea value={notes} maxLength={2000} disabled={busy} onChange={event => { setNotes(event.target.value); setSaved(false); }} /></label>
    <label>Service URL (optional) <input type="url" value={endpoint} maxLength={2048} disabled={busy}
      placeholder="https://service.example/" onChange={event => { setEndpoint(event.target.value); setSaved(false); }} /></label>
    <button type="submit" disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save overrides'}</button>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">Inventory overrides saved.</p>}
  </form>;
}

function JobControls({ job, onUpdate }: { job: SavedJob; onUpdate: () => void }) {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const live = ['queued', 'running', 'paused'].includes(job.state);
  if (!live) return null;
  async function command(action: 'pause' | 'resume' | 'cancel') {
    setPending(true);
    setNotice('');
    try {
      await discoveryRequest(`/jobs/${encodeURIComponent(job.id)}/control`, AbortSignal.timeout(10_000), { action });
      onUpdate();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not update this job.');
    } finally { setPending(false); }
  }
  return <div>
    <div className="ssh-validation-controls" role="group" aria-label="Job controls">
      {job.state !== 'paused' && <button type="button" disabled={pending || Boolean(job.requested_action)} onClick={() => void command('pause')}>Pause</button>}
      {job.state === 'paused' && <button type="button" disabled={pending} onClick={() => void command('resume')}>Resume</button>}
      <button type="button" disabled={pending || job.requested_action === 'cancel'} onClick={() => void command('cancel')}>Cancel job</button>
    </div>
    {job.requested_action && <p role="status">{job.requested_action === 'pause' ? 'Pause' : 'Cancellation'} requested. The current stage can finish first.</p>}
    {notice && <p role="alert">{notice}</p>}
  </div>;
}

const pageSize = 25;
type JobPage = { jobs: SavedJob[]; nextOffset: number | null };

export function SavedRuns({ version, initialJob = '', heading = 'Saved discovery runs', controls = false, endpointTests }: { version: number; initialJob?: string; heading?: string; controls?: boolean; endpointTests?: boolean }) {
  const [offset, setOffset] = useState(0);
  const [mutation, setMutation] = useState(0);
  const [page, setPage] = useState<JobPage>();
  const [selected, setSelected] = useState(initialJob);
  useEffect(() => { if (initialJob) { setSelected(initialJob); setOffset(0); } }, [initialJob]);
  const [run, setRun] = useState<Run>();
  const [listError, setListError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setPage(undefined);
    setListError('');
    discoveryRequest<JobPage>(`/jobs?limit=${pageSize}&offset=${offset}`, controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch(err => {
      if (!controller.signal.aborted) setListError(`Could not load saved runs: ${err.message}`);
    });
    return () => controller.abort();
  }, [offset, version, refresh, mutation]);

  useEffect(() => {
    setRun(undefined);
    setDetailError('');
    if (!selected) return;
    const controller = new AbortController();
    const path = `/jobs/${encodeURIComponent(selected)}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const detail = await discoveryRequest<Detail>(path, controller.signal);
        const { inventory, comparison } = await discoveryRequest<{ inventory: Row[]; comparison?: ProviderComparison[] }>(`${path}/inventory`, controller.signal);
        if (controller.signal.aborted) return;
        setDetailError('');
        setRun({ detail, rows: inventory, comparison });
        if (detail.job.state === 'queued' || detail.job.state === 'running') timer = setTimeout(() => void load(), 1500);
      } catch (err) {
        if (!controller.signal.aborted) setDetailError(`Could not open saved run: ${err instanceof Error ? err.message : 'Request failed'}`);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [selected, refresh, version, mutation]);

  const editable = controls && run && ['succeeded', 'partial', 'failed', 'cancelled'].includes(run.detail.job.state);
  const onImport: ImportHandler | undefined = editable ? results => {
    const ids = new Map(results.filter(entry => entry.serviceId).map(entry => [entry.resourceId, entry.serviceId]));
    setRun(previous => previous?.detail.job.id === selected ? {
      ...previous, rows: previous.rows?.map(row => ids.has(row.resource_id) ? { ...row, managedServiceId: ids.get(row.resource_id) } : row),
    } : previous);
  } : undefined;

  return <section className="ssh-validation-history" aria-labelledby="saved-runs-heading">
    <h2 id="saved-runs-heading">{heading}</h2>
    <p>Open a job to see its stages and inventory. This does not start a new scan.</p>
    <div className="ssh-validation-controls">
      <label htmlFor="ssh-saved-run">Saved run</label>
      <select id="ssh-saved-run" value={page?.jobs.some(job => job.id === selected) ? selected : ''}
        disabled={!page?.jobs.length} onChange={event => setSelected(event.target.value)}>
        <option value="">{!page ? listError ? 'History unavailable' : 'Loading history…' : page.jobs.length ? 'Select a run' : 'No saved runs'}</option>
        {page?.jobs.map(job => <option key={job.id} value={job.id}>
          {new Date(job.created_at).toLocaleString()} — {job.target_id} — {job.state} ({job.id.slice(0, 8)})
        </option>)}
      </select>
      <button type="button" onClick={() => setRefresh(count => count + 1)}>Refresh history</button>
    </div>
    {(offset > 0 || page?.nextOffset != null) && <div className="ssh-validation-controls" aria-label="History pages" role="group">
      <button type="button" disabled={offset === 0} onClick={() => { setSelected(''); setOffset(Math.max(0, offset - pageSize)); }}>Newer runs</button>
      <button type="button" disabled={page?.nextOffset == null} onClick={() => { if (page?.nextOffset != null) { setSelected(''); setOffset(page.nextOffset); } }}>Older runs</button>
    </div>}
    {listError && <p role="alert">{listError}</p>}
    {detailError && <p role="alert">{detailError}</p>}
    {selected && !run && !detailError && <p role="status">Loading saved run…</p>}
    {run?.detail.job.id === selected && <div key={selected}>
      {controls && <JobControls job={run.detail.job} onUpdate={() => setMutation(count => count + 1)} />}
      <RunResult run={run} title={`Job for ${run.detail.job.target_id}`} endpointTests={endpointTests}
        onGuestDiscovery={childJobId => { setOffset(0); setMutation(count => count + 1); setSelected(childJobId); }}
        onImport={onImport} onReview={editable ? (id, ignored) => {
          setRun(previous => previous?.detail.job.id === selected ? {
            ...previous, rows: previous.rows?.map(row => row.resource_id === id ? { ...row, ignored, ignoredAt: ignored ? Date.now() : null } : row),
          } : previous);
        } : undefined} onEdit={editable ? (id, overrides) => {
          setRun(previous => previous?.detail.job.id === selected ? {
            ...previous, rows: previous.rows?.map(row => row.resource_id === id ? { ...row, overrides } : row),
          } : previous);
        } : undefined} />
    </div>}
  </section>;
}
