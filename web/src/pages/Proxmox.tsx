import { useEffect, useState } from 'react';
import '../proxmox.css';
import { AlertDialog, Button, Card, Checkbox, Dialog, Input, MessageStrip, Page, PasswordInput } from '@enterprise-ui/react';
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
  const [ipResults, setIpResults] = useState<Record<string, { loading: boolean; result?: ProxmoxGuestIpResult; error?: string }>>({});
  const [remove, setRemove] = useState<ProxmoxConnection>();
  const [busy, setBusy] = useState('');
  const reload = async () => setConnections(await api.proxmox.list());
  useEffect(() => { reload().catch((e) => setErrors({ page: (e as Error).message })); }, []);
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
  return <Page title="Proxmox" subtitle="Manage Proxmox VE guests; use SSH Virtual Machines for in-guest service discovery." actions={<Button icon="add" onClick={() => setAdding(true)}>Add Proxmox</Button>}>
    <MessageStrip tone="information">Proxmox API tokens are stored locally by the control center and never returned to the browser. Use a least-privilege token. Use <strong>Add as SSH VM</strong> on a guest to register it for SSH-based discovery and terminals; you must enter its reachable address and SSH authentication details yourself.</MessageStrip>
    {connections.length === 0 ? <div className="section-gap"><Card title="No Proxmox connections"><p className="muted">Add a Proxmox VE API endpoint to inventory and control QEMU VMs and LXC containers.</p><Button onClick={() => setAdding(true)}>Add Proxmox</Button></Card></div> : <div className="cards section-gap">
      {connections.map((c) => <Card key={c.id} title={c.name} subtitle={<span className="mono">{c.url}</span>} headerActions={<span>{guests[c.id]?.length ?? '—'} guests</span>}>
        <p className="muted">Connection ID for optional discovery: <code>{c.id}</code></p>
        <div className="row-actions">
          <Button variant="secondary" onClick={() => void test(c)} loading={busy === `test:${c.id}`}>Test & refresh</Button>
          <Button variant="secondary" onClick={() => void loadGuests(c.id)} loading={busy === `load:${c.id}`}>Refresh guests</Button>
          <Button variant="destructive" onClick={() => setRemove(c)}>Remove</Button>
        </div>
        {errors[c.id] && <ErrorBox>{errors[c.id]}</ErrorBox>}
        {guests[c.id] && <div className="proxmox-guests">
          {guests[c.id].length === 0 ? <MessageStrip tone="warning">Proxmox returned no guests visible to this API token. If QEMU VMs or LXC containers exist, check that the Proxmox user and token have <code>VM.Audit</code> on their VMs or pools and <code>Sys.Audit</code> on the nodes. With token privilege separation enabled, the token also needs the required ACL grants.</MessageStrip> : guests[c.id].map((g) => {
            const vmId = vmIdForGuest(g);
            const alreadyAdded = vms.some(vm => vm.id === vmId);
            return <div className="proxmox-guest" key={`${g.node}:${g.type}:${g.vmid}`}>
              <div><strong>{g.name}</strong><div className="muted">{g.type.toUpperCase()} · VMID {g.vmid} · {g.node} · {g.status}</div></div>
              <div className="row-actions">
                {alreadyAdded
                  ? <Button size="sm" variant="secondary" disabled>Added as SSH VM</Button>
                  : <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => { setAddingGuestHost(''); setAddingGuest(g); }}>Add as SSH VM</Button>}
                <Button size="sm" variant="secondary" loading={ipResults[guestKey(g)]?.loading} onClick={() => void getGuestIps(g)}>
                  {ipResults[guestKey(g)]?.result ? 'Refresh IPs' : 'Get IP'}
                </Button>
                {g.status !== 'running' && <Button size="sm" disabled={!!busy} loading={busy === `${g.vmid}:start`} onClick={() => void act(g, 'start')}>Start</Button>}
                {g.status === 'running' && <><Button size="sm" variant="secondary" disabled={!!busy} loading={busy === `${g.vmid}:shutdown`} onClick={() => void act(g, 'shutdown')}>Shutdown</Button><Button size="sm" variant="secondary" disabled={!!busy} loading={busy === `${g.vmid}:reboot`} onClick={() => void act(g, 'reboot')}>Reboot</Button></>}
              </div>
              {ipResults[guestKey(g)]?.error && <p role="alert" className="muted">Could not retrieve guest IP addresses: {ipResults[guestKey(g)]?.error}</p>}
              {ipResults[guestKey(g)]?.result && <div className="muted" aria-live="polite">
                <p>Reported by {ipResults[guestKey(g)]!.result!.source === 'qemu-guest-agent' ? 'QEMU Guest Agent' : 'the Proxmox LXC interface API'}; choose an address to prefill the SSH VM registration form.</p>
                {ipResults[guestKey(g)]!.result!.addresses.length ? <ul>{ipResults[guestKey(g)]!.result!.addresses.map(address => <li key={address}>
                  <code>{address}</code>{!alreadyAdded && <Button size="sm" variant="secondary" onClick={() => { setAddingGuestHost(address); setAddingGuest(g); }}>Use this IP</Button>}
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
      onCreated={created => toast.show('success', `${created.name} added as an SSH VM`, 'The guest address and SSH credentials were supplied explicitly; none were inferred from Proxmox.')}
    />}
    {adding && <ProxmoxForm onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); await reload(); toast.show('success', 'Proxmox connection added'); }} />}
    <AlertDialog open={!!remove} title={`Remove ${remove?.name ?? 'connection'}?`} confirmLabel="Remove" tone="error" onCancel={() => setRemove(undefined)} onConfirm={async () => { if (remove) { await api.proxmox.remove(remove.id); setConnections(connections.filter((c) => c.id !== remove.id)); setGuests((g) => { const n = { ...g }; delete n[remove.id]; return n; }); setRemove(undefined); } }}>This removes saved API credentials, not any Proxmox guests.</AlertDialog>
  </Page>;
}

function ProxmoxForm({ onClose, onSaved }: { onClose(): void; onSaved(): Promise<void> }) {
  const [f, setF] = useState<ProxmoxConnectionInput>({ name: '', url: 'https://', tokenId: '', tokenSecret: '', verifyTls: true });
  const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const save = async () => { setSaving(true); setErr(''); try { await api.proxmox.create(f); await onSaved(); } catch (e) { setErr((e as Error).message); } finally { setSaving(false); } };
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
