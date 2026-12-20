import { Button, Card, Icon, List, MetricCard, Page } from '@enterprise-ui/react';
import { useNavigate } from 'react-router-dom';
import { Loading, VmState } from '../components/ui';
import { useData } from '../store';
import { serviceHref } from '../util';

export function DashboardPage() {
  const { vms, services, summary, loaded } = useData();
  const navigate = useNavigate();
  if (!loaded) return <Page title="Dashboard"><Loading label="Loading your infrastructure…" /></Page>;
  const failed = services.filter((s) => s.activeState === 'failed' && s.available);
  const hasInfrastructure = vms.length > 0;
  return (
    <Page title="Overview" subtitle="A clear view of your homelab infrastructure">
      <section className="overview-hero">
        <div className="overview-hero-copy">
          <div className="eyebrow"><Icon name="connected" size="sm" /> VM CONTROL CENTER</div>
          <h2>{hasInfrastructure ? 'Your homelab, at a glance.' : 'Bring your homelab into view.'}</h2>
          <p>{hasInfrastructure
            ? 'See what is online, what needs attention, and jump straight into the systems you manage.'
            : 'Connect Proxmox, import a guest, then add the SSH access details needed to discover services.'}</p>
          <div className="overview-hero-actions">
            <Button icon="it-host" onClick={() => navigate('/vms')}>View virtual machines</Button>
            <Button variant="secondary" icon="cloud" onClick={() => navigate('/proxmox')}>Connect Proxmox</Button>
          </div>
        </div>
        <div className="overview-hero-art" aria-hidden="true">
          <div className="orbit orbit-one" /><div className="orbit orbit-two" />
          <span className="hero-icon hero-icon-cloud"><Icon name="cloud" size="2xl" /></span>
          <span className="hero-icon hero-icon-host"><Icon name="it-host" size="xl" /></span>
          <span className="hero-icon hero-icon-process"><Icon name="process" size="xl" /></span>
        </div>
      </section>

      {!hasInfrastructure && <section className="setup-card" aria-labelledby="setup-heading">
        <div className="setup-heading">
          <div className="setup-heading-icon"><Icon name="action-settings" size="lg" /></div>
          <div><p className="eyebrow">GET STARTED</p><h2 id="setup-heading">Three steps to your first service inventory</h2></div>
        </div>
        <div className="setup-steps">
          <article className="setup-step"><span className="step-number">01</span><Icon name="cloud" size="xl" /><div><h3>Connect Proxmox</h3><p>Save an API token and let VMCC read your guest inventory.</p></div><Button variant="tertiary" icon="arrow-right" onClick={() => navigate('/proxmox')}>Start here</Button></article>
          <article className="setup-step"><span className="step-number">02</span><Icon name="it-host" size="xl" /><div><h3>Import a guest</h3><p>Guest name and ID are filled in; an available IP is looked up automatically.</p></div></article>
          <article className="setup-step"><span className="step-number">03</span><Icon name="search" size="xl" /><div><h3>Discover services</h3><p>Provide the guest's SSH username and authentication, then scan its services.</p></div></article>
        </div>
        <p className="setup-footnote"><Icon name="shield" size="sm" /> SSH credentials are required for in-guest discovery and are never available from Proxmox.</p>
      </section>}

      <div className="stats overview-stats">
        <MetricCard title="VMs online" value={`${summary?.vmsOnline ?? 0}/${summary?.vmsTotal ?? vms.length}`} onClick={() => navigate('/vms')} />
        <MetricCard title="Services running" value={summary?.running ?? 0} tone="success" onClick={() => navigate('/services?status=running')} />
        <MetricCard title="Stopped" value={summary?.stopped ?? 0} onClick={() => navigate('/services?status=stopped')} />
        <MetricCard title="Failed" value={summary?.failed ?? 0} tone={summary?.failed ? 'error' : undefined} onClick={() => navigate('/services?status=failed')} />
        <MetricCard title="VMs unreachable" value={summary?.vmsUnreachable ?? 0} tone={summary?.vmsUnreachable ? 'warning' : undefined} onClick={() => navigate('/vms')} />
      </div>
      <div className="cols dashboard-columns">
        <Card title={<span className="card-heading"><Icon name="it-host" /> Virtual machines</span>} headerActions={<Button size="sm" variant="tertiary" icon="arrow-right" onClick={() => navigate('/vms')}>View all</Button>}>
          <List
            aria-label="Virtual machines"
            emptyState="No VMs yet. Connect Proxmox or add a VM manually."
            onItemClick={(item) => navigate(`/vms/${item.id}`)}
            items={vms.slice(0, 6).map((v) => ({
              id: v.id, title: v.name, textValue: v.name,
              description: `${v.serviceCount} services · ${v.runningCount} running${v.failedCount ? ` · ${v.failedCount} failed` : ''}`,
              trailing: <VmState state={v.status.state} />,
            }))}
          />
        </Card>
        <Card title={<span className="card-heading"><Icon name="alert" /> Needs attention</span>} headerActions={<Button size="sm" variant="tertiary" icon="arrow-right" onClick={() => navigate('/services?status=failed')}>View services</Button>}>
          <List
            aria-label="Failed services"
            emptyState="All discovered services are looking healthy."
            onItemClick={(item) => navigate(serviceHref(item.id))}
            items={failed.slice(0, 6).map((s) => ({ id: s.id, title: s.displayName, textValue: s.displayName, description: `${s.unitName} on ${s.vmName}` }))}
          />
        </Card>
      </div>
    </Page>
  );
}
