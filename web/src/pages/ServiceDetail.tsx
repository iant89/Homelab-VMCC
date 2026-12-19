import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { LOG_LINE_OPTIONS, type ManagedService, type ServiceDependencies, type ServiceMetrics } from '../../../shared/types';
import { api } from '../api';
import { useServiceActions, availability } from '../actions';
import { ErrorBox, Field, Spinner, StatusBadge, VmDot } from '../components/ui';
import { MenuButton } from '../components/ContextMenu';
import { useData } from '../store';
import { useToast } from '../toast';
import { ago, formatBytes, formatDuration, fullTime, serviceHref, useNow } from '../util';

type Tab = 'overview' | 'logs' | 'configuration' | 'dependencies';
const TABS: Tab[] = ['overview', 'logs', 'configuration', 'dependencies'];

export function ServiceDetailPage() {
  const { id = '' } = useParams();
  const { services, loaded, busy } = useData();
  const { run, menuFor } = useServiceActions();
  const [sp, setSp] = useSearchParams();
  const s = services.find((x) => x.id === id);
  const tab = (TABS.includes(sp.get('tab') as Tab) ? sp.get('tab') : 'overview') as Tab;

  if (!loaded) return <div className="page"><Spinner label="Loading…" /></div>;
  if (!s) return <div className="page"><p className="breadcrumb"><Link to="/services">Services</Link></p><ErrorBox>Service not found. It may belong to a VM that was removed.</ErrorBox></div>;

  const a = availability(s, busy.has(s.id));
  return (
    <div className="page">
      <p className="breadcrumb"><Link to="/services">Services</Link> / {s.displayName}</p>
      <header className="detail-head">
        <div>
          <h1>{s.displayName} <StatusBadge service={s} busy={busy.has(s.id)} /></h1>
          <p className="muted">{s.description}</p>
          <dl className="inline-kv">
            <dt>Host</dt><dd><Link to={`/vms/${s.vmId}`}>{s.vmName}</Link> <VmDot state={s.vmState} withLabel /></dd>
            <dt>Unit</dt><dd className="mono">{s.unitName}</dd>
            <dt>URL</dt><dd>{s.serviceUrl ? <a href={s.serviceUrl} target="_blank" rel="noopener noreferrer">{s.serviceUrl}</a> : <button className="link" onClick={() => run('configure-url', s)}>Not configured — set URL</button>}</dd>
          </dl>
          {!s.available && <div className="banner warn">This unit was not found on {s.vmName} during the latest discovery (last seen {ago(s.lastSeenAt)}). Its configuration is kept in case it returns.</div>}
          {s.vmState === 'offline' && <div className="banner warn">{s.vmName} is unreachable — showing last known state. Management actions are disabled.</div>}
        </div>
        <div className="detail-actions">
          <button className="btn primary" onClick={() => run('open-service', s)}>Open Service</button>
          <button className="btn" disabled={!a.terminal.ok} title={a.terminal.reason} onClick={() => run('open-terminal', s)}>Terminal</button>
          {s.activeState === 'active' || s.activeState === 'failed'
            ? <button className="btn" disabled={!a.restart.ok} title={a.restart.reason} onClick={() => run('restart', s)}>Restart</button>
            : <button className="btn" disabled={!a.start.ok} title={a.start.reason} onClick={() => run('start', s)}>Start</button>}
          <MenuButton ownerId={`detail:${s.id}`} label="More actions" getItems={() => menuFor(s)} />
        </div>
      </header>

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <div key={t} className={`tab${t === tab ? ' active' : ''}`} role="presentation">
            <button role="tab" aria-selected={t === tab} onClick={() => setSp({ tab: t }, { replace: true })}>{t[0].toUpperCase() + t.slice(1)}</button>
          </div>
        ))}
      </div>
      <div className="tab-panel" role="tabpanel">
        {tab === 'overview' && <Overview s={s} />}
        {tab === 'logs' && <Logs s={s} />}
        {tab === 'configuration' && <Configuration s={s} />}
        {tab === 'dependencies' && <Dependencies s={s} />}
      </div>
    </div>
  );
}

function Overview({ s }: { s: ManagedService }) {
  const [m, setM] = useState<ServiceMetrics>();
  const [err, setErr] = useState<string>();
  const now = useNow(5000);
  const up = s.vmState === 'online' && s.available;
  useEffect(() => {
    if (!up) return;
    let live = true;
    const load = () => api.services.metrics(s.id).then((x) => live && (setM(x), setErr(undefined)), (e) => live && setErr((e as Error).message));
    void load();
    const t = setInterval(load, 5000);
    return () => { live = false; clearInterval(t); };
  }, [s.id, up, s.activeState]);
  const running = s.activeState === 'active';
  const uptime = m?.activeSince ? Math.floor((now - Date.parse(m.activeSince)) / 1000) : undefined;
  const cell = (label: string, value: string, hint?: string) => (
    <div className="metric"><div className="metric-label">{label}</div><div className="metric-value" title={hint}>{value}</div></div>
  );
  return (
    <>
      {err && <ErrorBox>Metrics unavailable: {err}</ErrorBox>}
      {!up && <p className="muted">Live metrics need a reachable VM and an existing unit.</p>}
      <div className="metrics">
        {cell('Status', `${s.activeState} (${s.subState})`)}
        {cell('Enabled on boot', s.enabledState)}
        {cell('CPU usage', running ? (m?.cpuPercent !== undefined ? `${m.cpuPercent.toFixed(1)}%` : m && !m.cpuAvailable ? 'Not available' : '…') : '—', m && !m.cpuAvailable ? 'CPU accounting is disabled for this unit (CPUAccounting=no)' : undefined)}
        {cell('Memory', running ? formatBytes(m?.memoryBytes) : '—')}
        {cell('Process ID', running && m?.mainPid ? String(m.mainPid) : '—')}
        {cell('Service uptime', running ? formatDuration(uptime) : '—')}
        {cell('Restart count', m?.restartCount !== undefined ? String(m.restartCount) : '—')}
        {cell('Last status change', m?.stateChangedAt ? ago(m.stateChangedAt, now) : ago(s.lastUpdatedAt, now), fullTime(m?.stateChangedAt ?? s.lastUpdatedAt))}
        {cell('Host VM', s.vmName)}
        {cell('Last discovered', ago(s.lastSeenAt, now), fullTime(s.lastSeenAt))}
      </div>
      {m && <p className="muted foot">Sampled {ago(m.collectedAt, now)} · refreshes every 5 s</p>}
    </>
  );
}

function Logs({ s }: { s: ManagedService }) {
  const [lines, setLines] = useState<number>(100);
  const [follow, setFollow] = useState(false);
  const [paused, setPaused] = useState(false);
  const [search, setSearch] = useState('');
  const [all, setAll] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string>();
  const [auto, setAuto] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const pausedRef = useRef(false);
  const buffer = useRef<string[]>([]);
  const box = useRef<HTMLPreElement>(null);
  const up = s.vmState === 'online';
  pausedRef.current = paused;

  const MAX = 5000;
  const append = useCallback((ls: string[]) => setAll((p) => (p.length + ls.length > MAX ? [...p, ...ls].slice(-MAX) : [...p, ...ls])), []);

  useEffect(() => {
    if (!up) { setLoading(false); return; }
    setLoading(true); setErr(undefined); setAll([]); buffer.current = [];
    if (!follow) {
      let live = true;
      api.services.logs(s.id, lines).then((r) => live && (setAll(r.lines), setLoading(false)), (e) => live && (setErr((e as Error).message), setLoading(false)));
      return () => { live = false; };
    }
    const es = new EventSource(api.services.logStreamUrl(s.id, lines));
    let batch: string[] = [];
    let raf = 0;
    const flush = () => { raf = 0; if (batch.length) { const b = batch; batch = []; if (pausedRef.current) buffer.current.push(...b); else append(b); } };
    es.onopen = () => setLoading(false);
    es.onmessage = (ev) => { batch.push(JSON.parse(ev.data)); raf ||= window.setTimeout(flush, 100); };
    es.addEventListener('error', (ev) => {
      const d = (ev as MessageEvent).data;
      if (d) { setErr(JSON.parse(d).error); es.close(); setLoading(false); }
    });
    es.addEventListener('end', () => es.close());
    return () => { es.close(); window.clearTimeout(raf); };
  }, [s.id, lines, follow, up, append, reloadKey]);

  // Resume: flush what was buffered while paused.
  useEffect(() => {
    if (!paused && buffer.current.length) { const b = buffer.current; buffer.current = []; append(b); }
  }, [paused, append]);

  const q = search.trim().toLowerCase();
  const shown = useMemo(() => (q ? all.filter((l) => l.toLowerCase().includes(q)) : all), [all, q]);

  useEffect(() => {
    if (auto && !paused && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown, auto, paused]);

  const highlight = (l: string) => {
    const cls = /\b(error|fail(ed)?|fatal|panic)\b/i.test(l) ? 'log-err' : /\bwarn(ing)?\b/i.test(l) ? 'log-warn' : '';
    if (!q) return <span className={cls}>{l}</span>;
    const i = l.toLowerCase().indexOf(q);
    return <span className={cls}>{l.slice(0, i)}<mark>{l.slice(i, i + q.length)}</mark>{l.slice(i + q.length)}</span>;
  };

  return (
    <div className="logs">
      <div className="log-toolbar">
        <select aria-label="Number of lines" value={lines} onChange={(e) => setLines(Number(e.target.value))}>
          {LOG_LINE_OPTIONS.map((n) => <option key={n} value={n}>{n} lines</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={follow} onChange={(e) => { setFollow(e.target.checked); setPaused(false); }} disabled={!up} /> Live follow</label>
        <button className="btn" onClick={() => setPaused((p) => !p)} disabled={!follow}>{paused ? `▶ Resume${buffer.current.length ? ` (${buffer.current.length})` : ''}` : '⏸ Pause'}</button>
        <input type="search" className="log-search" placeholder="Search logs…" aria-label="Search logs" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto-scroll</label>
        <button className="btn" onClick={() => setReloadKey((k) => k + 1)} disabled={follow || !up}>↻ Reload</button>
      </div>
      {!up && <ErrorBox>{s.vmName} is unreachable, so the journal cannot be read.</ErrorBox>}
      {err && <ErrorBox>{err}</ErrorBox>}
      {loading && up && <Spinner label="Reading journal…" />}
      <pre className="log-view" ref={box} tabIndex={0} aria-label={`journalctl output for ${s.unitName}`}>
        {shown.length === 0 && !loading && up && !err ? <span className="muted">{q ? 'No lines match your search.' : 'No log entries.'}</span> : shown.map((l, i) => <div key={i}>{highlight(l)}</div>)}
      </pre>
      <p className="muted foot">{q ? `${shown.length} of ${all.length} lines match` : `${all.length} lines`}{follow && !paused ? ' · streaming' : ''}{paused ? ' · paused' : ''}</p>
    </div>
  );
}

function Configuration({ s }: { s: ManagedService }) {
  const toast = useToast();
  const { patchService, services } = useData();
  const { run } = useServiceActions();
  const cfg = s.urlSource === 'service' ? s.urlConfig : undefined;
  const [displayName, setDisplayName] = useState(s.hasCustomDisplayName ? s.displayName : '');
  const [description, setDescription] = useState(s.description !== s.systemdDescription ? s.description : '');
  const [tags, setTags] = useState<string[]>(s.tags);
  const [tagInput, setTagInput] = useState('');
  const [notes, setNotes] = useState(s.notes ?? '');
  const [mon, setMon] = useState(s.monitoring);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string>();
  const known = useMemo(() => [...new Set(services.flatMap((x) => x.tags))].sort(), [services]);

  const addTag = (t: string) => { t = t.trim(); if (t && !tags.includes(t)) setTags([...tags, t]); setTagInput(''); };
  const save = async () => {
    setSaving(true); setErr(undefined);
    try {
      const updated = await api.services.config(s.id, {
        displayName: displayName.trim() || null, description: description.trim() || null,
        tags: tagInput.trim() ? [...tags, tagInput.trim()] : tags, notes: notes.trim() || null, monitoring: mon,
      });
      setTagInput(''); patchService(updated);
      toast.show('success', 'Configuration saved');
    } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };
  const sourceLabel = { service: 'this service', 'vm-type': 'a VM-specific template (Settings)', type: 'a global template (Settings)', none: 'nothing configured' }[s.urlSource];

  return (
    <div className="form">
      <section>
        <h3>Service URL</h3>
        <p>{s.serviceUrl ? <><a href={s.serviceUrl} target="_blank" rel="noopener noreferrer">{s.serviceUrl}</a> <span className="muted">· from {sourceLabel}</span></> : <span className="muted">No URL configured.</span>}</p>
        {s.urlError && <ErrorBox>{s.urlError}</ErrorBox>}
        <button className="btn" onClick={() => run('configure-url', s)}>{cfg ? 'Edit URL' : 'Configure URL'}</button>
        <span className="muted"> Defaults for a service type can be set in <Link to="/settings">Settings</Link>.</span>
      </section>
      <section className="grid2">
        <Field label="Display name" hint={`Leave empty to use “${s.unitName.replace(/\.service$/, '')}” prettified`}><input value={displayName} maxLength={100} onChange={(e) => setDisplayName(e.target.value)} /></Field>
        <Field label="Description override" hint={`systemd says: ${s.systemdDescription}`}><input value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} /></Field>
      </section>
      <section>
        <Field label="Tags" hint="Press Enter or comma to add">
          <div className="tag-input">
            {tags.map((t) => <span className="tag removable" key={t}>{t}<button aria-label={`Remove tag ${t}`} onClick={() => setTags(tags.filter((x) => x !== t))}>×</button></span>)}
            <input list="known-tags" value={tagInput} placeholder="Add tag…" maxLength={32} onChange={(e) => setTagInput(e.target.value.replace(',', ''))}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(tagInput); } else if (e.key === 'Backspace' && !tagInput) setTags(tags.slice(0, -1)); }} onBlur={() => addTag(tagInput)} />
            <datalist id="known-tags">{[...new Set(['Media', 'Networking', 'Monitoring', 'Database', 'Web', 'Infrastructure', 'Development', ...known])].map((t) => <option key={t} value={t} />)}</datalist>
          </div>
        </Field>
      </section>
      <section><Field label="Notes"><textarea rows={4} value={notes} maxLength={5000} onChange={(e) => setNotes(e.target.value)} /></Field></section>
      <section>
        <h3>Monitoring preferences</h3>
        <label className="check"><input type="checkbox" checked={mon.enabled} onChange={(e) => setMon({ ...mon, enabled: e.target.checked })} /> Monitor this service</label>
        <label className="check"><input type="checkbox" checked={mon.alertOnFailure} disabled={!mon.enabled} onChange={(e) => setMon({ ...mon, alertOnFailure: e.target.checked })} /> Flag when it enters the failed state</label>
      </section>
      {err && <ErrorBox>{err}</ErrorBox>}
      <div><button className="btn primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button> <span className="muted">Saved separately from discovered data — rediscovery never overwrites it.</span></div>
    </div>
  );
}

function Dependencies({ s }: { s: ManagedService }) {
  const { services } = useData();
  const [deps, setDeps] = useState<ServiceDependencies>();
  const [err, setErr] = useState<string>();
  const up = s.vmState === 'online' && s.available;
  useEffect(() => {
    if (!up) return;
    let live = true;
    api.services.dependencies(s.id).then((d) => live && setDeps(d), (e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [s.id, up]);
  if (!up) return <p className="muted">Dependencies are read from systemd and need a reachable VM.</p>;
  if (err) return <ErrorBox>{err}</ErrorBox>;
  if (!deps) return <Spinner label="Reading unit dependencies…" />;
  const groups: Array<[string, string[], string]> = [
    ['Requires', deps.requires, 'Hard dependencies — if one fails, this unit fails.'], ['Wants', deps.wants, 'Soft dependencies.'],
    ['After', deps.after, 'Started before this unit.'], ['Before', deps.before, 'Started after this unit.'],
    ['Conflicts', deps.conflicts, 'Cannot run at the same time.'], ['Required by', deps.requiredBy, 'Units that require this one.'], ['Wanted by', deps.wantedBy, 'Units that want this one.'],
  ];
  return (
    <div className="deps">
      {groups.map(([name, items, hint]) => (
        <section key={name}>
          <h3>{name} <span className="muted">({items.length})</span></h3>
          <p className="muted">{hint}</p>
          {items.length === 0 ? <p className="muted">None</p> : (
            <ul className="chips">
              {items.map((u) => { const target = services.find((x) => x.id === `${s.vmId}:${u}`); return <li key={u} className="mono">{target ? <Link to={serviceHref(target.id)}>{u}</Link> : u}</li>; })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
