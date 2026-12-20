import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertDialog, Button, Card, Checkbox, DescriptionList, Dialog, EmptyState, Input, MessageStrip, Page, PasswordInput, Select,
} from '@enterprise-ui/react';
import type { PingResult, VmInput, VmSummary } from '../../../shared/types';
import { api } from '../api';
import { ServiceTable } from '../components/ServiceTable';
import { ErrorBox, Loading, VmState } from '../components/ui';
import { useData } from '../store';
import { useTerminals } from '../terminals';
import { useToast } from '../toast';
import { ago, fullTime } from '../util';
import { groupServices } from './Services';
import type { SortState } from '@enterprise-ui/react';

export function VmsPage() {
  const { vms, loaded } = useData();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  return (
    <Page title="Virtual Machines" subtitle="Hosts managed over SSH" actions={<Button icon="add" onClick={() => setAdding(true)}>Add VM</Button>}>
      {!loaded ? <Loading /> : vms.length === 0 ? (
        <EmptyState title="No VMs configured" description="Add your first VM to start discovering services." actions={<Button onClick={() => setAdding(true)}>Add VM</Button>} />
      ) : (
        <div className="cards">
          {vms.map((v) => (
            <Card key={v.id} title={v.name} subtitle={<span className="mono">{v.username}@{v.host}:{v.port}</span>} headerActions={<VmState state={v.status.state} />} onClick={() => navigate(`/vms/${v.id}`)} aria-label={`${v.name}, ${v.status.state}`}>
              <div className="vm-card-stats"><span>{v.serviceCount} services</span><span>{v.runningCount} running</span>{v.failedCount > 0 && <strong>{v.failedCount} failed</strong>}</div>
              {v.status.state === 'offline' && v.status.error && <div className="stale-note">{v.status.error}</div>}
            </Card>
          ))}
        </div>
      )}
      {adding && <VmForm onClose={() => setAdding(false)} />}
    </Page>
  );
}

export function VmDetailPage() {
  const { id = '' } = useParams();
  const { vms, services, loaded } = useData();
  const navigate = useNavigate();
  const toast = useToast();
  const terminals = useTerminals();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState('');
  const [ping, setPing] = useState<PingResult | null>(null);
  const [sort, setSort] = useState<SortState | null>({ columnId: 'status', direction: 'ascending' });
  const vm = vms.find((v) => v.id === id);
  if (!loaded) return <Page title="Virtual machine"><Loading /></Page>;
  if (!vm) return <Page title="VM not found" breadcrumbs={[{ label: 'Virtual Machines', href: '/vms', onClick: (e) => { e.preventDefault(); navigate('/vms'); } }]}><ErrorBox>VM not found.</ErrorBox></Page>;
  const mine = services.filter((s) => s.vmId === vm.id);
  const act = async (name: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(name);
    try { await fn(); toast.show('success', ok); } catch (e) { toast.show('error', `${name} failed`, (e as Error).message); } finally { setBusy(''); }
  };
  return (
    <Page
      title={vm.name}
      titleAddon={<VmState state={vm.status.state} />}
      subtitle={vm.description}
      breadcrumbs={[{ label: 'Virtual Machines', href: '/vms', onClick: (e) => { e.preventDefault(); navigate('/vms'); } }, { label: vm.name }]}
      actions={
        <>
          <Button disabled={vm.status.state !== 'online'} onClick={() => { terminals.open(vm.id); navigate('/terminals'); }}>Open Terminal</Button>
          <Button variant="secondary" icon="refresh" disabled={!!busy} loading={busy === 'Refresh'} onClick={() => act('Refresh', () => api.vms.refresh(vm.id), 'Services refreshed')}>Refresh</Button>
          <Button variant="secondary" disabled={!!busy} loading={busy === 'Ping'} onClick={() => act('Ping', async () => setPing(await api.vms.ping(vm.id)), 'Ping complete')}>Ping</Button>
          <Button variant="secondary" disabled={!!busy} loading={busy === 'SSH test'} onClick={() => act('SSH test', () => api.vms.check(vm.id), 'SSH check done')}>Test SSH</Button>
          <Button variant="secondary" onClick={() => setEditing(true)}>Edit</Button>
          <Button variant="destructive" onClick={() => setRemoving(true)}>Remove</Button>
        </>
      }
      headerContent={
        <>
          <DescriptionList layout="inline" columns={1} items={[
            { term: 'SSH', description: <span className="mono">{vm.username}@{vm.host}:{vm.port}</span> },
            { term: 'Auth', description: `${vm.authMethod}${vm.useSudo ? ' + sudo' : ''}` },
            { term: 'Checked', description: <span title={fullTime(vm.status.checkedAt)}>{ago(vm.status.checkedAt)}</span> },
            ...(vm.status.lastOnlineAt && vm.status.state === 'offline' ? [{ term: 'Last online', description: ago(vm.status.lastOnlineAt) }] : []),
          ]} />
          {vm.status.state === 'offline' && <MessageStrip tone="warning">Unreachable{vm.status.error ? `: ${vm.status.error}` : ''}. Services below show their last known state.</MessageStrip>}
        </>
      }
    >
      {ping && <MessageStrip tone={ping.outcome === 'success' ? 'success' : 'warning'} dismissible onDismiss={() => setPing(null)} title={`Ping ${ping.target}${ping.ip && ping.ip !== ping.target ? ` (${ping.ip})` : ''}`}>
        {ping.message} {ping.received}/{ping.transmitted} received{ping.avgMs !== undefined ? `, avg ${ping.avgMs} ms` : ''}.
      </MessageStrip>}
      <h2 className="section-title">Services ({mine.length})</h2>
      {mine.length === 0
        ? <EmptyState size="sm" title="No services discovered on this VM yet" />
        : <ServiceTable groups={groupServices(mine, 'none')} sort={sort} onSortChange={setSort} compact={false} showVm={false} />}
      {editing && <VmForm vm={vm} onClose={() => setEditing(false)} />}
      <AlertDialog open={removing} onCancel={() => setRemoving(false)} title={`Remove ${vm.name}?`} confirmLabel="Remove" tone="error"
        onConfirm={async () => { await api.vms.remove(vm.id); navigate('/vms'); }}>
        Its service inventory and saved service settings will be deleted. The VM itself is not touched.
      </AlertDialog>
    </Page>
  );
}

export function VmForm({ vm, onClose, defaults, onCreated }: {
  vm?: VmSummary;
  onClose(): void;
  defaults?: Partial<VmInput>;
  onCreated?: (created: VmSummary) => void;
}) {
  const navigate = useNavigate();
  const [f, setF] = useState<VmInput>({
    id: vm?.id ?? defaults?.id,
    name: vm?.name ?? defaults?.name ?? '', host: vm?.host ?? defaults?.host ?? '', port: vm?.port ?? defaults?.port ?? 22,
    username: vm?.username ?? defaults?.username ?? '', authMethod: vm?.authMethod ?? defaults?.authMethod ?? 'key',
    privateKeyPath: vm?.privateKeyPath ?? defaults?.privateKeyPath ?? '~/.ssh/id_ed25519', useSudo: vm?.useSudo ?? defaults?.useSudo ?? false,
    serviceHost: vm?.serviceHost ?? defaults?.serviceHost ?? '', description: vm?.description ?? defaults?.description ?? '',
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
      if (vm) await api.vms.update(vm.id, body);
      else {
        const created = await api.vms.create(body);
        if (onCreated) onCreated(created);
        else navigate(`/vms/${created.id}`);
      }
      onClose();
    } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };
  return (
    <Dialog open onClose={onClose} title={vm ? `Edit ${vm.name}` : 'Add VM'} size="lg"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} loading={saving} disabled={!f.name || !f.host || !f.username}>Save</Button></>}>
      <div className="form-stack">
        <div className="grid2">
          <Input label="Display name" required value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus />
          <Input label="Hostname or IP" required value={f.host} onChange={(e) => set('host', e.target.value)} />
          <Input label="SSH port" inputMode="numeric" value={String(f.port ?? 22)} onChange={(e) => set('port', Number(e.target.value.replace(/\D/g, '')) || 22)} />
          <Input label="Username" required value={f.username} onChange={(e) => set('username', e.target.value)} />
          <Select label="Authentication" value={f.authMethod ?? 'key'} onChange={(v) => set('authMethod', (v ?? 'key') as VmInput['authMethod'])} options={[{ value: 'key', label: 'Private key' }, { value: 'password', label: 'Password' }, { value: 'agent', label: 'SSH agent' }]} />
          {f.authMethod === 'key' && <Input label="Private key path (on the control center)" value={f.privateKeyPath ?? ''} onChange={(e) => set('privateKeyPath', e.target.value)} />}
          {f.authMethod !== 'agent' && <PasswordInput label={f.authMethod === 'key' ? 'Key passphrase (optional)' : 'Password'} description={vm ? 'Leave blank to keep the stored value' : undefined} autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} />}
          <Input label="Service host (optional)" description="Hostname used in service URLs; defaults to the SSH host" value={f.serviceHost ?? ''} onChange={(e) => set('serviceHost', e.target.value)} />
        </div>
        <Input label="Description" value={f.description ?? ''} onChange={(e) => set('description', e.target.value)} />
        <Checkbox label="Use sudo -n" description="For start/stop/restart/enable/disable and journal access" checked={!!f.useSudo} onChange={(c) => set('useSudo', c)} />
        <p className="muted">Credentials are stored on the control center host only and are never sent back to the browser. Host keys are pinned on first connection.</p>
        {err && <ErrorBox>{err}</ErrorBox>}
      </div>
    </Dialog>
  );
}
