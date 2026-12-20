import type {
  AppSettings, CredentialInput, CredentialSummary, LifecycleOp, LifecycleResult, LogsResponse, ManagedService, PingResult, ServiceConfigUpdate,
  ServiceDependencies, ServiceMetrics, ServiceSummary, Snapshot, TestConnectionResult, VmInput, VmStatus, VmSummary,
} from '../../shared/types';
import type { ProxmoxConnection, ProxmoxConnectionInput, ProxmoxGuest, ProxmoxGuestIpResult } from '../../shared/proxmox';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

const sid = (id: string) => encodeURIComponent(id);

export const api = {
  snapshot: () => req<Snapshot>('GET', '/snapshot'),
  services: {
    list: () => req<{ services: ManagedService[]; summary: ServiceSummary }>('GET', '/services'),
    get: (id: string) => req<ManagedService>('GET', `/services/${sid(id)}`),
    logs: (id: string, lines: number) => req<LogsResponse>('GET', `/services/${sid(id)}/logs?lines=${lines}`),
    metrics: (id: string) => req<ServiceMetrics>('GET', `/services/${sid(id)}/metrics`),
    dependencies: (id: string) => req<ServiceDependencies>('GET', `/services/${sid(id)}/dependencies`),
    config: (id: string, body: ServiceConfigUpdate) => req<ManagedService>('PUT', `/services/${sid(id)}/config`, body),
    op: (id: string, op: LifecycleOp) => req<LifecycleResult>('POST', `/services/${sid(id)}/${op}`),
    ping: (id: string) => req<PingResult>('POST', `/services/${sid(id)}/ping`),
    testConnection: (id: string) => req<TestConnectionResult>('POST', `/services/${sid(id)}/test-connection`),
    refresh: (id: string) => req<ManagedService>('POST', `/services/${sid(id)}/refresh`),
    discover: (vmId?: string) => req<{ services: ManagedService[]; summary: ServiceSummary }>('POST', '/services/discover', vmId ? { vmId } : {}),
    refreshAll: () => req<{ services: ManagedService[]; summary: ServiceSummary }>('POST', '/services/refresh-all'),
    logStreamUrl: (id: string, lines: number) => `/api/services/${sid(id)}/logs/stream?lines=${lines}`,
  },
  credentials: {
    list: () => req<CredentialSummary[]>('GET', '/credentials'),
    create: (credential: CredentialInput) => req<CredentialSummary>('POST', '/credentials', credential),
    remove: (id: string) => req<void>('DELETE', `/credentials/${sid(id)}`),
  },
  vms: {
    list: () => req<VmSummary[]>('GET', '/vms'),
    create: (v: VmInput) => req<VmSummary>('POST', '/vms', v),
    update: (id: string, v: Partial<VmInput>) => req<VmSummary>('PUT', `/vms/${id}`, v),
    remove: (id: string) => req<void>('DELETE', `/vms/${id}`),
    check: (id: string) => req<VmStatus>('POST', `/vms/${id}/check`),
    refresh: (id: string) => req<VmSummary>('POST', `/vms/${id}/refresh`),
    ping: (id: string) => req<PingResult>('POST', `/vms/${id}/ping`),
  },
  settings: {
    get: () => req<AppSettings>('GET', '/settings'),
    put: (s: AppSettings) => req<AppSettings>('PUT', '/settings', s),
  },
  proxmox: {
    list: () => req<ProxmoxConnection[]>('GET', '/proxmox'),
    create: (body: ProxmoxConnectionInput) => req<ProxmoxConnection>('POST', '/proxmox', body),
    remove: (id: string) => req<void>('DELETE', `/proxmox/${sid(id)}`),
    test: (id: string) => req<{ ok: boolean; name: string }>('POST', `/proxmox/${sid(id)}/test`),
    guests: (id: string) => req<ProxmoxGuest[]>('GET', `/proxmox/${sid(id)}/guests`),
    guestIps: (g: ProxmoxGuest) => req<ProxmoxGuestIpResult>('GET', `/proxmox/${sid(g.connectionId)}/guests/${sid(g.node)}/${g.type}/${g.vmid}/ips`),
    action: (g: ProxmoxGuest, action: 'start' | 'shutdown' | 'reboot') => req<{ task: string }>('POST', `/proxmox/${sid(g.connectionId)}/guests/${sid(g.node)}/${g.type}/${g.vmid}/${action}`),
  },
};
