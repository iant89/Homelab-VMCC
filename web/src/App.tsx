import { NavLink, Route, Routes, Navigate } from 'react-router-dom';
import { ServiceActionsProvider } from './actions';
import { MenuHost } from './components/ContextMenu';
import { DashboardPage } from './pages/Dashboard';
import { ServiceDetailPage } from './pages/ServiceDetail';
import { ServicesPage } from './pages/Services';
import { SettingsPage } from './pages/Settings';
import { VmDetailPage, VmsPage } from './pages/Vms';
import { useData } from './store';
import { TerminalsProvider, TerminalWorkspace, useTerminals } from './terminals';
import { ToastProvider } from './toast';

const NAV = [
  { to: '/', label: 'Dashboard', end: true, icon: '▦' }, { to: '/vms', label: 'Virtual Machines', icon: '🖥' },
  { to: '/services', label: 'Services', icon: '⚙' }, { to: '/terminals', label: 'Terminals', icon: '>_' }, { to: '/settings', label: 'Settings', icon: '☰' },
];

function Shell() {
  const { connected, summary } = useData();
  const { tabs } = useTerminals();
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">VM Control Center</div>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <span className="nav-icon" aria-hidden>{n.icon}</span><span className="nav-label">{n.label}</span>
            {n.to === '/terminals' && tabs.length > 0 && <span className="pill">{tabs.length}</span>}
            {n.to === '/services' && !!summary?.failed && <span className="pill bad">{summary.failed}</span>}
          </NavLink>
        ))}
        <div className={`conn ${connected ? 'ok' : 'bad'}`}>{connected ? '● Live' : '○ Reconnecting…'}</div>
      </nav>
      <main className="content">
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/vms" element={<VmsPage />} />
          <Route path="/vms/:id" element={<VmDetailPage />} />
          <Route path="/services" element={<ServicesPage />} />
          <Route path="/services/:id" element={<ServiceDetailPage />} />
          <Route path="/terminals" element={null} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <TerminalWorkspace />
      </main>
      <MenuHost />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <TerminalsProvider>
        <ServiceActionsProvider>
          <Shell />
        </ServiceActionsProvider>
      </TerminalsProvider>
    </ToastProvider>
  );
}
