import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LifecycleOp, ManagedService, PingResult, TestConnectionResult } from '../../shared/types';
import { api } from './api';
import { Field, Modal, Spinner, ErrorBox } from './components/ui';
import type { MenuEntry } from './components/ContextMenu';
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
    const item = (id: ServiceAction, label: string, av: { ok: boolean; reason?: string } = { ok: true }, icon?: string): MenuEntry =>
      ({ id, label, icon, disabled: !av.ok, reason: av.reason, onSelect: () => run(id, s) });
    return [
      item('open-service', 'Open Service', { ok: true }, '↗'), item('open-terminal', 'Open Terminal', a.terminal, '>_'), item('view-details', 'View Details', { ok: true }, 'ⓘ'),
      'separator',
      item('ping', 'Ping', { ok: true }, '◉'), item('test-connection', 'Test Connection', a.testConnection, '⇄'),
      'separator',
      item('start', 'Start', a.start, '▶'), item('stop', 'Stop', a.stop, '■'), item('restart', 'Restart', a.restart, '↻'),
      'separator',
      item('enable', 'Enable on Boot', a.enable, '⏻'), item('disable', 'Disable on Boot', a.disable, '⏼'),
      'separator',
      item('logs', 'View Logs', a.logs, '☰'), item('copy-info', 'Copy Service Information', { ok: true }, '⧉'),
    ];
  }, [busy, run]);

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

const PING_TITLE: Record<PingResult['outcome'], [string, string]> = {
  success: ['Success', 'ok'], packet_loss: ['Packet loss', 'warn'], host_unreachable: ['Host unreachable', 'bad'],
  dns_failure: ['DNS resolution failure', 'bad'], error: ['Ping error', 'bad'],
};

function PingDialog({ service, onClose }: { service: ManagedService; onClose(): void }) {
  const { loading, data, error, rerun } = useAsync(() => api.services.ping(service.id));
  return (
    <Modal title={`Ping — ${service.vmName}`} onClose={onClose}
      footer={<><button className="btn" onClick={rerun} disabled={loading}>Ping again</button><button className="btn primary" onClick={onClose}>Close</button></>}>
      <p className="muted">ICMP reachability of the VM hosting <strong>{service.displayName}</strong>, measured from the control center (not an HTTP or SSH check).</p>
      {loading && <Spinner label={`Pinging ${service.vmHost}…`} />}
      {error && <ErrorBox>{error}</ErrorBox>}
      {data && (
        <>
          <div className={`result result-${PING_TITLE[data.outcome][1]}`}><strong>{PING_TITLE[data.outcome][0]}</strong><div>{data.message}</div></div>
          <dl className="kv">
            <dt>Destination</dt><dd>{data.target}{data.ip && data.ip !== data.target ? ` (${data.ip})` : ''}</dd>
            <dt>Packets sent</dt><dd>{data.transmitted}</dd>
            <dt>Packets received</dt><dd>{data.received}</dd>
            <dt>Packet loss</dt><dd>{data.lossPercent}%</dd>
            <dt>Min latency</dt><dd>{ms(data.minMs)}</dd>
            <dt>Avg latency</dt><dd>{ms(data.avgMs)}</dd>
            <dt>Max latency</dt><dd>{ms(data.maxMs)}</dd>
            <dt>Test duration</dt><dd>{(data.durationMs / 1000).toFixed(1)} s</dd>
            <dt>Method</dt><dd>{data.method === 'icmp' ? 'ICMP echo' : data.method === 'tcp' ? 'TCP connect (fallback)' : 'Simulated (demo VM)'}</dd>
          </dl>
        </>
      )}
    </Modal>
  );
}

const TEST_TITLE: Record<TestConnectionResult['outcome'], [string, string]> = {
  success: ['Reachable', 'ok'], http_error: ['Reachable, but HTTP error', 'warn'], no_url: ['No URL configured', 'bad'],
  refused: ['Connection refused', 'bad'], timeout: ['Timed out', 'bad'], dns_failure: ['DNS failure', 'bad'],
  tls_failure: ['TLS failure', 'bad'], error: ['Connection error', 'bad'],
};

function TestDialog({ service, onClose }: { service: ManagedService; onClose(): void }) {
  const { loading, data, error, rerun } = useAsync(() => api.services.testConnection(service.id));
  return (
    <Modal title={`Test Connection — ${service.displayName}`} onClose={onClose}
      footer={<><button className="btn" onClick={rerun} disabled={loading}>Test again</button><button className="btn primary" onClick={onClose}>Close</button></>}>
      <p className="muted">HTTP(S) request to the configured service endpoint. This is separate from ICMP ping and SSH.</p>
      {loading && <Spinner label={`Requesting ${service.serviceUrl ?? 'endpoint'}…`} />}
      {error && <ErrorBox>{error}</ErrorBox>}
      {data && (
        <>
          <div className={`result result-${TEST_TITLE[data.outcome][1]}`}><strong>{TEST_TITLE[data.outcome][0]}</strong><div>{data.message}</div></div>
          <dl className="kv">
            <dt>Endpoint</dt><dd className="mono">{data.endpoint ?? '—'}</dd>
            <dt>HTTP status</dt><dd>{data.statusCode ? `${data.statusCode} ${data.statusText ?? ''}` : '—'}</dd>
            <dt>Response time</dt><dd>{data.responseTimeMs !== undefined ? `${data.responseTimeMs.toFixed(0)} ms` : '—'}</dd>
            <dt>TLS</dt>
            <dd>{!data.tls.applicable ? 'Not applicable (plain HTTP)' : data.tls.valid ? `Valid${data.tls.protocol ? ` (${data.tls.protocol})` : ''}${data.tls.issuer ? `, issued by ${data.tls.issuer}` : ''}` : `Invalid — ${data.tls.error ?? 'unknown error'}`}</dd>
            <dt>Result</dt><dd>{TEST_TITLE[data.outcome][0]}</dd>
            <dt>Last tested</dt><dd>{fullTime(data.testedAt)}</dd>
          </dl>
        </>
      )}
    </Modal>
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

  return (
    <Modal title={`Configure URL — ${service.displayName}`} onClose={onClose}
      footer={<>
        {service.urlSource === 'service' && <button className="btn danger-ghost" onClick={() => save(true)} disabled={saving}>Clear</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={() => save()} disabled={saving || (mode === 'override' ? !override.trim() : !port && !path && !host)}>{thenOpen ? 'Save & Open' : 'Save'}</button>
      </>}>
      {!service.serviceUrl && <p className="notice">No URL is configured for <strong>{service.unitName}</strong> on {service.vmName}. VM Control Center never guesses a URL from a service name — set one below, or define a default for this service type in Settings.</p>}
      {service.urlError && <ErrorBox>Current configuration is invalid: {service.urlError}</ErrorBox>}
      <div className="seg" role="radiogroup" aria-label="URL mode">
        <button role="radio" aria-checked={mode === 'parts'} className={mode === 'parts' ? 'on' : ''} onClick={() => setMode('parts')}>Host / port / path</button>
        <button role="radio" aria-checked={mode === 'override'} className={mode === 'override' ? 'on' : ''} onClick={() => setMode('override')}>Full URL override</button>
      </div>
      {mode === 'override' ? (
        <Field label="URL" hint="Must be http:// or https://"><input value={override} onChange={(e) => setOverride(e.target.value)} placeholder="https://media.example.com:8920/web" autoFocus /></Field>
      ) : (
        <div className="grid2">
          <Field label="Protocol"><select value={protocol} onChange={(e) => setProtocol(e.target.value as 'http' | 'https')}><option>http</option><option>https</option></select></Field>
          <Field label="Port"><input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} placeholder="e.g. 8096" autoFocus /></Field>
          <Field label="Hostname or IP" hint={`Default: ${service.vmHost}`}><input value={host} onChange={(e) => setHost(e.target.value)} placeholder={service.vmHost} /></Field>
          <Field label="Path (optional)"><input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/admin" /></Field>
        </div>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </Modal>
  );
}
