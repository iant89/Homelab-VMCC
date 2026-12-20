import { useEffect, useState } from 'react';
import { AlertDialog, Button, Card, Icon, IconButton, Input, NumberInput, Page, Select, THEMES } from '@enterprise-ui/react';
import type { AppSettings, CredentialSummary, UrlTemplate } from '../../../shared/types';
import { api } from '../api';
import { ErrorBox, Loading } from '../components/ui';
import { usePrefs } from '../prefs';
import { useData } from '../store';
import { useToast } from '../toast';

export function SettingsPage() {
  const { vms } = useData();
  const toast = useToast();
  const prefs = usePrefs();
  const [s, setS] = useState<AppSettings>();
  const [err, setErr] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [credentials, setCredentials] = useState<CredentialSummary[]>([]);
  const [credentialError, setCredentialError] = useState('');
  const [removingCredential, setRemovingCredential] = useState<CredentialSummary>();
  useEffect(() => { api.settings.get().then(setS, (e) => setErr((e as Error).message)); }, []);
  useEffect(() => { api.credentials.list().then(setCredentials, (e) => setCredentialError((e as Error).message)); }, []);
  if (!s) return <Page title="Settings">{err ? <ErrorBox>{err}</ErrorBox> : <Loading />}</Page>;

  const upd = (id: string, patch: Partial<UrlTemplate> | { config: Partial<UrlTemplate['config']> }) =>
    setS({ ...s, urlTemplates: s.urlTemplates.map((t) => (t.id === id ? { ...t, ...('config' in patch ? { config: { ...t.config, ...patch.config } } : patch) } : t)) });
  const save = async () => {
    setSaving(true); setErr(undefined);
    try {
      const clean = { ...s, urlTemplates: s.urlTemplates.filter((t) => t.serviceKey.trim()).map((t) => ({ ...t, serviceKey: t.serviceKey.trim().replace(/\.service$/, ''), vmId: t.vmId || undefined })) };
      setS(await api.settings.put(clean));
      toast.show('success', 'Settings saved');
    } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };

  return (
    <Page title="Settings" actions={<Button onClick={save} loading={saving}>Save settings</Button>}>
      {err && <ErrorBox>{err}</ErrorBox>}
      <div className="form-stack">
        <Card title={<span className="card-heading"><Icon name="locked" /> SSH credential vault</span>} subtitle="Encrypted at rest · shared across VMs">
          <p className="muted">Reusable SSH access profiles. Secrets are encrypted on the server and never returned to the browser. Add credentials from the VM form, then select them on any host that uses the same account.</p>
          {credentialError && <ErrorBox>{credentialError}</ErrorBox>}
          <div className="vault-list">
            {credentials.map(credential => {
              const assigned = vms.filter(vm => vm.credentialId === credential.id);
              return <div className="vault-row" key={credential.id}>
                <div className="vault-icon"><Icon name="key" /></div>
                <div className="vault-row-info"><strong>{credential.name}</strong><span>{credential.username} · {credential.authMethod === 'key' ? 'Private key' : credential.authMethod === 'password' ? 'Password' : 'SSH agent'} · {assigned.length} VM{assigned.length === 1 ? '' : 's'}</span></div>
                <Button size="sm" variant="tertiary" icon="delete" disabled={assigned.length > 0} onClick={() => setRemovingCredential(credential)}>Remove</Button>
              </div>;
            })}
            {!credentialError && credentials.length === 0 && <p className="muted">No saved SSH credentials yet. Create one while adding or editing a VM.</p>}
          </div>
        </Card>
        <Card title="Appearance" subtitle="Stored in this browser">
          <div className="grid2">
            <Select label="Theme" value={prefs.theme} onChange={(v) => v && prefs.setTheme(v as typeof prefs.theme)} options={[{ value: 'system', label: 'Follow system' }, ...THEMES.map((t) => ({ value: t.name, label: t.label }))]} />
            <Select label="Density" value={prefs.density} onChange={(v) => v && prefs.setDensity(v as typeof prefs.density)} options={[{ value: 'cozy', label: 'Cozy' }, { value: 'compact', label: 'Compact' }]} />
          </div>
        </Card>
        <Card title="Discovery">
          <NumberInput label="Refresh interval (seconds)" description="All VMs are re-scanned over their existing SSH connections at this interval (minimum 10 s)." value={s.refreshIntervalSec} min={10} max={86400} onChange={(v) => setS({ ...s, refreshIntervalSec: v ?? 60 })} />
        </Card>
        <Card title="Service URL templates">
          <p className="muted">Define where a service type's web interface lives. The key is the systemd unit name without <code>.service</code> (e.g. <code>jellyfin</code>). Pick a VM to apply the template to that VM only; otherwise it applies to every VM running that unit. A URL set on an individual service always wins. Nothing is guessed — services without a template or URL have no “Open Service” target.</p>
          <div className="tpl-list">
            {s.urlTemplates.map((t) => (
              <div className="tpl" key={t.id}>
                <Input aria-label="Service key" placeholder="unit name, e.g. grafana-server" value={t.serviceKey} onChange={(e) => upd(t.id, { serviceKey: e.target.value })} />
                <Select aria-label="VM scope" value={t.vmId ?? ''} onChange={(v) => upd(t.id, { vmId: v || undefined })} options={[{ value: '', label: 'All VMs' }, ...vms.map((v) => ({ value: v.id, label: v.name }))]} />
                <Select aria-label="Protocol" value={t.config.protocol ?? 'http'} onChange={(v) => upd(t.id, { config: { protocol: (v ?? 'http') as 'http' | 'https' } })} options={[{ value: 'http', label: 'http' }, { value: 'https', label: 'https' }]} />
                <Input aria-label="Host override" placeholder="host (default: VM)" value={t.config.host ?? ''} onChange={(e) => upd(t.id, { config: { host: e.target.value || undefined } })} />
                <NumberInput aria-label="Port" placeholder="port" showStepper={false} min={1} max={65535} value={t.config.port ?? null} onChange={(v) => upd(t.id, { config: { port: v ?? undefined } })} />
                <Input aria-label="Path" placeholder="/path" value={t.config.path ?? ''} onChange={(e) => upd(t.id, { config: { path: e.target.value || undefined } })} />
                <IconButton icon="delete" label="Remove template" variant="tertiary" onClick={() => setS({ ...s, urlTemplates: s.urlTemplates.filter((x) => x.id !== t.id) })} />
              </div>
            ))}
            {s.urlTemplates.length === 0 && <p className="muted">No templates yet.</p>}
          </div>
          <Button variant="secondary" icon="add" onClick={() => setS({ ...s, urlTemplates: [...s.urlTemplates, { id: crypto.randomUUID(), serviceKey: '', config: { protocol: 'http' } }] })}>Add template</Button>
        </Card>
      </div>
      <AlertDialog open={!!removingCredential} title={`Remove ${removingCredential?.name ?? 'credential'}?`} confirmLabel="Remove" tone="error" onCancel={() => setRemovingCredential(undefined)} onConfirm={async () => {
        if (!removingCredential) return;
        try { await api.credentials.remove(removingCredential.id); setCredentials(current => current.filter(credential => credential.id !== removingCredential.id)); toast.show('success', 'Credential removed'); }
        catch (error) { setCredentialError((error as Error).message); }
        finally { setRemovingCredential(undefined); }
      }}>This permanently deletes the encrypted SSH credential. Assigned credentials must be unlinked from their VMs first.</AlertDialog>
    </Page>
  );
}
