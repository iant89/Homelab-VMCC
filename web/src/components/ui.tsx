import type { ReactNode } from 'react';
import { Link, MessageStrip, Spinner, StatusIndicator, type Tone } from '@enterprise-ui/react';
import { useNavigate } from 'react-router-dom';
import type { ManagedService, VmConnectionState } from '../../../shared/types';
import { statusOf, type StatusKind } from '../util';

const TONE: Record<StatusKind, Tone> = { running: 'success', stopped: 'neutral', failed: 'error', transition: 'warning', missing: 'neutral' };

export function StatusBadge({ service, busy }: { service: ManagedService; busy?: boolean }) {
  const st = statusOf(service);
  return busy
    ? <StatusIndicator tone="information" indicator="none"><Spinner size="sm" decorative /> Working…</StatusIndicator>
    : <StatusIndicator tone={TONE[st.kind]} indicator="dot">{st.label}</StatusIndicator>;
}

export function VmState({ state, withLabel = true }: { state: VmConnectionState; withLabel?: boolean }) {
  const label = state === 'online' ? 'Connected' : state === 'offline' ? 'Unreachable' : 'Unknown';
  const tone: Tone = state === 'online' ? 'success' : state === 'offline' ? 'error' : 'neutral';
  return withLabel
    ? <StatusIndicator tone={tone} indicator="dot" size="sm">{label}</StatusIndicator>
    : <StatusIndicator tone={tone} indicator="dot" size="sm"><span className="eui-visually-hidden">{label}</span></StatusIndicator>;
}

/** Router-aware link built on the library's Link. */
export function AppLink({ to, children, ...rest }: { to: string; children: ReactNode; className?: string }) {
  const navigate = useNavigate();
  return (
    <Link
      {...rest}
      href={to}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </Link>
  );
}

export const ErrorBox = ({ children }: { children: ReactNode }) => <MessageStrip tone="error">{children}</MessageStrip>;
export const Loading = ({ label }: { label?: string }) => <div className="loading"><Spinner size="md" label={label ?? 'Loading'} showLabel={!!label} /></div>;
