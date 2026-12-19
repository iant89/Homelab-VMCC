import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import type { ManagedService } from '../../../shared/types';
import { useServiceActions } from '../actions';
import { useData } from '../store';
import { ago, fullTime, serviceHref, useNow } from '../util';
import { MenuButton } from './ContextMenu';
import { StatusBadge, VmDot } from './ui';

export type SortKey = 'name' | 'vm' | 'status' | 'enabled' | 'discovered';
export interface Sort { key: SortKey; dir: 'asc' | 'desc' }
export interface Group { key: string; label: string; services: ManagedService[] }

const COLS: Array<{ key: SortKey; label: string; cls?: string }> = [
  { key: 'name', label: 'Service' }, { key: 'vm', label: 'VM' }, { key: 'status', label: 'Status' },
  { key: 'enabled', label: 'Enabled', cls: 'hide-sm' }, { key: 'discovered', label: 'Last discovered', cls: 'hide-md' },
];

export function ServiceTable({ groups, sort, onSort, compact, showVm = true }: { groups: Group[]; sort: Sort; onSort(k: SortKey): void; compact: boolean; showVm?: boolean }) {
  const now = useNow();
  const cols = COLS.filter((c) => showVm || c.key !== 'vm');
  const span = cols.length + 1;
  return (
    <div className="table-wrap">
      <table className={`table${compact ? ' compact' : ''}`}>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} className={c.cls} aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button className="th-btn" onClick={() => onSort(c.key)}>{c.label}<span className="sort-ind" aria-hidden>{sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span></button>
              </th>
            ))}
            <th className="actions-col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              {g.label && <tr className="group-row"><td colSpan={span}><strong>{g.label}</strong> <span className="muted">· {g.services.length}</span></td></tr>}
              {g.services.map((s) => <Row key={s.id} s={s} now={now} showVm={showVm} />)}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ s, now, showVm }: { s: ManagedService; now: number; showVm: boolean }) {
  const { busy } = useData();
  const { menuFor } = useServiceActions();
  const stale = s.vmState === 'offline';
  return (
    <tr className={`${stale ? 'row-stale' : ''}${!s.available ? ' row-missing' : ''}`}>
      <td className="svc-cell">
        <Link className="svc-name" to={serviceHref(s.id)}>{s.displayName}</Link>
        <div className="mono unit">{s.unitName}</div>
        <div className="desc" title={s.description}>{s.description}</div>
        {s.tags.length > 0 && <div className="tags">{s.tags.map((t) => <span className="tag" key={t}>{t}</span>)}</div>}
        {showVm && <div className="sm-only muted"><Link to={`/vms/${s.vmId}`}>{s.vmName}</Link> · {s.enabledState}</div>}
      </td>
      {showVm && (
        <td>
          <Link to={`/vms/${s.vmId}`} className="vm-link"><VmDot state={s.vmState} /> {s.vmName}</Link>
          {stale && <div className="stale-note">unreachable · data may be stale</div>}
        </td>
      )}
      <td><StatusBadge service={s} busy={busy.has(s.id)} /></td>
      <td className="hide-sm"><span className={`enabled enabled-${s.enabledState}`}>{s.enabledState === 'enabled' ? 'Yes' : s.enabledState === 'disabled' ? 'No' : s.enabledState}</span></td>
      <td className="hide-md muted" title={fullTime(s.lastSeenAt)}>{ago(s.lastSeenAt, now)}</td>
      <td className="actions-col"><MenuButton ownerId={s.id} label={`Actions for ${s.displayName} on ${s.vmName}`} getItems={() => menuFor(s)} /></td>
    </tr>
  );
}

export const STATUS_ORDER: Record<string, number> = { failed: 0, running: 1, transition: 2, stopped: 3, missing: 4 };
