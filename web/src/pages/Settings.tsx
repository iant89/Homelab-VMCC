import { useEffect, useState } from 'react';
import type { AppSettings, UrlTemplate } from '../../../shared/types';
import { api } from '../api';
import { ErrorBox, Spinner } from '../components/ui';
import { useData } from '../store';
import { useToast } from '../toast';

export function SettingsPage() {
  const { vms } = useData();
  const toast = useToast();
  const [s, setS] = useState<AppSettings>();
  const [err, setErr] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => { api.settings.get().then(setS, (e) => setErr((e as Error).message)); }, []);
  if (!s) return <div className="page">{err ? <ErrorBox>{err}</ErrorBox> : <Spinner />}</div>;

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
    <div className="page">
      <div className="page-head"><div><h1>Settings</h1></div><button className="btn primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button></div>
      {err && <ErrorBox>{err}</ErrorBox>}
      <section className="card">
        <h2>Discovery</h2>
        <label className="field"><span className="field-label">Refresh interval (seconds)</span>
          <input type="number" min={10} max={86400} value={s.refreshIntervalSec} onChange={(e) => setS({ ...s, refreshIntervalSec: Number(e.target.value) })} />
          <span className="field-hint">All VMs are re-scanned over their existing SSH connections at this interval (minimum 10 s).</span></label>
      </section>
      <section className="card">
        <h2>Service URL templates</h2>
        <p className="muted">Define where a service type's web interface lives. The key is the systemd unit name without <code>.service</code> (e.g. <code>jellyfin</code>). Pick a VM to apply the template to that VM only; otherwise it applies to every VM running that unit. A URL set on an individual service always wins. Nothing is guessed — services without a template or URL have no “Open Service” target.</p>
        <div className="tpl-list">
          {s.urlTemplates.map((t) => (
            <div className="tpl" key={t.id}>
              <input aria-label="Service key" placeholder="unit name, e.g. grafana-server" value={t.serviceKey} onChange={(e) => upd(t.id, { serviceKey: e.target.value })} />
              <select aria-label="VM scope" value={t.vmId ?? ''} onChange={(e) => upd(t.id, { vmId: e.target.value || undefined })}><option value="">All VMs</option>{vms.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
              <select aria-label="Protocol" value={t.config.protocol ?? 'http'} onChange={(e) => upd(t.id, { config: { protocol: e.target.value as 'http' | 'https' } })}><option>http</option><option>https</option></select>
              <input aria-label="Host override" placeholder="host (default: VM)" value={t.config.host ?? ''} onChange={(e) => upd(t.id, { config: { host: e.target.value || undefined } })} />
              <input aria-label="Port" placeholder="port" inputMode="numeric" value={t.config.port ?? ''} onChange={(e) => upd(t.id, { config: { port: Number(e.target.value.replace(/\D/g, '')) || undefined } })} />
              <input aria-label="Path" placeholder="/path" value={t.config.path ?? ''} onChange={(e) => upd(t.id, { config: { path: e.target.value || undefined } })} />
              <button className="icon-btn" aria-label="Remove template" onClick={() => setS({ ...s, urlTemplates: s.urlTemplates.filter((x) => x.id !== t.id) })}>×</button>
            </div>
          ))}
          {s.urlTemplates.length === 0 && <p className="muted">No templates yet.</p>}
        </div>
        <button className="btn" onClick={() => setS({ ...s, urlTemplates: [...s.urlTemplates, { id: crypto.randomUUID(), serviceKey: '', config: { protocol: 'http' } }] })}>+ Add template</button>
      </section>
    </div>
  );
}
