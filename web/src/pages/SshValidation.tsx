import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import './ssh-validation.css';

type Targets = { mode: 'demo' | 'ssh'; targets: { id: string; name: string }[] };
type Detail = { job: { id: string; state: string }; stages: { provider_id: string; state: string }[] };
type Row = { resource_id: number; kind: string; native_key: string; provider_id: string; detected: Record<string, string> };
type Run = { detail: Detail; rows?: Row[] };
const terminal = new Set(['succeeded', 'partial', 'failed', 'cancelled', 'paused']);

async function request<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(`/api/discovery${path}`, {
    signal, method: body ? 'POST' : 'GET',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? `Request failed (${response.status})`);
  return data as T;
}

function compare(first: Run, second: Run): string {
  if (first.detail.job.state !== 'succeeded' || second.detail.job.state !== 'succeeded' || !first.rows || !second.rows) {
    return 'Incomplete: both runs must succeed before identities can be compared.';
  }
  const key = (row: Row) => JSON.stringify([row.provider_id, row.kind, row.native_key]);
  const ids = new Map(first.rows.map(row => [key(row), row.resource_id]));
  const common = second.rows.filter(row => ids.has(key(row)));
  if (common.some(row => ids.get(key(row)) !== row.resource_id)) return 'Failed: a resource ID changed between runs.';
  if (!common.some(row => row.kind === 'platform') || !common.some(row => row.kind === 'systemd-service')) {
    return 'Inconclusive: both runs must share a platform observation and at least one systemd service.';
  }
  return `Stable IDs for ${common.length} shared resources. ${first.rows.length - common.length} no longer seen; ${second.rows.length - common.length} newly seen.`;
}

export function SshValidationPage() {
  const [controller] = useState(() => ({ current: undefined as AbortController | undefined }));
  const [config, setConfig] = useState<Targets>();
  const [target, setTarget] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const loading = new AbortController();
    request<Targets>('/targets', loading.signal).then(data => {
      setConfig(data);
      setTarget(data.targets[0]?.id ?? '');
    }).catch(err => {
      if (!loading.signal.aborted) setError(`Could not load eligible targets: ${err.message}. Check that discovery is enabled.`);
    });
    return () => { loading.abort(); controller.current?.abort(); };
  }, [controller]);

  async function run() {
    if (!target || controller.current) return;
    const active = new AbortController();
    controller.current = active;
    const signal = active.signal;
    const scope = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    setRuns([]);
    setError('');
    setBusy(true);
    try {
      for (let i = 0; i < 2; i++) {
        scope.throwIfAborted();
        let detail = await request<Detail>('/jobs', scope, { targetId: target, providers: ['platform', 'systemd'] });
        const path = `/jobs/${encodeURIComponent(detail.job.id)}`;
        const update = (value: Run) => setRuns(previous => [...previous.slice(0, i), value]);
        update({ detail });
        while (!terminal.has(detail.job.state)) {
          await new Promise(resolve => window.setTimeout(resolve, 800));
          detail = await request<Detail>(path, scope);
          update({ detail });
        }
        const { inventory } = await request<{ inventory: Row[] }>(`${path}/inventory`, scope);
        update({ detail, rows: inventory });
        if (detail.job.state !== 'succeeded') break;
      }
    } catch (err) {
      if (!signal.aborted) setError(scope.aborted
        ? 'Stopped waiting after two minutes. Any submitted job may still complete on the server.'
        : err instanceof Error ? err.message : 'Validation request failed.');
    } finally {
      if (!signal.aborted) setBusy(false);
      controller.current = undefined;
    }
  }

  return <main className="ssh-validation">
    <Link to="/">← Back to dashboard</Link>
    <h1>SSH discovery validation</h1>
    <p>Run platform and systemd discovery twice to check that the same resources keep the same IDs. This does not import or change managed services.</p>
    {config?.mode === 'demo' && <p role="status"><strong>Demo mode:</strong> These results use a mock transport and do not validate SSH connectivity.</p>}
    <div className="ssh-validation-controls">
      <label htmlFor="ssh-validation-target">Eligible target</label>
      <select id="ssh-validation-target" value={target} disabled={busy || !config?.targets.length} onChange={event => { setTarget(event.target.value); setRuns([]); setError(''); }}>
        {!config?.targets.length && <option value="">{config ? 'No eligible targets' : error ? 'Targets unavailable' : 'Loading targets…'}</option>}
        {config?.targets.map(vm => <option key={vm.id} value={vm.id}>{vm.name} ({vm.id})</option>)}
      </select>
      <button type="button" onClick={() => void run()} disabled={busy || !target}>{busy ? 'Validating…' : 'Run validation'}</button>
    </div>
    {config && !config.targets.length && <p>Register an eligible target and check the server’s discovery configuration.</p>}
    {error && <p role="alert">{error}</p>}
    <div aria-live="polite" className="ssh-validation-runs">
      {runs.map(({ detail, rows }, i) => <section key={detail.job.id}>
        <h2>Run {i + 1}: {detail.job.state}</h2>
        <p>Job ID: <code>{detail.job.id}</code></p>
        <ul>{detail.stages.map(stage => <li key={stage.provider_id}>{stage.provider_id}: {stage.state}</li>)}</ul>
        {rows && <details><summary>{rows.length} inventory observations</summary>
          <ul>{rows.map(row => <li key={row.resource_id}><code>{row.native_key}</code> (#{row.resource_id}) — {Object.entries(row.detected).map(([field, value]) => `${field}: ${value}`).join(', ')}</li>)}</ul>
        </details>}
      </section>)}
      {runs.length === 2 && runs.every(result => result.rows) && <p><strong>Repeat-run check:</strong> {compare(runs[0], runs[1])}</p>}
    </div>
  </main>;
}
