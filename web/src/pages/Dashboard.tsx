import { Card, List, MetricCard, Page } from '@enterprise-ui/react';
import { useNavigate } from 'react-router-dom';
import { Loading, VmState } from '../components/ui';
import { useData } from '../store';
import { serviceHref } from '../util';

export function DashboardPage() {
  const { vms, services, summary, loaded } = useData();
  const navigate = useNavigate();
  if (!loaded) return <Page title="Dashboard"><Loading label="Loading…" /></Page>;
  const failed = services.filter((s) => s.activeState === 'failed' && s.available);
  return (
    <Page title="Dashboard" subtitle="Infrastructure at a glance">
      <div className="stats">
        <MetricCard title="VMs online" value={`${summary?.vmsOnline}/${summary?.vmsTotal}`} onClick={() => navigate('/vms')} />
        <MetricCard title="Services running" value={summary?.running ?? 0} tone="success" onClick={() => navigate('/services?status=running')} />
        <MetricCard title="Stopped" value={summary?.stopped ?? 0} onClick={() => navigate('/services?status=stopped')} />
        <MetricCard title="Failed" value={summary?.failed ?? 0} tone={summary?.failed ? 'error' : undefined} onClick={() => navigate('/services?status=failed')} />
        <MetricCard title="VMs unreachable" value={summary?.vmsUnreachable ?? 0} tone={summary?.vmsUnreachable ? 'warning' : undefined} onClick={() => navigate('/vms')} />
      </div>
      <div className="cols">
        <Card title="Virtual machines">
          <List
            aria-label="Virtual machines"
            emptyState="No VMs yet. Add one under Virtual Machines."
            onItemClick={(item) => navigate(`/vms/${item.id}`)}
            items={vms.map((v) => ({
              id: v.id, title: v.name, textValue: v.name,
              description: `${v.serviceCount} services · ${v.runningCount} running${v.failedCount ? ` · ${v.failedCount} failed` : ''}`,
              trailing: <VmState state={v.status.state} />,
            }))}
          />
        </Card>
        <Card title="Failed services">
          <List
            aria-label="Failed services"
            emptyState="No failed services"
            onItemClick={(item) => navigate(serviceHref(item.id))}
            items={failed.map((s) => ({ id: s.id, title: s.displayName, textValue: s.displayName, description: `${s.unitName} on ${s.vmName}` }))}
          />
        </Card>
      </div>
    </Page>
  );
}
