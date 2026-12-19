import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { PingResult, VmInput, VmSummary } from '../../../shared/types';
import { api } from '../api';
import { STATUS_ORDER, ServiceTable, type Sort, type SortKey } from '../components/ServiceTable';
import { ErrorBox, Field, Modal, Spinner, VmDot } from '../components/ui';
import { useData } from '../store';
import { useTerminals } from '../terminals';
import { useToast } from '../toast';
import { ago, fullTime } from '../util';
import { groupServices, sortServices } from './Services';

export function VmsPage() {
  const { vms, loaded } = useData();
  const [adding, setAdding] = useState(false);
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Virtual Machines</h1><p className="muted">Hosts managed over SSH</p></div>
        <button className="btn primary" onClick={() => setAdding(true)}>+ Add VM</button>
      </div>
      {!loaded ? <Spinner /> : vms.length === 0 ? <div className="empty">No VMs configured. Add your first VM to start discovering services.</div> : (
        <div className="cards">
          {vms.map((v) => (
            <Link key={v.id} to={`/vms/${v.id}`} className="card vm-card">
              <div className="vm-card-head"><strong>{v.name}</strong><VmDot state={v.status.state} withLabel /></div>
              <div className="mono muted">{v.username}@{v.host}:{v.port}</div>
              <div className="vm-card-stats"><span>{v.serviceCount} services</span><span className="ok-text">{v.runningCount} running</span>{v.failedCount > 0 && <span className="bad-text">{v.failedCount} failed</span>}</div>
              {v.status.state === 'offline' && v.status.error && <div className="stale-note">{v.status.error}</div>}
            </Link>
          ))}
        </div>
      )}
      {adding && <VmForm onClose={() => setAdding(false)} />}
    </div>
  );
}

export function VmDetailPage() {
  const { id = '' } = useParams();
  const { vms, services, loaded } = useData();
  const nav = useNavigate();
  const toast = useToast();
  const terminals = useTerminals();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const [ping, setPing] = useState<PingResult | null>(null);
  const [sort, setSort] = useState<Sort>({ key: 'status', dir: 'asc' });
  const vm = vms.find((v) => v.id === id);
  if (!loaded) return <div className="page"><Spinner /></div>;
  if (!vm) return <div className="page"><p className="breadcrumb"><Link to="/vms">Virtual Machines</Link></p><ErrorBox>VM not found.</ErrorBox></div>;
  const mine = sortServices(services.filter((s) => s.vmId === vm.id), sort);
  const act = async (name: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(name);
    try { await fn(); toast.show('success', ok); } catch (e) { toast.show('error', `${name} failed`, (e as Error).message); } finally { setBusy(''); }
  };
  const onSort = (k: SortKey) => setSort((s) => ({ key: k, dir: s.key === k && s.dir === 'asc' ? 'desc' : 'asc' }));
  void STATUS_ORDER;
  return (
    <div className="page">
      <p className="breadcrumb"><Link to="/vms">Virtual Machines</Link> / {vm.name}</p>
      <header className="detail-head">
        <div>
          <h1>{vm.name} <VmDot state={vm.status.state} withLabel /></h1>
          {vm.description && <p className="muted">{vm.description}</p>}
          <dl className="inline-kv">
            <dt>SSH</dt><dd className="mono">{vm.username}@{vm.host}:{vm.port}</dd>
            <dt>Auth</dt><dd>{vm.authMethod}{vm.useSudo ? ' + sudo' : ''}</dd>
            <dt>Checked</dt><dd title={fullTime(vm.status.checkedAt)}>{ago(vm.status.checkedAt)}</dd>
            {vm.status.lastOnlineAt && vm.status.state === 'offline' && <><dt>Last online</dt><dd>{ago(vm.status.lastOnlineAt)}</dd></>}
          </dl>
          {vm.status.state === 'offline' && <div className="banner warn">Unreachable{vm.status.error ? `: ${vm.status.error}` : ''}. Services below show their last known state.</div>}
        </div>
        <div className="detail-actions">
          <button className="btn primary" disabled={vm.status.state !== 'online'} onClick={() => { terminals.open(vm.id); nav('/terminals'); }}>Open Terminal</button>
          <button className="btn" disabled={!!busy} onClick={() => act('Refresh', () => api.vms.refresh(vm.id), 'Services refreshed')}>{busy === 'Refresh' ? 'Refreshing…' : '↻ Refresh'}</button>
          <button className="btn" disabled={!!busy} onClick={() => act('Ping', async () => setPing(await api.vms.ping(vm.id)), 'Ping complete')}>Ping</button>
          <button className="btn" disabled={!!busy} onClick={() => act('SSH test', () => api.vms.check(vm.id), 'SSH check done')}>Test SSH</button>
          <button className="btn" onClick={() => setEditing(true)}>Edit</button>
          <button className="btn danger-ghost" onClick={async () => { if (confirm(`Remove ${vm.name}? Its service inventory and saved service settings will be deleted.`)) { await api.vms.remove(vm.id); nav('/vms'); } }}>Remove</button>
        </div>
      </header>
      {ping && (
        <div className={`banner ${ping.outcome === 'success' ? 'ok' : 'warn'}`}>
          <strong>Ping {ping.target}{ping.ip && ping.ip !== ping.target ? ` (${ping.ip})` : ''}:</strong> {ping.message} {ping.received}/{ping.transmitted} received{ping.avgMs !== undefined ? `, avg ${ping.avgMs} ms` : ''}.
          <button className="link" onClick={() => setPing(null)}>dismiss</button>
        </div>
      )}
      <h2>Services ({mine.length})</h2>
      {mine.length === 0 ? <div className="empty">No services discovered on this VM yet.</div> : <ServiceTable groups={groupServices(mine, 'none')} sort={sort} onSort={onSort} compact={false} showVm={false} />}
      {editing && <VmForm vm={vm} onClose={() => setEditing(false)} />}
    </div>
  );
}

function VmForm({ vm, onClose }: { vm?: VmSummary; onClose(): void }) {
  const nav = useNavigate();
  const [f, setF] = useState<VmInput>({
    name: vm?.name ?? '', host: vm?.host ?? '', port: vm?.port ?? 22, username: vm?.username ?? '', authMethod: vm?.authMethod ?? 'key',
    privateKeyPath: vm?.privateKeyPath ?? '~/.ssh/id_ed25519', useSudo: vm?.useSudo ?? false, serviceHost: vm?.serviceHost ?? '', description: vm?.description ?? '',
  });
  const [secret, setSecret] = useState('');
  const [err, setErr] = useState<string>();
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof VmInput>(k: K, v: VmInput[K]) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    setSaving(true); setErr(undefined);
    const body: VmInput = { ...f, serviceHost: f.serviceHost || undefined, description: f.description || undefined };
    if (f.authMethod === 'password' && secret) body.password = secret;
    if (f.authMethod === 'key' && secret) body.passphrase = secret;
    try {
      if (vm) await api.vms.update(vm.id, body); else { const c = await api.vms.create(body); nav(`/vms/${c.id}`); }
      onClose();
    } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };
  return (
    <Modal title={vm ? `Edit ${vm.name}` : 'Add VM'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={saving || !f.name || !f.host || !f.username}>{saving ? 'Saving…' : 'Save'}</button></>}>
      <div className="grid2">
        <Field label="Display name"><input value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus /></Field>
        <Field label="Hostname or IP"><input value={f.host} onChange={(e) => set('host', e.target.value)} /></Field>
        <Field label="SSH port"><input inputMode="numeric" value={f.port} onChange={(e) => set('port', Number(e.target.value.replace(/\D/g, '')) || 22)} /></Field>
        <Field label="Username"><input value={f.username} onChange={(e) => set('username', e.target.value)} /></Field>
        <Field label="Authentication">
          <select value={f.authMethod} onChange={(e) => set('authMethod', e.target.value as VmInput['authMethod'])}><option value="key">Private key</option><option value="password">Password</option><option value="agent">SSH agent</option></select>
        </Field>
        {f.authMethod === 'key' && <Field label="Private key path (on the control center)"><input value={f.privateKeyPath ?? ''} onChange={(e) => set('privateKeyPath', e.target.value)} /></Field>}
        {f.authMethod !== 'agent' && <Field label={f.authMethod === 'key' ? 'Key passphrase (optional)' : 'Password'} hint={vm ? 'Leave blank to keep the stored value' : undefined}><input type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} /></Field>}
        <Field label="Service host (optional)" hint="Hostname used in service URLs; defaults to the SSH host"><input value={f.serviceHost ?? ''} onChange={(e) => set('serviceHost', e.target.value)} /></Field>
      </div>
      <Field label="Description"><input value={f.description ?? ''} onChange={(e) => set('description', e.target.value)} /></Field>
      <label className="check"><input type="checkbox" checked={!!f.useSudo} onChange={(e) => set('useSudo', e.target.checked)} /> Use <code>sudo -n</code> for start/stop/restart/enable/disable and journal access</label>
      <p className="muted">Credentials are stored on the control center host only and are never sent back to the browser. Host keys are pinned on first connection.</p>
      {err && <ErrorBox>{err}</ErrorBox>}
    </Modal>
  );
}
