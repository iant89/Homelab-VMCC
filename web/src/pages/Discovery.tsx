import { useEffect, useRef, useState } from 'react';
import { SavedRuns } from '../components/DiscoveryRuns';
import { discoveryRequest, type Detail, type Targets } from '../discovery-api';
import './ssh-validation.css';

export function DiscoveryPage() {
  const [config, setConfig] = useState<Targets>();
  const [target, setTarget] = useState('');
  const [docker, setDocker] = useState(false);
  const dockerAvailable = config?.targets.find(vm => vm.id === target)?.providers?.includes('docker');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState('');
  const [version, setVersion] = useState(0);
  const submission = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    discoveryRequest<Targets>('/targets', controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setConfig(result);
      setTarget(result.targets[0]?.id ?? '');
    }).catch(() => {
      if (!controller.signal.aborted) setError('Discovery is unavailable. Check the server connection or enable discovery in the backend configuration.');
    });
    return () => { controller.abort(); submission.current?.abort(); };
  }, []);

  async function start() {
    if (!target || submission.current) return;
    const controller = new AbortController();
    submission.current = controller;
    setBusy(true);
    setError('');
    try {
      const { job } = await discoveryRequest<Detail>('/jobs', controller.signal, { targetId: target, providers: docker && dockerAvailable ? ['platform', 'systemd', 'docker'] : ['platform', 'systemd'] });
      setJobId(job.id);
      setVersion(count => count + 1);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not start discovery.');
    } finally {
      submission.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <main className="ssh-validation">
    <h1>Discovery Center</h1>
    <p>Discover the Linux platform and systemd services on an eligible target. Results are saved separately. Systemd services are added to the managed service catalog only after you confirm an import.</p>
    {config?.mode === 'demo' && <p role="status"><strong>Demo mode:</strong> Jobs use mock targets, not real SSH connections.</p>}
    {config && <form className="ssh-validation-controls" onSubmit={event => { event.preventDefault(); void start(); }}>
      <label htmlFor="discovery-target">Eligible target</label>
      <select id="discovery-target" value={target} disabled={busy || !config.targets.length} onChange={event => { setTarget(event.target.value); setDocker(false); }}>
        {!config.targets.length && <option value="">No eligible targets</option>}
        {config.targets.map(vm => <option key={vm.id} value={vm.id}>{vm.name} ({vm.id})</option>)}
      </select>
      {dockerAvailable && <label><input type="checkbox" checked={docker} disabled={busy}
        onChange={event => setDocker(event.target.checked)} /> Include Docker containers</label>}
      <button type="submit" disabled={busy || !target}>{busy ? 'Submitting…' : 'Start discovery'}</button>
    </form>}
    {!config && !error && <p role="status">Loading discovery configuration…</p>}
    {error && <p role="alert">{error}</p>}
    {config && <SavedRuns version={version} initialJob={jobId} heading="Discovery jobs" controls endpointTests={config.endpointTests} />}
  </main>;
}
