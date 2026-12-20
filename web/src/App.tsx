import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppShell, ApplicationHeader, Icon, NavigationItem, SideNavigation, StatusIndicator } from '@enterprise-ui/react';
import { ServiceActionsProvider } from './actions';
import { DiscoveryPage } from './pages/Discovery';
import { DashboardPage } from './pages/Dashboard';
import { ServiceDetailPage } from './pages/ServiceDetail';
import { ServicesPage } from './pages/Services';
import { SettingsPage } from './pages/Settings';
import { VmDetailPage, VmsPage } from './pages/Vms';
import { ProxmoxPage } from './pages/Proxmox';
import { SshValidationPage } from './pages/SshValidation';
import { DiscoveryLiveValidationPage } from './pages/DiscoveryLiveValidation';
import { useData } from './store';
import { TerminalsProvider, TerminalWorkspace, useTerminals } from './terminals';

const NAV = [
  { id: 'dashboard', to: '/', label: 'Dashboard', icon: 'home' },
  { id: 'vms', to: '/vms', label: 'Virtual Machines', icon: 'it-host' },
  { id: 'proxmox', to: '/proxmox', label: 'Proxmox', icon: 'it-host' },
  { id: 'discovery', to: '/discovery', label: 'Discovery Center', icon: 'search' },
  { id: 'services', to: '/services', label: 'Services', icon: 'action-settings' },
  { id: 'terminals', to: '/terminals', label: 'Terminals', icon: 'command-line-interfaces' },
  { id: 'settings', to: '/settings', label: 'Settings', icon: 'settings' },
] as const;

function activeNav(path: string): string {
  return NAV.find((n) => n.to !== '/' && path.startsWith(n.to))?.id ?? (path === '/' ? 'dashboard' : '');
}

function Shell() {
  const { connected, summary } = useData();
  const { tabs } = useTerminals();
  const { pathname, search } = useLocation();
  const hiddenTest = new URLSearchParams(search).get('test');
  const validation = hiddenTest === 'sshvalidation' || hiddenTest === 'discoverylive';
  const navigate = useNavigate();
  const badge = (id: string) => (id === 'terminals' ? tabs.length || undefined : id === 'services' ? summary?.failed || undefined : undefined);
  return (
    <AppShell
      fullHeight
      header={
        <ApplicationHeader
          productName="VM Control Center"
          logo={<Icon name="it-host" color="var(--eui-color-primary)" />}
          homeHref="/"
          context={[{ id: 'live', align: 'end', content: <StatusIndicator tone={connected ? 'success' : 'warning'} indicator="dot" size="sm">{connected ? 'Live' : 'Reconnecting…'}</StatusIndicator> }]}
          onSettingsClick={() => navigate('/settings')}
          user={{ name: 'Local administrator' }}
        />
      }
      navigation={
        <SideNavigation
          activeId={activeNav(pathname)}
          onNavigate={(id, event) => {
            event.preventDefault();
            const target = NAV.find((n) => n.id === id);
            if (target) navigate(target.to);
          }}
        >
          {NAV.map((n) => <NavigationItem key={n.id} id={n.id} label={n.label} icon={<Icon name={n.icon} />} href={n.to} badge={badge(n.id)} />)}
        </SideNavigation>
      }
    >
      {hiddenTest === 'sshvalidation' ? <SshValidationPage />
        : hiddenTest === 'discoverylive' ? <DiscoveryLiveValidationPage /> : <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/vms" element={<VmsPage />} />
        <Route path="/vms/:id" element={<VmDetailPage />} />
        <Route path="/proxmox" element={<ProxmoxPage />} />
        <Route path="/discovery" element={<DiscoveryPage />} />
        <Route path="/services" element={<ServicesPage />} />
        <Route path="/services/:id" element={<ServiceDetailPage />} />
        <Route path="/terminals" element={null} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>}
      {!validation && <TerminalWorkspace />}
    </AppShell>
  );
}

export default function App() {
  return (
    <TerminalsProvider>
      <ServiceActionsProvider>
        <Shell />
      </ServiceActionsProvider>
    </TerminalsProvider>
  );
}
