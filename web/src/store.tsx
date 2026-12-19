import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ManagedService, ServiceSummary, Snapshot, VmSummary } from '../../shared/types';
import { api } from './api';

interface DataState {
  services: ManagedService[];
  vms: VmSummary[];
  summary: ServiceSummary | null;
  loaded: boolean;
  connected: boolean;
  error?: string;
  /** ids of services with a lifecycle operation in flight */
  busy: ReadonlySet<string>;
  setBusy(id: string, on: boolean): void;
  /** apply an updated service immediately (before the next realtime snapshot arrives) */
  patchService(s: ManagedService): void;
  reload(): Promise<void>;
}

const Ctx = createContext<DataState>(null as never);
export const useData = () => useContext(Ctx);

export function DataProvider({ children }: { children: ReactNode }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusyState] = useState<ReadonlySet<string>>(new Set());
  const patches = useRef(new Map<string, ManagedService>());

  const apply = useCallback((s: Snapshot) => {
    patches.current.clear();
    setSnap(s);
    setError(undefined);
  }, []);

  const reload = useCallback(async () => {
    try {
      apply(await api.snapshot());
    } catch (e) {
      setError((e as Error).message);
    }
  }, [apply]);

  useEffect(() => {
    void reload();
    const es = new EventSource('/api/events');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('snapshot', (ev) => apply(JSON.parse((ev as MessageEvent).data)));
    return () => es.close();
  }, [apply, reload]);

  const setBusy = useCallback((id: string, on: boolean) => {
    setBusyState((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const patchService = useCallback((s: ManagedService) => {
    setSnap((prev) => prev && { ...prev, services: prev.services.map((x) => (x.id === s.id ? s : x)) });
  }, []);

  const value = useMemo<DataState>(() => ({
    services: snap?.services ?? [], vms: snap?.vms ?? [], summary: snap?.summary ?? null, loaded: !!snap, connected, error,
    busy, setBusy, patchService, reload,
  }), [snap, connected, error, busy, setBusy, patchService, reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
