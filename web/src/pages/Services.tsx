import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ManagedService } from '../../../shared/types';
import { api } from '../api';
import { ServiceTable, STATUS_ORDER, type Group, type Sort, type SortKey } from '../components/ServiceTable';
import { ErrorBox, Spinner } from '../components/ui';
import { useData } from '../store';
import { useToast } from '../toast';
import { statusOf } from '../util';

type GroupBy = 'none' | 'vm' | 'tag' | 'status' | 'type';

export function filterServices(services: ManagedService[], p: { q: string; vm: string; status: string; enabled: string; type: string }) {
  const q = p.q.trim().toLowerCase();
  return services.filter((s) => {
    if (p.vm !== 'all' && s.vmId !== p.vm) return false;
    if (p.type !== 'all' && s.category !== p.type) return false;
    if (p.status !== 'all') {
      const k = s.available ? statusOf(s).kind : 'missing';
      if (k !== p.status) return false;
    }
    if (p.enabled === 'enabled' && s.enabledState !== 'enabled') return false;
    if (p.enabled === 'disabled' && s.enabledState !== 'disabled') return false;
    if (q) {
      const hay = [s.displayName, s.unitName, s.description, s.systemdDescription, s.vmHost, s.vmName, s.vmId, s.tags.join(' ')].join('\n').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function sortServices(list: ManagedService[], sort: Sort): ManagedService[] {
  const val = (s: ManagedService): string | number => {
    switch (sort.key) {
      case 'name': return s.displayName.toLowerCase();
      case 'vm': return s.vmName.toLowerCase();
      case 'status': return STATUS_ORDER[statusOf(s).kind] ?? 9;
      case 'enabled': return s.enabledState;
      case 'discovered': return Date.parse(s.lastSeenAt);
    }
  };
  const m = sort.dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const x = val(a), y = val(b);
    return (x < y ? -1 : x > y ? 1 : a.displayName.localeCompare(b.displayName)) * m;
  });
}

export function groupServices(list: ManagedService[], by: GroupBy): Group[] {
  if (by === 'none') return [{ key: 'all', label: '', services: list }];
  const map = new Map<string, Group>();
  const add = (key: string, label: string, s: ManagedService) => {
    if (!map.has(key)) map.set(key, { key, label, services: [] });
    map.get(key)!.services.push(s);
  };
  for (const s of list) {
    if (by === 'vm') add(s.vmId, s.vmName, s);
    else if (by === 'status') add(statusOf(s).kind, statusOf(s).label, s);
    else if (by === 'type') add(s.category, s.category[0].toUpperCase() + s.category.slice(1), s);
    else if (s.tags.length) s.tags.forEach((t) => add(`t:${t}`, t, s));
    else add('untagged', 'Untagged', s);
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function ServicesPage() {
  const { services, vms, summary, loaded, error, reload } = useData();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [refreshing, setRefreshing] = useState(false);
  const get = (k: string, d: string) => sp.get(k) ?? d;
  const set = (k: string, v: string, def: string) => setSp((prev) => { const n = new URLSearchParams(prev); v === def ? n.delete(k) : n.set(k, v); return n; }, { replace: true });

  const f = { q: get('q', ''), vm: get('vm', 'all'), status: get('status', 'all'), enabled: get('enabled', 'all'), type: get('type', 'all') };
  const groupBy = get('group', 'none') as GroupBy;
  const compact = get('density', 'comfortable') === 'compact';
  const sort: Sort = { key: get('sort', 'name') as SortKey, dir: get('dir', 'asc') as 'asc' | 'desc' };

  const types = useMemo(() => [...new Set(services.map((s) => s.category))].sort(), [services]);
  const groups = useMemo(() => groupServices(sortServices(filterServices(services, f), sort), groupBy), [services, f.q, f.vm, f.status, f.enabled, f.type, sort.key, sort.dir, groupBy]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = groups.reduce((n, g) => n + g.services.length, 0);
  const offline = vms.filter((v) => v.status.state === 'offline');
  const hasFilter = f.q || f.vm !== 'all' || f.status !== 'all' || f.enabled !== 'all' || f.type !== 'all';

  const onSort = (key: SortKey) => setSp((prev) => {
    const n = new URLSearchParams(prev);
    const dir = sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc';
    n.set('sort', key); n.set('dir', dir);
    return n;
  }, { replace: true });

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await api.services.refreshAll();
      await reload();
      toast.show('success', 'Discovery complete');
    } catch (e) { toast.show('error', 'Refresh failed', (e as Error).message); } finally { setRefreshing(false); }
  };

  const tile = (label: string, value: number | undefined, status: string, cls: string) => (
    <button className={`stat ${cls}${f.status === status ? ' on' : ''}`} onClick={() => set('status', f.status === status ? 'all' : status, 'all')} aria-pressed={f.status === status}>
      <span className="stat-value">{value ?? '–'}</span><span className="stat-label">{label}</span>
    </button>
  );

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Services</h1><p className="muted">Manage services across your infrastructure</p></div>
        <button className="btn primary" onClick={refreshAll} disabled={refreshing}>{refreshing ? <span className="spinner sm" /> : '↻'} Refresh All</button>
      </div>

      <div className="stats">
        {tile('Total Services', summary?.total, 'all', 'total')}
        {tile('Running', summary?.running, 'running', 'ok')}
        {tile('Stopped', summary?.stopped, 'stopped', 'muted')}
        {tile('Failed', summary?.failed, 'failed', 'bad')}
        <div className={`stat ${summary?.vmsUnreachable ? 'warn' : ''}`}><span className="stat-value">{summary?.vmsUnreachable ?? '–'}</span><span className="stat-label">VMs Unreachable</span></div>
      </div>

      {offline.length > 0 && (
        <div className="banner warn" role="status">
          <strong>Inventory may be incomplete.</strong> {offline.length} VM{offline.length > 1 ? 's' : ''} unreachable: {offline.map((v, i) => <span key={v.id}>{i > 0 && ', '}<Link to={`/vms/${v.id}`}>{v.name}</Link></span>)}.
          Their services are shown with last-known state and cannot be managed.
        </div>
      )}

      <div className="filters">
        <input className="search" type="search" placeholder="Search services, units, descriptions, VMs…" aria-label="Search services" value={f.q} onChange={(e) => set('q', e.target.value, '')} />
        <select aria-label="Filter by VM" value={f.vm} onChange={(e) => set('vm', e.target.value, 'all')}>
          <option value="all">VM: All</option>{vms.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        <select aria-label="Filter by status" value={f.status} onChange={(e) => set('status', e.target.value, 'all')}>
          <option value="all">Status: All</option><option value="running">Running</option><option value="stopped">Stopped</option><option value="failed">Failed</option><option value="missing">Not found</option>
        </select>
        <select aria-label="Filter by enabled state" value={f.enabled} onChange={(e) => set('enabled', e.target.value, 'all')}>
          <option value="all">Enabled: All</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option>
        </select>
        <select aria-label="Filter by type" value={f.type} onChange={(e) => set('type', e.target.value, 'all')}>
          <option value="all">Type: All</option>{types.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select aria-label="Group by" value={groupBy} onChange={(e) => set('group', e.target.value, 'none')}>
          <option value="none">Group: None</option><option value="vm">Group: VM</option><option value="tag">Group: Tag</option><option value="status">Group: Status</option><option value="type">Group: Type</option>
        </select>
        <button className={`btn${compact ? ' on' : ''}`} aria-pressed={compact} onClick={() => set('density', compact ? 'comfortable' : 'compact', 'comfortable')}>Compact</button>
        {hasFilter && <button className="btn ghost" onClick={() => setSp({}, { replace: true })}>Clear</button>}
      </div>

      {error && <ErrorBox>Could not load services: {error}</ErrorBox>}
      {!loaded && !error ? <Spinner label="Loading services…" /> : shown === 0 ? (
        <div className="empty">{services.length === 0 ? (vms.length === 0 ? <>No VMs configured yet. <Link to="/vms">Add a VM</Link> to discover its services.</> : 'No services discovered yet.') : 'No services match the current filters.'}</div>
      ) : (
        <>
          <ServiceTable groups={groups} sort={sort} onSort={onSort} compact={compact} />
          <p className="muted foot">{shown} of {services.length} services{summary?.lastDiscoveryAt ? ` · last discovery ${new Date(summary.lastDiscoveryAt).toLocaleTimeString()}` : ''}</p>
        </>
      )}
    </div>
  );
}
