import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, EmptyState, MessageStrip, MetricCard, Page, SearchField, Select, Switch, type SortState } from '@enterprise-ui/react';
import type { ManagedService } from '../../../shared/types';
import { api } from '../api';
import { ServiceTable, type Group } from '../components/ServiceTable';
import { AppLink, ErrorBox, Loading } from '../components/ui';
import { useData } from '../store';
import { useToast } from '../toast';
import { statusOf } from '../util';

type GroupBy = 'none' | 'vm' | 'tag' | 'status' | 'type';

export function filterServices(services: ManagedService[], p: { q: string; vm: string; status: string; enabled: string; type: string; showSystem?: boolean }) {
  const q = p.q.trim().toLowerCase();
  return services.filter((s) => {
    if (p.showSystem === false && s.category === 'system') return false;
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

  const f = { q: get('q', ''), vm: get('vm', 'all'), status: get('status', 'all'), enabled: get('enabled', 'all'), type: get('type', 'all'), showSystem: get('scope', 'hosting') !== 'hosting' };
  const groupBy = get('group', 'none') as GroupBy;
  const compact = get('density', 'comfortable') === 'compact';
  const sort: SortState = { columnId: get('sort', 'name'), direction: get('dir', 'ascending') as SortState['direction'] };
  const onSortChange = (s: SortState | null) => setSp((prev) => {
    const n = new URLSearchParams(prev);
    if (s) { n.set('sort', s.columnId); n.set('dir', s.direction); } else { n.delete('sort'); n.delete('dir'); }
    return n;
  }, { replace: true });

  const types = useMemo(() => [...new Set(services.map((s) => s.category))].sort(), [services]);
  const groups: Group[] = useMemo(() => groupServices(filterServices(services, f), groupBy), [services, f.q, f.vm, f.status, f.enabled, f.type, f.showSystem, groupBy]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = groups.reduce((n, g) => n + g.services.length, 0);
  const offline = vms.filter((v) => v.status.state === 'offline');
  const hasFilter = f.q || f.vm !== 'all' || f.status !== 'all' || f.enabled !== 'all' || f.type !== 'all' || f.showSystem;

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await api.services.refreshAll();
      await reload();
      toast.show('success', 'Discovery complete');
    } catch (e) { toast.show('error', 'Refresh failed', (e as Error).message); } finally { setRefreshing(false); }
  };

  const tile = (title: string, value: number | undefined, status: string, tone?: 'success' | 'error' | 'warning') => (
    <MetricCard title={title} value={value ?? '–'} tone={tone} onClick={() => set('status', f.status === status ? 'all' : status, 'all')} aria-pressed={f.status === status} />
  );
  const opts = (pairs: Array<[string, string]>) => pairs.map(([value, label]) => ({ value, label }));

  return (
    <Page
      title="Services"
      subtitle="Manage services across your infrastructure"
      actions={<Button icon="refresh" loading={refreshing} onClick={refreshAll}>Refresh All</Button>}
    >
      <div className="stats">
        {tile('Total Services', summary?.total, 'all')}
        {tile('Running', summary?.running, 'running', 'success')}
        {tile('Stopped', summary?.stopped, 'stopped')}
        {tile('Failed', summary?.failed, 'failed', 'error')}
        <MetricCard title="VMs Unreachable" value={summary?.vmsUnreachable ?? '–'} tone={summary?.vmsUnreachable ? 'warning' : undefined} />
      </div>

      {offline.length > 0 && (
        <MessageStrip tone="warning" title="Inventory may be incomplete">
          {offline.length} VM{offline.length > 1 ? 's' : ''} unreachable: {offline.map((v, i) => <span key={v.id}>{i > 0 && ', '}<AppLink to={`/vms/${v.id}`}>{v.name}</AppLink></span>)}.
          Their services are shown with last-known state and cannot be managed.
        </MessageStrip>
      )}

      <div className="filters">
        <SearchField className="search" aria-label="Search services" placeholder="Search services, units, descriptions, VMs…" value={f.q} onChange={(v) => set('q', v, '')} />
        <Select aria-label="Service scope" value={f.showSystem ? 'all' : 'hosting'} onChange={(v) => set('scope', v ?? 'hosting', 'hosting')} options={opts([['hosting', 'Hosting services'], ['all', 'All services']])} />
        <Select aria-label="Filter by VM" value={f.vm} onChange={(v) => set('vm', v ?? 'all', 'all')} options={[{ value: 'all', label: 'VM: All' }, ...vms.map((v) => ({ value: v.id, label: v.name }))]} />
        <Select aria-label="Filter by status" value={f.status} onChange={(v) => set('status', v ?? 'all', 'all')} options={opts([['all', 'Status: All'], ['running', 'Running'], ['stopped', 'Stopped'], ['failed', 'Failed'], ['missing', 'Not found']])} />
        <Select aria-label="Filter by enabled state" value={f.enabled} onChange={(v) => set('enabled', v ?? 'all', 'all')} options={opts([['all', 'Enabled: All'], ['enabled', 'Enabled'], ['disabled', 'Disabled']])} />
        <Select aria-label="Filter by type" value={f.type} onChange={(v) => set('type', v ?? 'all', 'all')} options={[{ value: 'all', label: 'Type: All' }, ...types.map((t) => ({ value: t, label: t }))]} />
        <Select aria-label="Group by" value={groupBy} onChange={(v) => set('group', v ?? 'none', 'none')} options={opts([['none', 'Group: None'], ['vm', 'Group: VM'], ['tag', 'Group: Tag'], ['status', 'Group: Status'], ['type', 'Group: Type']])} />
        <Switch label="Compact" checked={compact} onChange={(c) => set('density', c ? 'compact' : 'comfortable', 'comfortable')} />
        {hasFilter && <Button variant="tertiary" onClick={() => setSp({}, { replace: true })}>Clear</Button>}
      </div>

      {error && <ErrorBox>Could not load services: {error}</ErrorBox>}
      {!loaded && !error ? <Loading label="Loading services…" /> : shown === 0 ? (
        services.length === 0
          ? <EmptyState title={vms.length === 0 ? 'No VMs configured yet' : 'No services discovered yet'} description={vms.length === 0 ? 'Add a VM to discover its services.' : 'Services appear after the first successful discovery.'} actions={vms.length === 0 ? <AppLink to="/vms">Add a VM</AppLink> : undefined} />
          : <EmptyState title="No services match the current filters" actions={<Button variant="secondary" onClick={() => setSp({}, { replace: true })}>Clear filters</Button>} />
      ) : (
        <>
          <ServiceTable groups={groups} sort={sort} onSortChange={onSortChange} compact={compact} />
          <p className="muted foot">{shown} of {services.length} services{summary?.lastDiscoveryAt ? ` · last discovery ${new Date(summary.lastDiscoveryAt).toLocaleTimeString()}` : ''}</p>
        </>
      )}
    </Page>
  );
}
