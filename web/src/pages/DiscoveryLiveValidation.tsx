import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { RunResult } from '../components/DiscoveryRuns';
import { discoveryRequest, type Detail, type Row, type Run, type Targets } from '../discovery-api';
import './ssh-validation.css';

const terminal = new Set(['succeeded', 'partial', 'failed', 'cancelled', 'paused']);
const providerLabels: Record<string, string> = {
  platform: 'Linux platform', systemd: 'systemd services', docker: 'Docker', podman: 'Podman',
  kubernetes: 'Kubernetes', network: 'local network metadata', process: 'process names',
  http: 'approved HTTP endpoint identification', proxmox: 'Proxmox inventory',
};
const keyOf = (row: Row) => JSON.stringify([row.provider_id, row.kind, row.native_key]);

type Validation = { passed: boolean; title: string; detail: string };

function assess(runs: Run[], providers: string[], repeat: boolean): Validation[] {
  const checks: Validation[] = [];
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index];
    const expected = new Set(providers);
    const actual = new Set(run.detail.stages.map(stage => stage.provider_id));
    checks.push({
      passed: providers.every(id => actual.has(id)),
      title: `Run ${index + 1}: provider stages submitted`,
      detail: `${providers.filter(id => actual.has(id)).length}/${providers.length} requested stages are present.`,
    });
    const unexpected = (run.rows ?? []).filter(row => !expected.has(row.provider_id));
    checks.push({
      passed: unexpected.length === 0,
      title: `Run ${index + 1}: provider scope`,
      detail: unexpected.length ? `${unexpected.length} observations came from an unrequested provider.` : 'All saved observations belong to requested providers.',
    });
    checks.push({
      passed: (run.rows?.length ?? 0) <= providers.length * 2000,
      title: `Run ${index + 1}: inventory result bound`,
      detail: `${run.rows?.length ?? 0} rows; maximum allowed by selected provider caps is ${providers.length * 2000}.`,
    });
    checks.push({
      passed: Array.isArray(run.rows) && Boolean(run.detail.job.id),
      title: `Run ${index + 1}: persisted job and inventory reload`,
      detail: run.rows ? `Reloaded job ${run.detail.job.id} and ${run.rows.length} saved inventory rows through REST.` : 'Saved inventory was not loaded.',
    });
    checks.push({
      passed: run.detail.events.every(event => /^[a-z][a-z0-9_]{0,63}$/.test(event.code)),
      title: `Run ${index + 1}: diagnostic event format`,
      detail: 'Persisted events use bounded structured codes, not raw provider output.',
    });
    checks.push({
      passed: run.detail.job.state === 'succeeded',
      title: `Run ${index + 1}: all provider stages complete`,
      detail: `Job state: ${run.detail.job.state}; inspect stage outcomes and generic warnings below.`,
    });
  }
  if (repeat && runs.length === 2 && runs.every(run => run.rows)) {
    const first = new Map((runs[0].rows ?? []).map(row => [keyOf(row), row.resource_id]));
    const shared = (runs[1].rows ?? []).filter(row => first.has(keyOf(row)));
    const changed = shared.filter(row => first.get(keyOf(row)) !== row.resource_id);
    checks.push({
      passed: changed.length === 0 && shared.length > 0,
      title: 'Repeat-run resource identity stability',
      detail: changed.length ? `${changed.length} shared identities changed resource ID.`
        : shared.length ? `Stable IDs for ${shared.length} resources visible in both snapshots.`
          : 'No shared observations to compare; this check is inconclusive.',
    });
  }
  return checks;
}

export function DiscoveryLiveValidationPage() {
  const [config, setConfig] = useState<Targets>();
  const [target, setTarget] = useState('');
  const [providers, setProviders] = useState<string[]>([]);
  const [repeat, setRepeat] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [historyVersion, setHistoryVersion] = useState(0);
  const selectedTarget = config?.targets.find(item => item.id === target);
  const availableProviders = selectedTarget?.providers ?? [];
  const checks = useMemo(() => assess(runs, providers, repeat), [runs, providers, repeat]);
  const controller = useState(() => ({ current: undefined as AbortController | undefined }))[0];

  useEffect(() => {
    const loading = new AbortController();
    discoveryRequest<Targets>('/targets', loading.signal).then(value => {
      if (loading.signal.aborted) return;
      setConfig(value);
      const first = value.targets[0];
      setTarget(first?.id ?? '');
      setProviders(first?.providers ?? []);
    }).catch(err => {
      if (!loading.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load discovery targets.');
    });
    return () => { loading.abort(); controller.current?.abort(); };
  }, [controller]);

  async function runSuite() {
    if (!target || !providers.length || controller.current) return;
    const active = new AbortController();
    controller.current = active;
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(10 * 60 * 1000)]);
    setBusy(true);
    setRuns([]);
    setError('');
    setProgress('Preparing live discovery run…');
    try {
      const count = repeat ? 2 : 1;
      for (let index = 0; index < count; index++) {
        signal.throwIfAborted();
        setProgress(`Submitting run ${index + 1} of ${count}…`);
        let detail = await discoveryRequest<Detail>('/jobs', signal, { targetId: target, providers });
        const path = `/jobs/${encodeURIComponent(detail.job.id)}`;
        const update = (value: Run) => setRuns(previous => [...previous.slice(0, index), value]);
        update({ detail });
        while (!terminal.has(detail.job.state)) {
          setProgress(`Run ${index + 1} of ${count}: ${detail.job.state}; refreshing saved job state…`);
          await new Promise(resolve => window.setTimeout(resolve, 1000));
          detail = await discoveryRequest<Detail>(path, signal);
          update({ detail });
        }
        const saved = await discoveryRequest<Detail>(path, signal);
        const inventory = await discoveryRequest<{ inventory: Row[] }>(`${path}/inventory`, signal);
        update({ detail: saved, rows: inventory.inventory });
        if (saved.job.state !== 'succeeded') break;
      }
      setProgress('Validation runs finished. Review stage results, partial warnings, and automated checks below.');
    } catch (err) {
      if (!active.signal.aborted) setError(signal.aborted
        ? 'Stopped waiting after ten minutes. Submitted discovery jobs continue on the backend and remain in Saved discovery runs.'
        : err instanceof Error ? err.message : 'Live validation failed.');
    } finally {
      controller.current = undefined;
      if (!active.signal.aborted) {
        setBusy(false);
        setHistoryVersion(version => version + 1);
      }
    }
  }

  function cancelWaiting() {
    controller.current?.abort();
    setBusy(false);
    setProgress('Stopped waiting. Any submitted job continues on the backend.');
  }

  return <main className="ssh-validation">
    <Link to="/">← Back to dashboard</Link>
    <h1>Discovery live validation suite</h1>
    <p>Runs real, operator-authorized discovery providers against one selected target, reloads each saved job and inventory, and optionally repeats the run to check stable resource identities.</p>
    <p><strong>Read-only collection only:</strong> results are saved in Discovery Inventory and are not imported into managed services. Providers can make bounded read/list calls; HTTP identification sends requests only to already approved endpoint URLs. No provider is run unless selected below.</p>
    {config?.mode === 'demo' && <p role="status"><strong>Demo mode:</strong> tests use mock providers and do not validate live infrastructure.</p>}
    {config && <form className="ssh-validation-controls" onSubmit={event => { event.preventDefault(); void runSuite(); }}>
      <label htmlFor="live-validation-target">Eligible target</label>
      <select id="live-validation-target" value={target} disabled={busy || !config.targets.length} onChange={event => {
        const nextTarget = config.targets.find(item => item.id === event.target.value);
        setTarget(event.target.value);
        setProviders(nextTarget?.providers ?? []);
        setConfirmed(false);
        setRuns([]);
        setError('');
      }}>
        {!config.targets.length && <option value="">No eligible targets</option>}
        {config.targets.map(item => <option key={item.id} value={item.id}>{item.name} ({item.id})</option>)}
      </select>
      <fieldset disabled={busy} style={{ flexBasis: '100%' }}>
        <legend>Provider stages to run</legend>
        {availableProviders.map(provider => <label key={provider} style={{ display: 'block' }}>
          <input type="checkbox" checked={providers.includes(provider)} onChange={event => {
            setProviders(current => event.target.checked ? [...current, provider] : current.filter(value => value !== provider));
            setConfirmed(false);
          }} /> {providerLabels[provider] ?? provider}
        </label>)}
        {!availableProviders.length && <p>No providers are enabled for this target.</p>}
      </fieldset>
      <label><input type="checkbox" checked={repeat} disabled={busy} onChange={event => setRepeat(event.target.checked)} /> Repeat successful run to check resource ID stability</label>
      <label style={{ flexBasis: '100%' }}><input type="checkbox" checked={confirmed} disabled={busy || !providers.length}
        onChange={event => setConfirmed(event.target.checked)} /> I confirm these bounded read-only tests are authorized for <strong>{selectedTarget?.name ?? 'the selected target'}</strong>; selected results will be retained as discovery history.</label>
      <button type="submit" disabled={busy || !target || !providers.length || !confirmed}>{busy ? 'Running live checks…' : 'Run selected live checks'}</button>
      {busy && <button type="button" onClick={cancelWaiting}>Stop waiting</button>}
    </form>}
    {!config && !error && <p role="status">Loading eligible targets…</p>}
    {config && !config.targets.length && <p>No target is currently eligible. Configure the relevant discovery allowlist and restart VMCC.</p>}
    {error && <p role="alert">{error}</p>}
    {progress && <p role="status" aria-live="polite">{progress}</p>}
    {runs.length > 0 && <section aria-label="Automated validation results">
      <h2>Automated checks</h2>
      <ul>{checks.map((check, index) => <li key={`${check.title}:${index}`}>
        <strong>{check.passed ? 'PASS' : 'CHECK'} — {check.title}:</strong> {check.detail}
      </li>)}</ul>
      <p>Partial provider results and permission limitations are surfaced in the saved job state and generic warning events; they do not imply a complete inventory. A run with partial or failed stages cannot pass the all-stages check.</p>
      {runs.map((run, index) => <RunResult key={run.detail.job.id} run={run} title={`Live run ${index + 1}`} />)}
    </section>}
    {config && <section className="ssh-validation-history">
      <h2>Saved discovery runs</h2>
      <p>These are authoritative persisted records. Open <Link to="/discovery">Discovery Center</Link> to browse the full saved job details and inventory.</p>
      <SavedRunHistory version={historyVersion} />
    </section>}
  </main>;
}

function SavedRunHistory({ version }: { version: number }) {
  const [jobs, setJobs] = useState<Detail['job'][]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    discoveryRequest<{ jobs: Detail['job'][] }>('/jobs?limit=25&offset=0', controller.signal)
      .then(result => { if (!controller.signal.aborted) setJobs(result.jobs); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load saved jobs.'); });
    return () => controller.abort();
  }, [version]);
  return <>
    {error && <p role="alert">{error}</p>}
    {jobs.length ? <ul>{jobs.map(job => <li key={job.id}><code>{job.id}</code> — {job.target_id}: {job.state} ({new Date(job.created_at).toLocaleString()})</li>)}</ul>
      : !error && <p>No saved jobs found.</p>}
  </>;
}
