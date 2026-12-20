import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertDialog, Button, Card, Checkbox, DescriptionList, Dialog, EmptyState, Icon, Input, MessageStrip, MetricCard, Page, PasswordInput, Select,
} from '@enterprise-ui/react';
import type { CredentialInput, CredentialSummary, PingResult, VmInput, VmSummary } from '../../../shared/types';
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
  const online = vms.filter((v) => v.status.state === 'online').length;
  const totalServices = vms.reduce((count, vm) => count + vm.serviceCount, 0);
  return (
    <Page title="Virtual machines" subtitle="Your SSH-connected hosts and the services running on them." actions={<>
      <Button variant="secondary" icon="cloud" onClick={() => navigate('/proxmox')}>Import from Proxmox</Button>
      <Button icon="add" onClick={() => setAdding(true)}>Add manually</Button>
    </>}>
      <div className="resource-intro">
        <div className="resource-intro-icon"><Icon name="it-host" size="2xl" /></div>
        <div><p className="eyebrow">HOST INVENTORY</p><h2>Manage access. Discover what runs.</h2><p>Import a Proxmox guest to prefill its name and detected address, then add the SSH username and authentication that VMCC needs to inspect it.</p></div>
        <div className="resource-intro-actions"><Button variant="tertiary" icon="sys-enter-2" onClick={() => setAdding(true)}>Manual setup</Button></div>
      </div>
      {loaded && vms.length > 0 && <div className="stats resource-stats">
        <MetricCard title="Registered hosts" value={vms.length} />
        <MetricCard title="Reachable now" value={online} tone={online ? 'success' : undefined} />
        <MetricCard title="Discovered services" value={totalServices} />
      </div>}
      {!loaded ? <Loading /> : vms.length === 0 ? (
        <div className="empty-workflow">
          <div className="empty-workflow-icon"><Icon name="it-host" size="2xl" /></div>
          <div><p className="eyebrow">NO HOSTS REGISTERED</p><h2>Start by importing a Proxmox guest</h2><p>VMCC can retrieve the guest's name, VM ID, node, and IP address when Proxmox or the guest agent reports it. You provide the SSH account and credentials; if no address is reported, enter one yourself.</p>
            <div className="overview-hero-actions"><Button icon="cloud" onClick={() => navigate('/proxmox')}>Connect Proxmox</Button><Button variant="secondary" icon="add" onClick={() => setAdding(true)}>Add manually</Button></div>
          </div>
        </div>
      ) : (
        <div className="cards vm-cards">
          {vms.map((v) => (
            <Card key={v.id} avatar={<div className="vm-avatar"><Icon name="it-host" size="lg" /></div>} title={v.name} subtitle={<span className="mono">{v.username}@{v.host}:{v.port}</span>} headerActions={<VmState state={v.status.state} />} onClick={() => navigate(`/vms/${v.id}`)} aria-label={`${v.name}, ${v.status.state}`}>
              <div className="vm-card-stats"><span><Icon name="process" size="sm" /> {v.serviceCount} services</span><span><Icon name="status-positive" size="sm" /> {v.runningCount} running</span>{v.failedCount > 0 && <strong><Icon name="alert" size="sm" /> {v.failedCount} failed</strong>}</div>
              {v.description && <p className="vm-description">{v.description}</p>}
              {v.status.state === 'offline' && v.status.error && <div className="stale-note"><Icon name="alert" size="sm" /> {v.status.error}</div>}
              <div className="vm-card-link">Open host details <Icon name="arrow-right" size="sm" /></div>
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

export function VmForm({ vm, onClose, defaults, onCreated, discoveredHosts = [], importNotice }: {
  vm?: VmSummary;
  onClose(): void;
  defaults?: Partial<VmInput>;
  onCreated?: (created: VmSummary) => void;
  discoveredHosts?: string[];
  importNotice?: string;
}) {
  const navigate = useNavigate();
  const [f, setF] = useState<VmInput>({
    id: vm?.id ?? defaults?.id,
    credentialId: vm?.credentialId ?? defaults?.credentialId,
    name: vm?.name ?? defaults?.name ?? '', host: vm?.host ?? defaults?.host ?? '', port: vm?.port ?? defaults?.port ?? 22,
    username: vm?.username ?? defaults?.username ?? '', authMethod: vm?.authMethod ?? defaults?.authMethod ?? 'key',
    privateKeyPath: vm?.privateKeyPath ?? defaults?.privateKeyPath ?? '~/.ssh/id_ed25519', useSudo: vm?.useSudo ?? defaults?.useSudo ?? false,
    serviceHost: vm?.serviceHost ?? defaults?.serviceHost ?? '', description: vm?.description ?? defaults?.description ?? '',
  });
  const [credentials, setCredentials] = useState<CredentialSummary[]>([]);
  const [credentialError, setCredentialError] = useState('');
  const [addingCredential, setAddingCredential] = useState(false);
  const [err, setErr] = useState<string>();
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof VmInput>(k: K, v: VmInput[K]) => setF((p) => ({ ...p, [k]: v }));
  useEffect(() => {
    let active = true;
    api.credentials.list().then(list => { if (active) setCredentials(list); }).catch(error => { if (active) setCredentialError((error as Error).message); });
    return () => { active = false; };
  }, []);
  const selectedCredential = credentials.find(credential => credential.id === f.credentialId);
  const chooseCredential = (id: string) => {
    const selected = credentials.find(credential => credential.id === id);
    setF(current => ({
      ...current, credentialId: id || undefined,
      ...(selected ? { username: selected.username, authMethod: selected.authMethod, privateKeyPath: selected.privateKeyPath, password: undefined, passphrase: undefined } : {}),
    }));
  };
  const save = async () => {
    setSaving(true); setErr(undefined);
    const body: VmInput = { ...f, credentialId: f.credentialId || undefined, serviceHost: f.serviceHost || undefined, description: f.description || undefined };
    delete body.password;
    delete body.passphrase;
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
  const onCredentialCreated = (credential: CredentialSummary) => {
    setCredentials(current => [...current, credential].sort((a, b) => a.name.localeCompare(b.name)));
    setF(current => ({ ...current, credentialId: credential.id, username: credential.username, authMethod: credential.authMethod, privateKeyPath: credential.privateKeyPath }));
    setAddingCredential(false);
  };
  const canKeepLegacy = !!vm && !vm.credentialId;
  return (
    <Dialog open onClose={onClose} title={vm ? `Edit ${vm.name}` : 'Add VM'} size="lg"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} loading={saving} disabled={!f.name || !f.host || !f.username || (!f.credentialId && !canKeepLegacy)}>Save VM</Button></>}>
      <div className="form-stack">
        {!vm && importNotice && <MessageStrip tone={discoveredHosts.length ? 'success' : 'information'} title={discoveredHosts.length ? 'Guest details retrieved' : 'Enter the guest address'}>
          {importNotice}
        </MessageStrip>}
        <div className="credential-picker">
          <Select label="SSH credential" value={f.credentialId ?? ''} onChange={(value) => chooseCredential(value ?? '')} options={[
            { value: '', label: credentials.length ? 'Select a saved credential' : 'No saved credentials yet' },
            ...credentials.map(credential => ({ value: credential.id, label: `${credential.name} · ${credential.username} · ${credential.authMethod}` })),
          ]} />
          <Button variant="secondary" icon="add" onClick={() => setAddingCredential(true)}>Add credential</Button>
        </div>
        {credentialError && <ErrorBox>Could not load saved credentials: {credentialError}</ErrorBox>}
        {selectedCredential && <div className="credential-selected"><Icon name="key" size="lg" /><div><strong>{selectedCredential.name}</strong><span>{selectedCredential.username} · {selectedCredential.authMethod === 'key' ? 'SSH key' : selectedCredential.authMethod === 'password' ? 'Password' : 'SSH agent'} authentication</span></div><Icon name="accept" color="var(--eui-color-success)" /></div>}
        {canKeepLegacy && !selectedCredential && <MessageStrip tone="information">This older VM has no vault entry yet. Saving with a selected credential will secure and reuse the SSH access.</MessageStrip>}
        <div className="grid2">
          <Input label="VM name" required value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus />
          {discoveredHosts.length > 1 && <Select label="Detected address" value={discoveredHosts.includes(f.host) ? f.host : 'manual'} onChange={(v) => set('host', v === 'manual' ? '' : v ?? '')} options={[...discoveredHosts.map((host) => ({ value: host, label: host })), { value: 'manual', label: 'Enter a different address' }]} />}
          <Input label="Hostname or IP" description={discoveredHosts.includes(f.host) ? 'Retrieved from Proxmox; editable if you use another address.' : 'Enter the guest address reachable from this control center.'} required value={f.host} onChange={(e) => set('host', e.target.value)} />
          <Input label="SSH port" inputMode="numeric" value={String(f.port ?? 22)} onChange={(e) => set('port', Number(e.target.value.replace(/\D/g, '')) || 22)} />
          <Input label="Service host (optional)" description="Hostname used in service URLs; defaults to the SSH host" value={f.serviceHost ?? ''} onChange={(e) => set('serviceHost', e.target.value)} />
        </div>
        <Input label="Description" value={f.description ?? ''} onChange={(e) => set('description', e.target.value)} />
        <Checkbox label="Use sudo -n" description="For start/stop/restart/enable/disable and journal access" checked={!!f.useSudo} onChange={(c) => set('useSudo', c)} />
        <p className="muted"><Icon name="shield" size="sm" /> Credentials are encrypted at rest in the control-center vault. The selected account is never sent back to the browser with its secret.</p>
        {err && <ErrorBox>{err}</ErrorBox>}
      </div>
      {addingCredential && <CredentialForm onClose={() => setAddingCredential(false)} onSaved={onCredentialCreated} defaultName={vm ? `${vm.name} SSH` : f.name ? `${f.name} SSH` : ''} />}
    </Dialog>
  );
}

function CredentialForm({ onClose, onSaved, defaultName }: { onClose(): void; onSaved(credential: CredentialSummary): void; defaultName: string }) {
  const [f, setF] = useState<CredentialInput>({ name: defaultName, username: '', authMethod: 'key', privateKeyPath: '~/.ssh/id_ed25519' });
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true); setErr('');
    try { onSaved(await api.credentials.create(f)); }
    catch (error) { setErr((error as Error).message); }
    finally { setSaving(false); }
  };
  return <Dialog open onClose={onClose} title="Add SSH credential" size="md" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon="locked" onClick={() => void save()} loading={saving} disabled={!f.name || !f.username || (f.authMethod === 'password' && !f.password) || (f.authMethod === 'key' && !f.privateKeyPath)}>Save to vault</Button></>}>
    <div className="form-stack">
      <MessageStrip tone="information" title="Reusable SSH access">This entry is encrypted in the local credential vault and can be assigned to multiple VMs. Secrets are never returned by the API.</MessageStrip>
      <Input label="Credential name" required value={f.name} onChange={e => setF(current => ({ ...current, name: e.target.value }))} autoFocus />
      <Input label="SSH username" required value={f.username} onChange={e => setF(current => ({ ...current, username: e.target.value }))} />
      <Select label="Authentication method" value={f.authMethod} onChange={value => setF(current => ({ ...current, authMethod: (value ?? 'key') as CredentialInput['authMethod'], password: undefined, passphrase: undefined }))} options={[
        { value: 'key', label: 'Private key' }, { value: 'password', label: 'Password' }, { value: 'agent', label: 'SSH agent' },
      ]} />
      {f.authMethod === 'key' && <><Input label="Private key path (on the control center)" required value={f.privateKeyPath ?? ''} onChange={e => setF(current => ({ ...current, privateKeyPath: e.target.value }))} /><PasswordInput label="Key passphrase (optional)" autoComplete="new-password" value={f.passphrase ?? ''} onChange={e => setF(current => ({ ...current, passphrase: e.target.value || undefined }))} /></>}
      {f.authMethod === 'password' && <PasswordInput label="SSH password" required autoComplete="new-password" value={f.password ?? ''} onChange={e => setF(current => ({ ...current, password: e.target.value }))} />}
      {f.authMethod === 'agent' && <MessageStrip tone="information">The VMCC server will use its configured SSH agent. Ensure SSH_AUTH_SOCK is available to the server process.</MessageStrip>}
      {err && <ErrorBox>{err}</ErrorBox>}
    </div>
  </Dialog>;
}
