import { useEffect, useState } from 'react';
import '../proxmox.css';
import { AlertDialog, Button, Card, Checkbox, Dialog, Icon, Input, MessageStrip, Page, PasswordInput } from '@enterprise-ui/react';
import type { ProxmoxConnection, ProxmoxConnectionInput, ProxmoxGuest, ProxmoxGuestIpResult } from '../../../shared/proxmox';
import type { VmInput } from '../../../shared/types';
import { api } from '../api';
import { ErrorBox, Loading } from '../components/ui';
import { useData } from '../store';
import { VmForm } from './Vms';
import { useToast } from '../toast';

const vmIdForGuest = (guest: ProxmoxGuest) =>
  `pve-${guest.connectionId.replace(/-/g, '').slice(0, 12)}-${guest.type}-${guest.vmid}`;
const guestKey = (guest: ProxmoxGuest) => `${guest.connectionId}:${guest.node}:${guest.type}:${guest.vmid}`;

export function ProxmoxPage() {
  const toast = useToast();
  const { vms } = useData();
  const [connections, setConnections] = useState<ProxmoxConnection[]>();
  const [guests, setGuests] = useState<Record<string, ProxmoxGuest[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [addingGuest, setAddingGuest] = useState<ProxmoxGuest>();
  const [addingGuestHost, setAddingGuestHost] = useState('');
  const [addingGuestHosts, setAddingGuestHosts] = useState<string[]>([]);
  const [addingGuestNotice, setAddingGuestNotice] = useState('');
  const [ipResults, setIpResults] = useState<Record<string, { loading: boolean; result?: ProxmoxGuestIpResult; error?: string }>>({});
  const [remove, setRemove] = useState<ProxmoxConnection>();
  const [busy, setBusy] = useState('');
  const reload = async () => {
    const saved = await api.proxmox.list();
    setConnections(saved);
    return saved;
  };
  useEffect(() => {
    reload().then(saved => Promise.all(saved.map(connection => loadGuests(connection.id))))
      .catch((e) => setErrors({ page: (e as Error).message }));
  }, []);
  const loadGuests = async (id: string) => {
    setBusy(`load:${id}`); setErrors((p) => ({ ...p, [id]: '' }));
    try { const result = await api.proxmox.guests(id); setGuests((p) => ({ ...p, [id]: result })); }
    catch (e) { setErrors((p) => ({ ...p, [id]: (e as Error).message })); }
    finally { setBusy(''); }
  };
  const getGuestIps = async (guest: ProxmoxGuest) => {
    const key = guestKey(guest);
    setIpResults(current => ({ ...current, [key]: { loading: true } }));
    try {
      const result = await api.proxmox.guestIps(guest);
      setIpResults(current => ({ ...current, [key]: { loading: false, result } }));
    } catch (e) {
      setIpResults(current => ({ ...current, [key]: { loading: false, error: (e as Error).message } }));
    }
  };
  const beginGuestImport = async (guest: ProxmoxGuest) => {
    const key = guestKey(guest);
    setBusy(`import:${key}`);
    setIpResults(current => ({ ...current, [key]: { loading: true } }));
    setAddingGuestNotice('');
    let hosts: string[] = [];
    let notice = '';
    try {
      const result = await api.proxmox.guestIps(guest);
      hosts = result.addresses;
      setIpResults(current => ({ ...current, [key]: { loading: false, result } }));
      notice = hosts.length
        ? `${guest.type.toUpperCase()} ${guest.vmid} on ${guest.node} was read from ${result.source === 'qemu-guest-agent' ? 'QEMU Guest Agent' : 'the Proxmox LXC interface API'}. We prefilled ${hosts.length === 1 ? 'the detected address' : 'the first detected address'}; you can edit it. Enter an SSH username and choose how VMCC should authenticate.`
        : 'Proxmox did not report a usable guest IP. Enter a hostname or IP reachable from this control center. The guest name and VM identity are already filled in.';
    } catch (e) {
      const error = (e as Error).message;
      setIpResults(current => ({ ...current, [key]: { loading: false, error } }));
      notice = 'VMCC could not retrieve a guest address. Enter the hostname or IP reachable from this control center. The guest name and VM identity are already filled in.';
    }
    setAddingGuestHost(hosts[0] ?? '');
    setAddingGuestHosts(hosts);
    setAddingGuestNotice(notice);
    setAddingGuest(guest);
    setBusy('');
  };
  const test = async (c: ProxmoxConnection) => {
    setBusy(`test:${c.id}`);
    try { await api.proxmox.test(c.id); toast.show('success', `${c.name} connection successful`); await loadGuests(c.id); }
    catch (e) { toast.show('error', 'Proxmox connection failed', (e as Error).message); }
    finally { setBusy(''); }
  };
  const act = async (g: ProxmoxGuest, action: 'start' | 'shutdown' | 'reboot') => {
    setBusy(`${g.vmid}:${action}`);
    try {
      const { task } = await api.proxmox.action(g, action);
      toast.show('success', `${action} requested for ${g.name}`, task ? `Task ${task}` : '');
      window.setTimeout(() => void loadGuests(g.connectionId), 2000);
    } catch (e) { toast.show('error', `${action} failed`, (e as Error).message); }
    finally { setBusy(''); }
  };
  if (!connections) return <Page title="Proxmox">{errors.page ? <ErrorBox>{errors.page}</ErrorBox> : <Loading />}</Page>;
  return <Page title="Proxmox" subtitle="Connect your hypervisor, import guests, and manage their power state." actions={<Button icon="add" onClick={() => setAdding(true)}>Add Proxmox</Button>}>
    <section className="resource-intro proxmox-intro">
      <div className="resource-intro-icon proxmox-resource-icon"><Icon name="cloud" size="2xl" /></div>
      <div><p className="eyebrow">PROXMOX VE · GUEST INVENTORY</p><h2>From hypervisor to managed host.</h2><p>VMCC reads guest names and IDs from Proxmox. When available, it also looks up guest IPs. SSH credentials are entered separately for service discovery.</p></div>
      <div className="resource-intro-actions"><span className="secure-note"><Icon name="shield" size="sm" /> API secrets stay local</span></div>
    </section>
    <div className="proxmox-flow" aria-label="Proxmox setup flow">
      <div className="flow-step"><span>1</span><Icon name="key" /><strong>Connect</strong></div><Icon name="arrow-right" className="flow-arrow" />
      <div className="flow-step"><span>2</span><Icon name="it-host" /><strong>Choose a guest</strong></div><Icon name="arrow-right" className="flow-arrow" />
      <div className="flow-step"><span>3</span><Icon name="connected" /><strong>Add SSH access</strong></div>
    </div>
    {connections.length === 0 ? <div className="empty-workflow proxmox-empty">
      <div className="empty-workflow-icon"><Icon name="cloud" size="2xl" /></div>
      <div><p className="eyebrow">NO HYPERVISOR CONNECTED</p><h2>Connect your Proxmox server</h2><p>Enter the API URL and a least-privilege API token. Once saved, VMCC will list visible QEMU and LXC guests so you can import them without retyping guest names or IDs.</p><Button icon="add" onClick={() => setAdding(true)}>Add Proxmox connection</Button></div>
    </div> : <div className="cards section-gap proxmox-connections">
      {connections.map((c) => <Card key={c.id} avatar={<div className="vm-avatar proxmox-avatar"><Icon name="cloud" size="lg" /></div>} title={c.name} subtitle={<span className="mono">{c.url}</span>} headerActions={<span className="guest-count"><Icon name="it-host" size="sm" /> {guests[c.id]?.length ?? '—'} guests</span>}>
        <div className="connection-meta"><span><Icon name="connected" size="sm" /> API connection saved</span><code title={c.id}>Connection ID: {c.id}</code></div>
        <div className="row-actions">
          <Button variant="secondary" icon="refresh" onClick={() => void test(c)} loading={busy === `test:${c.id}`}>Test & refresh</Button>
          <Button variant="secondary" icon="search" onClick={() => void loadGuests(c.id)} loading={busy === `load:${c.id}`}>Refresh guests</Button>
          <Button variant="tertiary" icon="delete" onClick={() => setRemove(c)}>Remove</Button>
        </div>
        {errors[c.id] && <ErrorBox>{errors[c.id]}</ErrorBox>}
        {guests[c.id] && <div className="proxmox-guests">
          {guests[c.id].length === 0 ? <MessageStrip tone="warning">Proxmox returned no guests visible to this API token. If QEMU VMs or LXC containers exist, check that the Proxmox user and token have <code>VM.Audit</code> on their VMs or pools and <code>Sys.Audit</code> on the nodes. With token privilege separation enabled, the token also needs the required ACL grants.</MessageStrip> : guests[c.id].map((g) => {
            const vmId = vmIdForGuest(g);
            const alreadyAdded = vms.some(vm => vm.id === vmId);
            return <div className="proxmox-guest" key={`${g.node}:${g.type}:${g.vmid}`}>
              <div className="guest-ident"><div className="guest-type-icon"><Icon name={g.type === 'qemu' ? 'it-host' : 'machine'} /></div><div><strong>{g.name}</strong><div className="muted">{g.type.toUpperCase()} <span>·</span> VMID {g.vmid} <span>·</span> {g.node} <span>·</span> <span className={`guest-status ${g.status === 'running' ? 'is-running' : ''}`}><Icon name={g.status === 'running' ? 'status-positive' : 'status-inactive'} size="xs" /> {g.status}</span></div></div></div>
              <div className="row-actions">
                {alreadyAdded
                  ? <Button size="sm" variant="secondary" icon="accept" disabled>Added as SSH VM</Button>
                  : <Button size="sm" variant="secondary" icon="add" disabled={!!busy} loading={busy === `import:${guestKey(g)}`} onClick={() => void beginGuestImport(g)}>Add as SSH VM</Button>}
                <Button size="sm" variant="tertiary" icon="search" loading={ipResults[guestKey(g)]?.loading} onClick={() => void getGuestIps(g)}>
                  {ipResults[guestKey(g)]?.result ? 'Refresh IPs' : 'Get IP'}
                </Button>
                {g.status !== 'running' && <Button size="sm" disabled={!!busy} loading={busy === `${g.vmid}:start`} onClick={() => void act(g, 'start')}>Start</Button>}
                {g.status === 'running' && <><Button size="sm" variant="secondary" disabled={!!busy} loading={busy === `${g.vmid}:shutdown`} onClick={() => void act(g, 'shutdown')}>Shutdown</Button><Button size="sm" variant="secondary" disabled={!!busy} loading={busy === `${g.vmid}:reboot`} onClick={() => void act(g, 'reboot')}>Reboot</Button></>}
              </div>
              {ipResults[guestKey(g)]?.error && <p role="alert" className="muted">Could not retrieve guest IP addresses: {ipResults[guestKey(g)]?.error}</p>}
              {ipResults[guestKey(g)]?.result && <div className="muted" aria-live="polite">
                <p>Reported by {ipResults[guestKey(g)]!.result!.source === 'qemu-guest-agent' ? 'QEMU Guest Agent' : 'the Proxmox LXC interface API'}; choose an address to prefill the SSH VM registration form.</p>
                {ipResults[guestKey(g)]!.result!.addresses.length ? <ul>{ipResults[guestKey(g)]!.result!.addresses.map(address => <li key={address}>
                  <code>{address}</code>{!alreadyAdded && <Button size="sm" variant="secondary" icon="accept" onClick={() => { const addresses = ipResults[guestKey(g)]?.result?.addresses ?? [address]; setAddingGuestHost(address); setAddingGuestHosts(addresses); setAddingGuestNotice(`This address was retrieved from ${ipResults[guestKey(g)]?.result?.source === 'qemu-guest-agent' ? 'QEMU Guest Agent' : 'the Proxmox LXC interface API'}. Add the SSH username and authentication details to finish importing.`); setAddingGuest(g); }}>Use this IP</Button>}
                </li>)}</ul> : <p role="status">{ipResults[guestKey(g)]!.result!.warning === 'guest-agent-unavailable'
                  ? 'No response from QEMU Guest Agent. Ensure the agent is installed and running inside the VM, enable it in the VM options, and grant the API token VM.Monitor permission.'
                  : ipResults[guestKey(g)]!.result!.warning === 'interface-query-unavailable'
                    ? 'Proxmox could not read this container’s interfaces. Check that it is running and that the API token can audit it.'
                    : 'No usable non-loopback IP addresses were reported. Check guest state and interface configuration.'}</p>}
              </div>}
            </div>;
          })}
        </div>}
      </Card>)}
    </div>}
    {addingGuest && <VmForm
      key={`${addingGuest.connectionId}:${addingGuest.type}:${addingGuest.vmid}`}
      defaults={{
        id: vmIdForGuest(addingGuest), name: addingGuest.name, host: '', username: '', port: 22, authMethod: 'key',
        privateKeyPath: '~/.ssh/id_ed25519', useSudo: false,
        description: `${addingGuest.type.toUpperCase()} guest ${addingGuest.vmid} on ${addingGuest.node} (${addingGuest.connectionName})`,
      }}
      onClose={() => setAddingGuest(undefined)}
      discoveredHosts={addingGuestHosts}
      importNotice={addingGuestNotice}
      onCreated={created => toast.show('success', `${created.name} added as an SSH VM`, 'The Proxmox guest identity was imported. SSH access is ready for service discovery.')}
    />}
    {adding && <ProxmoxForm onClose={() => setAdding(false)} onSaved={async connection => { setAdding(false); await reload(); toast.show('success', 'Proxmox connection added', 'Loading visible guests now.'); await loadGuests(connection.id); }} />}
    <AlertDialog open={!!remove} title={`Remove ${remove?.name ?? 'connection'}?`} confirmLabel="Remove" tone="error" onCancel={() => setRemove(undefined)} onConfirm={async () => { if (remove) { await api.proxmox.remove(remove.id); setConnections(connections.filter((c) => c.id !== remove.id)); setGuests((g) => { const n = { ...g }; delete n[remove.id]; return n; }); setRemove(undefined); } }}>This removes saved API credentials, not any Proxmox guests.</AlertDialog>
  </Page>;
}

function ProxmoxForm({ onClose, onSaved }: { onClose(): void; onSaved(connection: ProxmoxConnection): Promise<void> }) {
  const [f, setF] = useState<ProxmoxConnectionInput>({ name: '', url: 'https://', tokenId: '', tokenSecret: '', verifyTls: true });
  const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const save = async () => { setSaving(true); setErr(''); try { const connection = await api.proxmox.create(f); await onSaved(connection); } catch (e) { setErr((e as Error).message); } finally { setSaving(false); } };
  return <Dialog open onClose={onClose} title="Add Proxmox VE connection" size="lg" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => void save()} loading={saving} disabled={!f.name || !f.url.startsWith('http') || !f.tokenId || !f.tokenSecret}>Save connection</Button></>}>
    <div className="form-stack"><Input label="Display name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
      <Input label="Proxmox API URL" description="For example https://pve.example:8006" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
      <Input label="API token ID" description="Format: user@realm!tokenid (for example vmcc@pve!control-center)" value={f.tokenId} onChange={(e) => setF({ ...f, tokenId: e.target.value })} />
      <PasswordInput label="API token secret" autoComplete="new-password" value={f.tokenSecret ?? ''} onChange={(e) => setF({ ...f, tokenSecret: e.target.value })} />
      <Checkbox label="Verify TLS certificate" description="Turn off only for a trusted Proxmox server using a self-signed certificate." checked={f.verifyTls} onChange={(v) => setF({ ...f, verifyTls: v })} />
      <p className="muted">Create a Proxmox API token with the minimum permissions needed: <code>VM.Audit</code> for guest inventory, <code>Sys.Audit</code> to enumerate nodes, and <code>VM.PowerMgmt</code> for power controls, and <code>VM.Monitor</code> for QEMU Guest Agent IP lookup. Grant the needed ACLs to the user and, when token privilege separation is enabled, to the token too. Use a separate SSH VM entry to discover services inside each guest.</p>
      {err && <ErrorBox>{err}</ErrorBox>}
    </div>
  </Dialog>;
}
