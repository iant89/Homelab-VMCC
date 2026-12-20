import { useEffect, useRef, useState } from 'react';
import { SavedRuns } from '../components/DiscoveryRuns';
import { discoveryRequest, type Detail, type Targets } from '../discovery-api';
import './ssh-validation.css';

export function DiscoveryPage() {
  const [config, setConfig] = useState<Targets>();
  const [target, setTarget] = useState('');
  const [docker, setDocker] = useState(false);
  const [podman, setPodman] = useState(false);
  const [kubernetes, setKubernetes] = useState(false);
  const [network, setNetwork] = useState(false);
  const [processes, setProcesses] = useState(false);
  const [http, setHttp] = useState(false);
  const availableProviders = config?.targets.find(vm => vm.id === target)?.providers ?? [];
  const dockerAvailable = availableProviders.includes('docker');
  const podmanAvailable = availableProviders.includes('podman');
  const kubernetesAvailable = availableProviders.includes('kubernetes');
  const networkAvailable = availableProviders.includes('network');
  const processesAvailable = availableProviders.includes('process');
  const httpAvailable = availableProviders.includes('http');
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
      const providers = availableProviders.filter(provider =>
        provider === 'platform' || provider === 'systemd' || provider === 'proxmox' ||
        (provider === 'docker' && docker && dockerAvailable) ||
        (provider === 'podman' && podman && podmanAvailable) ||
        (provider === 'kubernetes' && kubernetes && kubernetesAvailable) ||
        (provider === 'network' && network && networkAvailable) ||
        (provider === 'process' && processes && processesAvailable) ||
        (provider === 'http' && http && httpAvailable));
      const { job } = await discoveryRequest<Detail>('/jobs', controller.signal, { targetId: target, providers });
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
    <p>Discover an eligible SSH-managed Linux host, an explicitly authorized Proxmox connection, or a separately configured Kubernetes context. Results are saved separately; Proxmox discovery is read-only and does not access guest operating systems.</p>
    {config?.mode === 'demo' && <p role="status"><strong>Demo mode:</strong> Jobs use mock targets, not real SSH connections.</p>}
    {config && <form className="ssh-validation-controls" onSubmit={event => { event.preventDefault(); void start(); }}>
      <label htmlFor="discovery-target">Eligible target</label>
      <select id="discovery-target" value={target} disabled={busy || !config.targets.length} onChange={event => { setTarget(event.target.value); setDocker(false); setPodman(false); setKubernetes(false); setNetwork(false); setProcesses(false); setHttp(false); }}>
        {!config.targets.length && <option value="">No eligible targets</option>}
        {config.targets.map(vm => <option key={vm.id} value={vm.id}>{vm.name} ({vm.id})</option>)}
      </select>
      {dockerAvailable && <label><input type="checkbox" checked={docker} disabled={busy}
        onChange={event => setDocker(event.target.checked)} /> Include Docker containers</label>}
      {podmanAvailable && <label><input type="checkbox" checked={podman} disabled={busy}
        onChange={event => setPodman(event.target.checked)} /> Include Podman containers</label>}
      {kubernetesAvailable && <label><input type="checkbox" checked={kubernetes} disabled={busy}
        onChange={event => setKubernetes(event.target.checked)} /> Include Kubernetes resources</label>}
      {networkAvailable && <label><input type="checkbox" checked={network} disabled={busy}
        onChange={event => setNetwork(event.target.checked)} /> Include local interfaces and listeners</label>}
      {processesAvailable && <label><input type="checkbox" checked={processes} disabled={busy}
        onChange={event => setProcesses(event.target.checked)} /> Include process names and counts</label>}
      {httpAvailable && <label><input type="checkbox" checked={http} disabled={busy}
        onChange={event => setHttp(event.target.checked)} /> Identify saved, approved HTTP endpoints</label>}
      <button type="submit" disabled={busy || !target}>{busy ? 'Submitting…' : 'Start discovery'}</button>
    </form>}
    {!config && !error && <p role="status">Loading discovery configuration…</p>}
    {error && <p role="alert">{error}</p>}
    {config && <SavedRuns version={version} initialJob={jobId} heading="Discovery jobs" controls endpointTests={config.endpointTests} />}
  </main>;
}
