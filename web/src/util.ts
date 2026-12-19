import { useEffect, useState } from 'react';
import type { ManagedService } from '../../shared/types';

export function ago(iso?: string, now = Date.now()): string {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const fullTime = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '');

export function formatBytes(n?: number): string {
  if (n === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

export function formatDuration(sec?: number): string {
  if (sec === undefined) return '—';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec % 60}s`;
  return `${sec}s`;
}

/** Re-render periodically so relative timestamps stay fresh. */
export function useNow(intervalMs = 15000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export type StatusKind = 'running' | 'stopped' | 'failed' | 'transition' | 'missing';
export function statusOf(s: ManagedService): { kind: StatusKind; label: string } {
  if (!s.available) return { kind: 'missing', label: 'Not found' };
  switch (s.activeState) {
    case 'active': return { kind: 'running', label: s.subState === 'running' || !s.subState ? 'Running' : s.subState === 'exited' ? 'Active (exited)' : 'Active' };
    case 'failed': return { kind: 'failed', label: 'Failed' };
    case 'inactive': return { kind: 'stopped', label: 'Stopped' };
    case 'activating': case 'deactivating': case 'reloading': return { kind: 'transition', label: s.activeState[0].toUpperCase() + s.activeState.slice(1) };
    default: return { kind: 'stopped', label: s.activeState };
  }
}

export const enc = encodeURIComponent;
export const serviceHref = (id: string, tab?: string) => `/services/${enc(id)}${tab ? `?tab=${tab}` : ''}`;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
