import { Table, Tag, type SortState, type TableColumn } from '@enterprise-ui/react';
import type { ManagedService } from '../../../shared/types';
import { useData } from '../store';
import { ago, fullTime, serviceHref, statusOf, useNow } from '../util';
import { ServiceMenu } from './ServiceMenu';
import { AppLink, StatusBadge, VmState } from './ui';

export interface Group { key: string; label: string; services: ManagedService[] }

const STATUS_ORDER: Record<string, number> = { failed: 0, running: 1, transition: 2, stopped: 3, missing: 4 };

export function ServiceTable({ groups, sort, onSortChange, compact, showVm = true }: {
  groups: Group[]; sort: SortState | null; onSortChange(s: SortState | null): void; compact: boolean; showVm?: boolean;
}) {
  const { busy } = useData();
  const now = useNow();

  const columns: TableColumn<ManagedService>[] = [
    {
      id: 'name', header: 'Service', headerText: 'Service', sortable: true, rowHeader: true, minWidth: '16rem',
      accessor: (s) => s.displayName.toLowerCase(),
      cell: (s) => (
        <div className="svc-cell">
          <AppLink to={serviceHref(s.id)}>{s.displayName}</AppLink>
          <div className="mono unit">{s.unitName}</div>
          <div className="desc" title={s.description}>{s.description}</div>
          {s.tags.length > 0 && <div className="tags">{s.tags.map((t) => <Tag key={t}>{t}</Tag>)}</div>}
        </div>
      ),
    },
    ...(showVm ? [{
      id: 'vm', header: 'VM', headerText: 'VM', sortable: true, accessor: (s: ManagedService) => s.vmName.toLowerCase(),
      cell: (s: ManagedService) => (
        <div>
          <AppLink to={`/vms/${s.vmId}`}>{s.vmName}</AppLink>
          <div><VmState state={s.vmState} /></div>
          {s.vmState === 'offline' && <div className="stale-note">data may be stale</div>}
        </div>
      ),
    } satisfies TableColumn<ManagedService>] : []),
    {
      id: 'status', header: 'Status', headerText: 'Status', sortable: true,
      accessor: (s) => STATUS_ORDER[statusOf(s).kind] ?? 9,
      cell: (s) => <StatusBadge service={s} busy={busy.has(s.id)} />,
    },
    {
      id: 'enabled', header: 'Enabled', headerText: 'Enabled', sortable: true, accessor: (s) => s.enabledState,
      cell: (s) => (s.enabledState === 'enabled' ? 'Yes' : s.enabledState === 'disabled' ? 'No' : s.enabledState),
    },
    {
      id: 'discovered', header: 'Last discovered', headerText: 'Last discovered', sortable: true, accessor: (s) => Date.parse(s.lastSeenAt),
      cell: (s) => <span title={fullTime(s.lastSeenAt)}>{ago(s.lastSeenAt, now)}</span>,
    },
    {
      id: 'actions', header: <span className="eui-visually-hidden">Actions</span>, headerText: 'Actions', align: 'end', width: '3.5rem',
      cell: (s) => <ServiceMenu service={s} />,
    },
  ];

  return (
    <div className="groups">
      {groups.map((g) => (
        <section key={g.key} aria-label={g.label || undefined}>
          {g.label && <h2 className="group-title">{g.label} <span className="muted">· {g.services.length}</span></h2>}
          <Table<ManagedService>
            aria-label={g.label ? `Services: ${g.label}` : 'Services'}
            columns={columns}
            data={g.services}
            getRowId={(s) => s.id}
            getRowLabel={(s) => `${s.displayName} on ${s.vmName}`}
            sort={sort}
            onSortChange={onSortChange}
            density={compact ? 'condensed' : 'cozy'}
            responsive="stack"
            getRowHighlight={(s) => (s.activeState === 'failed' && s.available ? 'error' : s.vmState === 'offline' ? 'warning' : undefined)}
          />
        </section>
      ))}
    </div>
  );
}
