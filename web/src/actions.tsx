import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { BusyIndicator, Button, DescriptionList, Dialog, Input, MessageStrip, NumberInput, SegmentedButton, Select, type MenuEntry, type Tone } from '@enterprise-ui/react';
import type { LifecycleOp, ManagedService, PingResult, TestConnectionResult } from '../../shared/types';
import { api } from './api';
import { ErrorBox } from './components/ui';
import { useData } from './store';
import { useTerminals } from './terminals';
import { useToast } from './toast';
import { copyText, fullTime, serviceHref, statusOf } from './util';

export type ServiceAction =
  | 'open-service' | 'open-terminal' | 'view-details' | 'ping' | 'test-connection'
  | LifecycleOp | 'logs' | 'copy-info' | 'configure-url';

interface ActionsApi {
  run(action: ServiceAction, service: ManagedService): void;
  menuFor(service: ManagedService): MenuEntry[];
}
const Ctx = createContext<ActionsApi>(null as never);
export const useServiceActions = () => useContext(Ctx);

const OP_LABEL: Record<LifecycleOp, [string, string]> = {
  start: ['Starting', 'started'], stop: ['Stopping', 'stopped'], restart: ['Restarting', 'restarted'],
  enable: ['Enabling on boot', 'enabled on boot'], disable: ['Disabling on boot', 'disabled on boot'],
};
const TOGGLABLE = new Set(['enabled', 'disabled', 'enabled-runtime']);

/** Which menu items are enabled for the service's current state and its VM's availability. */
export function availability(s: ManagedService, busy: boolean) {
  const vmUp = s.vmState === 'online';
  const gone = !s.available;
  const remote = (extra: boolean, why: string): { ok: boolean; reason?: string } => {
    if (busy) return { ok: false, reason: 'Another operation is in progress' };
    if (!vmUp) return { ok: false, reason: `${s.vmName} is unreachable` };
    if (gone) return { ok: false, reason: 'Service no longer exists on this VM' };
    return extra ? { ok: true } : { ok: false, reason: why };
  };
  const st = s.activeState;
  const running = st === 'active' || st === 'activating' || st === 'reloading';
  return {
    terminal: vmUp ? { ok: true } : { ok: false, reason: `${s.vmName} is unreachable` },
    testConnection: s.serviceUrl ? { ok: true } : { ok: false, reason: 'No service URL configured' },
    start: remote(!running, 'Service is already running'),
    stop: remote(running, 'Service is not running'),
    restart: remote(st === 'active' || st === 'failed', st === 'inactive' ? 'Service is stopped — use Start' : 'Service is not running'),
    enable: remote(s.enabledState === 'disabled' || s.enabledState === 'enabled-runtime', TOGGLABLE.has(s.enabledState) ? 'Already enabled on boot' : `Cannot change boot state of a "${s.enabledState}" unit`),
    disable: remote(s.enabledState === 'enabled' || s.enabledState === 'enabled-runtime', TOGGLABLE.has(s.enabledState) ? 'Already disabled on boot' : `Cannot change boot state of a "${s.enabledState}" unit`),
    logs: remote(true, ''),
  };
}

export function ServiceActionsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const toast = useToast();
  const terminals = useTerminals();
  const { busy, setBusy, patchService, services } = useData();
  const [dialog, setDialog] = useState<
    | { kind: 'ping'; service: ManagedService }
    | { kind: 'test'; service: ManagedService }
    | { kind: 'url'; service: ManagedService; thenOpen: boolean }
    | null
  >(null);

  const lifecycle = useCallback(async (op: LifecycleOp, s: ManagedService) => {
    const [ing, ed] = OP_LABEL[op];
    const tid = toast.show('progress', `${ing} ${s.unitName} on ${s.vmName}…`);
    setBusy(s.id, true);
    try {
      const r = await api.services.op(s.id, op);
      patchService(r.service); // reflect real systemd state immediately
      const now = statusOf(r.service).label.toLowerCase();
      if (r.ok) toast.show('success', `${s.displayName} ${ed}`, `systemd reports: ${r.service.activeState} (${r.service.subState}), ${r.service.enabledState}. ${now}.`, tid);
      else toast.show('error', `Could not ${op} ${s.displayName}`, `${r.stderr || r.stdout || `exit code ${r.exitCode}`} — current state: ${r.service.activeState} (${r.service.subState})`, tid);
    } catch (e) {
      toast.show('error', `Could not ${op} ${s.displayName}`, (e as Error).message, tid);
    } finally {
      setBusy(s.id, false);
    }
  }, [toast, setBusy, patchService]);

  const run = useCallback((action: ServiceAction, s: ManagedService) => {
    switch (action) {
      case 'open-service':
        if (s.serviceUrl) window.open(s.serviceUrl, '_blank', 'noopener,noreferrer');
        else setDialog({ kind: 'url', service: s, thenOpen: true });
        break;
      case 'configure-url': setDialog({ kind: 'url', service: s, thenOpen: false }); break;
      case 'open-terminal': terminals.open(s.vmId); navigate('/terminals'); break;
      case 'view-details': navigate(serviceHref(s.id)); break;
      case 'logs': navigate(serviceHref(s.id, 'logs')); break;
      case 'ping': setDialog({ kind: 'ping', service: s }); break;
      case 'test-connection': setDialog({ kind: 'test', service: s }); break;
      case 'copy-info': {
        const text = [
          `Service: ${s.displayName}`, `Unit: ${s.unitName}`, `Description: ${s.description}`, `VM: ${s.vmName} (${s.vmHost})`,
          `State: ${s.activeState} (${s.subState})`, `Enabled: ${s.enabledState}`, `URL: ${s.serviceUrl ?? '(not configured)'}`,
          `Last discovered: ${s.lastSeenAt}`,
        ].join('\n');
        void copyText(text).then((ok) => toast.show(ok ? 'success' : 'error', ok ? 'Service information copied' : 'Could not copy to clipboard'));
        break;
      }
      default: void lifecycle(action, s);
    }
  }, [navigate, terminals, toast, lifecycle]);

  const menuFor = useCallback((s: ManagedService): MenuEntry[] => {
    const a = availability(s, busy.has(s.id));
    const item = (id: ServiceAction, label: string, icon: string, av: { ok: boolean; reason?: string } = { ok: true }): MenuEntry =>
      ({ id, label, icon, disabled: !av.ok, description: av.ok ? undefined : av.reason });
    const sep: MenuEntry = { type: 'separator' };
    return [
      item('open-service', 'Open Service', 'action'), item('open-terminal', 'Open Terminal', 'command-line-interfaces', a.terminal), item('view-details', 'View Details', 'inspect'),
      sep,
      item('ping', 'Ping', 'connected'), item('test-connection', 'Test Connection', 'internet-browser', a.testConnection),
      { ...sep, id: 'sep-2' },
      item('start', 'Start', 'play', a.start), item('stop', 'Stop', 'stop', a.stop), item('restart', 'Restart', 'restart', a.restart),
      { ...sep, id: 'sep-3' },
      item('enable', 'Enable on Boot', 'accept', a.enable), item('disable', 'Disable on Boot', 'decline', a.disable),
      { ...sep, id: 'sep-4' },
      item('logs', 'View Logs', 'log', a.logs), item('copy-info', 'Copy Service Information', 'copy'),
    ];
  }, [busy]);

  const current = dialog && (services.find((x) => x.id === dialog.service.id) ?? dialog.service);

  return (
    <Ctx.Provider value={{ run, menuFor }}>
      {children}
      {dialog?.kind === 'ping' && current && <PingDialog service={current} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'test' && current && <TestDialog service={current} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'url' && current && (
        <UrlDialog service={current} thenOpen={dialog.thenOpen} onClose={() => setDialog(null)} />
      )}
    </Ctx.Provider>
  );
}

// ───────────── dialogs ─────────────

function useAsync<T>(fn: () => Promise<T>) {
  const [state, setState] = useState<{ loading: boolean; data?: T; error?: string }>({ loading: true });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    fn().then((data) => live && setState({ loading: false, data }), (e) => live && setState({ loading: false, error: (e as Error).message }));
    return () => { live = false; };
  }, [n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, rerun: () => setN((x) => x + 1) };
}

const ms = (v?: number) => (v === undefined ? '—' : `${v.toFixed(2)} ms`);

const PING_TITLE: Record<PingResult['outcome'], [string, Tone]> = {
  success: ['Success', 'success'], packet_loss: ['Packet loss', 'warning'], host_unreachable: ['Host unreachable', 'error'],
  dns_failure: ['DNS resolution failure', 'error'], error: ['Ping error', 'error'],
};

function PingDialog({ service, onClose }: { service: ManagedService; onClose(): void }) {
  const { loading, data, error, rerun } = useAsync(() => api.services.ping(service.id));
  return (
    <Dialog open onClose={onClose} title={`Ping — ${service.vmName}`}
      footer={<><Button variant="secondary" onClick={rerun} disabled={loading}>Ping again</Button><Button onClick={onClose}>Close</Button></>}>
      <p className="muted">ICMP reachability of the VM hosting <strong>{service.displayName}</strong>, measured from the control center (not an HTTP or SSH check).</p>
      {loading && <BusyIndicator text={`Pinging ${service.vmHost}…`} />}
      {error && <ErrorBox>{error}</ErrorBox>}
      {data && (
        <>
          <MessageStrip tone={PING_TITLE[data.outcome][1]} title={PING_TITLE[data.outcome][0]} hideIcon={false}>{data.message}</MessageStrip>
          <DescriptionList layout="inline" columns={1} items={[
            { term: 'Destination', description: `${data.target}${data.ip && data.ip !== data.target ? ` (${data.ip})` : ''}` },
            { term: 'Packets sent', description: data.transmitted }, { term: 'Packets received', description: data.received },
            { term: 'Packet loss', description: `${data.lossPercent}%` },
            { term: 'Min latency', description: ms(data.minMs) }, { term: 'Avg latency', description: ms(data.avgMs) }, { term: 'Max latency', description: ms(data.maxMs) },
            { term: 'Test duration', description: `${(data.durationMs / 1000).toFixed(1)} s` },
            { term: 'Method', description: data.method === 'icmp' ? 'ICMP echo' : data.method === 'tcp' ? 'TCP connect (fallback)' : 'Simulated (demo VM)' },
          ]} />
        </>
      )}
    </Dialog>
  );
}

const TEST_TITLE: Record<TestConnectionResult['outcome'], [string, Tone]> = {
  success: ['Reachable', 'success'], http_error: ['Reachable, but HTTP error', 'warning'], no_url: ['No URL configured', 'error'],
  refused: ['Connection refused', 'error'], timeout: ['Timed out', 'error'], dns_failure: ['DNS failure', 'error'],
  tls_failure: ['TLS failure', 'error'], error: ['Connection error', 'error'],
};

function TestDialog({ service, onClose }: { service: ManagedService; onClose(): void }) {
  const { loading, data, error, rerun } = useAsync(() => api.services.testConnection(service.id));
  return (
    <Dialog open onClose={onClose} title={`Test Connection — ${service.displayName}`}
      footer={<><Button variant="secondary" onClick={rerun} disabled={loading}>Test again</Button><Button onClick={onClose}>Close</Button></>}>
      <p className="muted">HTTP(S) request to the configured service endpoint. This is separate from ICMP ping and SSH.</p>
      {loading && <BusyIndicator text={`Requesting ${service.serviceUrl ?? 'endpoint'}…`} />}
      {error && <ErrorBox>{error}</ErrorBox>}
      {data && (
        <>
          <MessageStrip tone={TEST_TITLE[data.outcome][1]} title={TEST_TITLE[data.outcome][0]}>{data.message}</MessageStrip>
          <DescriptionList layout="inline" columns={1} items={[
            { term: 'Endpoint', description: <span className="mono">{data.endpoint ?? '—'}</span> },
            { term: 'HTTP status', description: data.statusCode ? `${data.statusCode} ${data.statusText ?? ''}` : '—' },
            { term: 'Response time', description: data.responseTimeMs !== undefined ? `${data.responseTimeMs.toFixed(0)} ms` : '—' },
            { term: 'TLS', description: !data.tls.applicable ? 'Not applicable (plain HTTP)' : data.tls.valid ? `Valid${data.tls.protocol ? ` (${data.tls.protocol})` : ''}${data.tls.issuer ? `, issued by ${data.tls.issuer}` : ''}` : `Invalid — ${data.tls.error ?? 'unknown error'}` },
            { term: 'Result', description: TEST_TITLE[data.outcome][0] },
            { term: 'Last tested', description: fullTime(data.testedAt) },
          ]} />
        </>
      )}
    </Dialog>
  );
}

function UrlDialog({ service, thenOpen, onClose }: { service: ManagedService; thenOpen: boolean; onClose(): void }) {
  const toast = useToast();
  const { patchService } = useData();
  const u = service.urlSource === 'service' ? service.urlConfig : undefined;
  const [mode, setMode] = useState<'parts' | 'override'>(u?.urlOverride ? 'override' : 'parts');
  const [override, setOverride] = useState(u?.urlOverride ?? '');
  const [protocol, setProtocol] = useState<'http' | 'https'>(u?.protocol ?? 'http');
  const [host, setHost] = useState(u?.host ?? '');
  const [port, setPort] = useState(u?.port ? String(u.port) : '');
  const [path, setPath] = useState(u?.path ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const save = async (clear = false) => {
    setSaving(true);
    setError(undefined);
    try {
      const url = clear ? null : mode === 'override' ? { urlOverride: override } : { protocol, host, port: port ? Number(port) : undefined, path };
      const updated = await api.services.config(service.id, { url });
      patchService(updated);
      onClose();
      if (thenOpen && updated.serviceUrl) window.open(updated.serviceUrl, '_blank', 'noopener,noreferrer');
      else toast.show('success', clear ? 'Service URL cleared' : 'Service URL saved', updated.serviceUrl);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const canSave = mode === 'override' ? !!override.trim() : !!port || !!path || !!host.trim();

  return (
    <Dialog open onClose={onClose} title={`Configure URL — ${service.displayName}`}
      footer={<>
        {service.urlSource === 'service' && <Button variant="tertiary" onClick={() => save(true)} disabled={saving}>Clear</Button>}
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => save()} loading={saving} disabled={!canSave}>{thenOpen ? 'Save & Open' : 'Save'}</Button>
      </>}>
      {!service.serviceUrl && <MessageStrip tone="information">No URL is configured for <strong>{service.unitName}</strong> on {service.vmName}. VM Control Center never guesses a URL from a service name — set one below, or define a default for this service type in Settings.</MessageStrip>}
      {service.urlError && <ErrorBox>Current configuration is invalid: {service.urlError}</ErrorBox>}
      <div className="form-stack">
        <SegmentedButton aria-label="URL mode" value={[mode]} onChange={(v) => v[0] && setMode(v[0] as 'parts' | 'override')}
          items={[{ value: 'parts', label: 'Host / port / path' }, { value: 'override', label: 'Full URL override' }]} />
        {mode === 'override' ? (
          <Input label="URL" description="Must be http:// or https://" value={override} onChange={(e) => setOverride(e.target.value)} placeholder="https://media.example.com:8920/web" autoFocus />
        ) : (
          <div className="grid2">
            <Select label="Protocol" value={protocol} onChange={(v) => setProtocol((v ?? 'http') as 'http' | 'https')} options={[{ value: 'http', label: 'http' }, { value: 'https', label: 'https' }]} />
            <Input label="Port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="e.g. 8096" />
            <Input label="Hostname or IP" description={`Default: ${service.vmHost}`} value={host} onChange={(e) => setHost(e.target.value)} placeholder={service.vmHost} />
            <Input label="Path (optional)" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/admin" />
          </div>
        )}
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
    </Dialog>
  );
}
