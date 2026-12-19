import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Button, Card, Checkbox, DescriptionList, Input, LogViewer, MessageStrip, MetricCard, MultiInput, Page, Select,
  Switch, Tab, TabList, TabPanel, Tabs, Tag, TextArea, Tooltip,
} from '@enterprise-ui/react';
import { LOG_LINE_OPTIONS, type ManagedService, type ServiceDependencies, type ServiceMetrics } from '../../../shared/types';
import { api } from '../api';
import { availability, useServiceActions } from '../actions';
import { ServiceMenu } from '../components/ServiceMenu';
import { AppLink, ErrorBox, Loading, StatusBadge, VmState } from '../components/ui';
import { useData } from '../store';
import { useToast } from '../toast';
import { ago, formatBytes, formatDuration, fullTime, serviceHref, useNow } from '../util';

type TabId = 'overview' | 'logs' | 'configuration' | 'dependencies';
const TABS: TabId[] = ['overview', 'logs', 'configuration', 'dependencies'];

export function ServiceDetailPage() {
  const { id = '' } = useParams();
  const { services, loaded, busy } = useData();
  const { run } = useServiceActions();
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const s = services.find((x) => x.id === id);
  const tab = (TABS.includes(sp.get('tab') as TabId) ? sp.get('tab') : 'overview') as TabId;

  if (!loaded) return <Page title="Service"><Loading label="Loading…" /></Page>;
  if (!s) return <Page title="Service not found" breadcrumbs={[{ label: 'Services', href: '/services', onClick: (e) => { e.preventDefault(); navigate('/services'); } }]}><ErrorBox>This service does not exist. It may belong to a VM that was removed.</ErrorBox></Page>;

  const a = availability(s, busy.has(s.id));
  const isUp = s.activeState === 'active' || s.activeState === 'failed';
  return (
    <Page
      title={s.displayName}
      titleAddon={<StatusBadge service={s} busy={busy.has(s.id)} />}
      subtitle={s.description}
      breadcrumbs={[
        { label: 'Services', href: '/services', onClick: (e) => { e.preventDefault(); navigate('/services'); } },
        { label: s.displayName },
      ]}
      actions={
        <>
          <Button onClick={() => run('open-service', s)}>Open Service</Button>
          <Tooltip content={a.terminal.reason ?? 'Open a terminal on this VM'} disabled={a.terminal.ok}>
            <span><Button variant="secondary" disabled={!a.terminal.ok} onClick={() => run('open-terminal', s)}>Terminal</Button></span>
          </Tooltip>
          {isUp
            ? <Button variant="secondary" disabled={!a.restart.ok} onClick={() => run('restart', s)}>Restart</Button>
            : <Button variant="secondary" disabled={!a.start.ok} onClick={() => run('start', s)}>Start</Button>}
          <ServiceMenu service={s} />
        </>
      }
      headerContent={
        <>
          <DescriptionList layout="inline" columns={1} items={[
            { term: 'Host', description: <span><AppLink to={`/vms/${s.vmId}`}>{s.vmName}</AppLink> <VmState state={s.vmState} /></span> },
            { term: 'Unit', description: <span className="mono">{s.unitName}</span> },
            { term: 'URL', description: s.serviceUrl ? <a href={s.serviceUrl} target="_blank" rel="noopener noreferrer">{s.serviceUrl}</a> : <Button variant="tertiary" size="sm" onClick={() => run('configure-url', s)}>Not configured — set URL</Button> },
          ]} />
          {!s.available && <MessageStrip tone="warning">This unit was not found on {s.vmName} during the latest discovery (last seen {ago(s.lastSeenAt)}). Its configuration is kept in case it returns.</MessageStrip>}
          {s.vmState === 'offline' && <MessageStrip tone="warning">{s.vmName} is unreachable — showing last known state. Management actions are disabled.</MessageStrip>}
        </>
      }
    >
      <Tabs value={tab} onValueChange={(t) => setSp({ tab: t }, { replace: true })}>
        <TabList aria-label="Service sections">
          <Tab value="overview">Overview</Tab>
          <Tab value="logs">Logs</Tab>
          <Tab value="configuration">Configuration</Tab>
          <Tab value="dependencies">Dependencies</Tab>
        </TabList>
        <TabPanel value="overview"><Overview s={s} /></TabPanel>
        <TabPanel value="logs"><Logs s={s} /></TabPanel>
        <TabPanel value="configuration"><Configuration s={s} /></TabPanel>
        <TabPanel value="dependencies"><Dependencies s={s} /></TabPanel>
      </Tabs>
    </Page>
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
  const cpu = running ? (m?.cpuPercent !== undefined ? `${m.cpuPercent.toFixed(1)}%` : m && !m.cpuAvailable ? 'Not available' : '…') : '—';
  return (
    <>
      {err && <ErrorBox>Metrics unavailable: {err}</ErrorBox>}
      {!up && <p className="muted">Live metrics need a reachable VM and an existing unit.</p>}
      <div className="metrics">
        <MetricCard title="Status" value={`${s.activeState} (${s.subState})`} />
        <MetricCard title="Enabled on boot" value={s.enabledState} />
        <MetricCard title="CPU usage" value={cpu} subtitle={m && !m.cpuAvailable ? 'CPU accounting is disabled for this unit' : undefined} />
        <MetricCard title="Memory" value={running ? formatBytes(m?.memoryBytes) : '—'} />
        <MetricCard title="Process ID" value={running && m?.mainPid ? String(m.mainPid) : '—'} />
        <MetricCard title="Service uptime" value={running ? formatDuration(uptime) : '—'} />
        <MetricCard title="Restart count" value={m?.restartCount !== undefined ? String(m.restartCount) : '—'} />
        <MetricCard title="Last status change" value={m?.stateChangedAt ? ago(m.stateChangedAt, now) : ago(s.lastUpdatedAt, now)} subtitle={fullTime(m?.stateChangedAt ?? s.lastUpdatedAt)} />
        <MetricCard title="Host VM" value={s.vmName} />
        <MetricCard title="Last discovered" value={ago(s.lastSeenAt, now)} subtitle={fullTime(s.lastSeenAt)} />
      </div>
      {m && <p className="muted foot">Sampled {ago(m.collectedAt, now)} · refreshes every 5 s</p>}
    </>
  );
}

function Logs({ s }: { s: ManagedService }) {
  const [lines, setLines] = useState<number>(100);
  const [follow, setFollow] = useState(false);
  const [all, setAll] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);
  const up = s.vmState === 'online';

  useEffect(() => {
    if (!up) { setLoading(false); return; }
    setLoading(true); setErr(undefined); setAll([]);
    if (!follow) {
      let live = true;
      api.services.logs(s.id, lines).then((r) => live && (setAll(r.lines), setLoading(false)), (e) => live && (setErr((e as Error).message), setLoading(false)));
      return () => { live = false; };
    }
    const es = new EventSource(api.services.logStreamUrl(s.id, lines));
    let batch: string[] = [];
    let timer = 0;
    const flush = () => { timer = 0; const b = batch; batch = []; if (b.length) setAll((p) => [...p, ...b].slice(-5000)); };
    es.onopen = () => setLoading(false);
    es.onmessage = (ev) => { batch.push(JSON.parse(ev.data)); timer ||= window.setTimeout(flush, 100); };
    es.addEventListener('error', (ev) => {
      const d = (ev as MessageEvent).data;
      if (d) { setErr(JSON.parse(d).error); es.close(); setLoading(false); }
    });
    es.addEventListener('end', () => es.close());
    return () => { es.close(); window.clearTimeout(timer); };
  }, [s.id, lines, follow, up, reloadKey]);

  return (
    <div className="logs">
      {!up && <ErrorBox>{s.vmName} is unreachable, so the journal cannot be read.</ErrorBox>}
      {err && <ErrorBox>{err}</ErrorBox>}
      <LogViewer
        aria-label={`journalctl output for ${s.unitName}`}
        lines={all}
        loading={loading && up}
        height="30rem"
        labels={{ log: `journalctl output for ${s.unitName}` }}
        toolbarStart={
          <>
            <div className="log-lines"><Select aria-label="Number of lines" size="sm" value={String(lines)} onChange={(v) => setLines(Number(v ?? 100))} options={LOG_LINE_OPTIONS.map((n) => ({ value: String(n), label: `${n} lines` }))} /></div>
            <Switch label="Live follow" checked={follow} disabled={!up} onChange={setFollow} />
            <Button size="sm" variant="tertiary" icon="refresh" disabled={follow || !up} onClick={() => setReloadKey((k) => k + 1)}>Reload</Button>
          </>
        }
      />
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
  const [notes, setNotes] = useState(s.notes ?? '');
  const [mon, setMon] = useState(s.monitoring);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string>();
  const suggestions = useMemo(() => [...new Set(['Media', 'Networking', 'Monitoring', 'Database', 'Web', 'Infrastructure', 'Development', ...services.flatMap((x) => x.tags)])].sort(), [services]);

  const save = async () => {
    setSaving(true); setErr(undefined);
    try {
      const updated = await api.services.config(s.id, { displayName: displayName.trim() || null, description: description.trim() || null, tags, notes: notes.trim() || null, monitoring: mon });
      patchService(updated);
      toast.show('success', 'Configuration saved');
    } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };
  const sourceLabel = { service: 'this service', 'vm-type': 'a VM-specific template (Settings)', type: 'a global template (Settings)', none: 'nothing configured' }[s.urlSource];

  return (
    <div className="form-stack">
      <Card title="Service URL">
        <p>{s.serviceUrl ? <><a href={s.serviceUrl} target="_blank" rel="noopener noreferrer">{s.serviceUrl}</a> <span className="muted">· from {sourceLabel}</span></> : <span className="muted">No URL configured.</span>}</p>
        {s.urlError && <ErrorBox>{s.urlError}</ErrorBox>}
        <Button variant="secondary" onClick={() => run('configure-url', s)}>{cfg ? 'Edit URL' : 'Configure URL'}</Button>
        <span className="muted"> Defaults for a service type can be set in <AppLink to="/settings">Settings</AppLink>.</span>
      </Card>
      <Card title="Details" subtitle="Saved separately from discovered data — rediscovery never overwrites it.">
        <div className="form-stack">
          <div className="grid2">
            <Input label="Display name" description={`Leave empty to use the unit name (${s.unitName.replace(/\.service$/, '')})`} value={displayName} maxLength={100} onChange={(e) => setDisplayName(e.target.value)} />
            <Input label="Description override" description={`systemd says: ${s.systemdDescription}`} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <MultiInput label="Tags" description="Press Enter or comma to add" value={tags} onChange={setTags} suggestions={suggestions} />
          <TextArea label="Notes" rows={4} value={notes} maxLength={5000} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </Card>
      <Card title="Monitoring preferences">
        <div className="form-stack">
          <Checkbox label="Monitor this service" checked={mon.enabled} onChange={(c) => setMon({ ...mon, enabled: c })} />
          <Checkbox label="Flag when it enters the failed state" checked={mon.alertOnFailure} disabled={!mon.enabled} onChange={(c) => setMon({ ...mon, alertOnFailure: c })} />
        </div>
      </Card>
      {err && <ErrorBox>{err}</ErrorBox>}
      <div><Button onClick={save} loading={saving}>Save changes</Button></div>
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
  if (!deps) return <Loading label="Reading unit dependencies…" />;
  const groups: Array<[string, string[], string]> = [
    ['Requires', deps.requires, 'Hard dependencies — if one fails, this unit fails.'], ['Wants', deps.wants, 'Soft dependencies.'],
    ['After', deps.after, 'Started before this unit.'], ['Before', deps.before, 'Started after this unit.'],
    ['Conflicts', deps.conflicts, 'Cannot run at the same time.'], ['Required by', deps.requiredBy, 'Units that require this one.'], ['Wanted by', deps.wantedBy, 'Units that want this one.'],
  ];
  return (
    <div className="cols">
      {groups.map(([name, items, hint]) => (
        <Card key={name} title={`${name} (${items.length})`} subtitle={hint}>
          {items.length === 0 ? <span className="muted">None</span> : (
            <div className="tags">
              {items.map((u) => { const target = services.find((x) => x.id === `${s.vmId}:${u}`); return <Tag key={u}>{target ? <AppLink to={serviceHref(target.id)}>{u}</AppLink> : u}</Tag>; })}
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

