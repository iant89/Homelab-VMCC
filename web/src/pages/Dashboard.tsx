import { Link } from 'react-router-dom';
import { Spinner, VmDot } from '../components/ui';
import { useData } from '../store';
import { serviceHref, statusOf } from '../util';

export function DashboardPage() {
  const { vms, services, summary, loaded } = useData();
  if (!loaded) return <div className="page"><Spinner label="Loading…" /></div>;
  const failed = services.filter((s) => s.activeState === 'failed' && s.available);
  return (
    <div className="page">
      <div className="page-head"><div><h1>Dashboard</h1><p className="muted">Infrastructure at a glance</p></div></div>
      <div className="stats">
        <Link to="/vms" className="stat"><span className="stat-value">{summary?.vmsOnline}/{summary?.vmsTotal}</span><span className="stat-label">VMs online</span></Link>
        <Link to="/services?status=running" className="stat ok"><span className="stat-value">{summary?.running}</span><span className="stat-label">Services running</span></Link>
        <Link to="/services?status=stopped" className="stat muted"><span className="stat-value">{summary?.stopped}</span><span className="stat-label">Stopped</span></Link>
        <Link to="/services?status=failed" className="stat bad"><span className="stat-value">{summary?.failed}</span><span className="stat-label">Failed</span></Link>
        <Link to="/vms" className={`stat ${summary?.vmsUnreachable ? 'warn' : ''}`}><span className="stat-value">{summary?.vmsUnreachable}</span><span className="stat-label">VMs unreachable</span></Link>
      </div>
      <div className="cols">
        <section className="card">
          <h2>Virtual machines</h2>
          {vms.length === 0 ? <p className="muted">No VMs yet. <Link to="/vms">Add one</Link>.</p> : (
            <ul className="list">
              {vms.map((v) => (
                <li key={v.id}><VmDot state={v.status.state} /><Link to={`/vms/${v.id}`}>{v.name}</Link>
                  <span className="muted"> {v.serviceCount} services · {v.runningCount} running{v.failedCount ? ` · ${v.failedCount} failed` : ''}</span></li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <h2>Failed services</h2>
          {failed.length === 0 ? <p className="muted">No failed services 🎉</p> : (
            <ul className="list">{failed.map((s) => <li key={s.id}><span className={`badge badge-${statusOf(s).kind}`}><span className="dot" />Failed</span><Link to={serviceHref(s.id)}>{s.displayName}</Link><span className="muted"> on {s.vmName}</span></li>)}</ul>
          )}
        </section>
      </div>
    </div>
  );
}
