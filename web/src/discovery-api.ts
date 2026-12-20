export type Targets = { mode: 'demo' | 'ssh' | 'proxmox' | 'mixed'; endpointTests?: boolean; targets: { id: string; name: string; providers?: string[] }[] };
export type SavedJob = { id: string; state: string; target_id: string; created_at: number; updated_at: number; requested_action: 'pause' | 'cancel' | null };
export type Detail = { job: SavedJob; stages: { provider_id: string; state: string; attempts: number }[]; events: { id: number; code: string }[] };
export type ResourceOverrides = { displayName: string | null; notes: string | null; endpointUrl?: string | null };
export type Row = { resource_id: number; target_id: string; observed_at: number; kind: string; native_key: string; name: string; provider_id: string; detected: Record<string, string>; ignored: boolean; ignoredAt: number | null; overrides?: ResourceOverrides; managedServiceId?: string; endpointSources?: { resourceId: number; kind: string; nativeKey: string }[]; relationships?: { relatedResourceId: number; relationship: 'hosts' | 'contains' | 'guest-ssh-target'; direction: 'incoming' | 'outgoing'; evidence: 'same-registered-target' | 'proxmox-parent-key' | 'explicit-operator-target' }[]; guestSshTarget?: { targetId: string; targetName: string; providers: string[] }; guestDiscoveryJobs?: { jobId: string; targetId: string; state: string; createdAt: number }[] };
export type ProviderComparison = { providerId: string; comparable: boolean; reason?: 'stage-incomplete' | 'partial-results'; previousJobId: string | null; changes: { resourceId: number; status: 'first-seen' | 'added' | 'changed' | 'unchanged'; changedFields: string[] }[]; notSeen: { resourceId: number; kind: string; nativeKey: string; name: string }[] };
export type Run = { detail: Detail; rows?: Row[]; comparison?: ProviderComparison[] };

export async function discoveryRequest<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(`/api/discovery${path}`, {
    signal, method: body ? 'POST' : 'GET',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? `Request failed (${response.status})`);
  return data as T;
}
