import { VM_ID_RE } from '../vms.js';

export type ProxmoxGuestSshMapping = { connectionId: string; guestType: 'qemu' | 'lxc'; vmid: string; targetId: string };
export type KubernetesContextTarget = { targetId: string; context: string };
const connectionUuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Operator-controlled opt-in; invalid input fails closed. */
export function discoveryAllowlist(raw: string | undefined, warn: (message: string) => void = console.warn): ReadonlySet<string> {
  if (!raw?.trim()) return new Set();
  const ids = raw.split(',').map(id => id.trim());
  if (ids.some(id => !VM_ID_RE.test(id))) {
    warn('[discovery] SSH discovery disabled: VMCC_DISCOVERY_SSH_TARGETS must be one registered VM ID (for example: saturn) or multiple IDs separated by commas (saturn,earth). Use the ID from the /vms/<id> URL, not a display name or IP address.');
    return new Set();
  }
  return new Set(ids);
}

export function proxmoxDiscoveryAllowlist(raw: string | undefined, warn: (message: string) => void = console.warn): ReadonlySet<string> {
  if (!raw?.trim()) return new Set();
  const ids = raw.split(',').map(id => id.trim());
  const uuid = new RegExp(`^${connectionUuid}$`);
  if (ids.some(id => !uuid.test(id))) {
    warn('[discovery] Proxmox discovery disabled: VMCC_DISCOVERY_PROXMOX_CONNECTIONS must contain registered connection IDs separated by commas.');
    return new Set();
  }
  return new Set(ids);
}

/** Maps a specific Proxmox guest identity to an already-registered, SSH-allowlisted VM. */
export function proxmoxGuestSshMappings(raw: string | undefined,
  warn: (message: string) => void = console.warn): ProxmoxGuestSshMapping[] {
  if (!raw?.trim()) return [];
  const entries = raw.split(',').map(value => value.trim());
  if (entries.length > 2000) {
    warn('[discovery] Explicit guest SSH mappings disabled: VMCC_DISCOVERY_PROXMOX_GUEST_SSH_TARGETS exceeds its mapping limit.');
    return [];
  }
  const mapping = new RegExp(`^(${connectionUuid}):(qemu|lxc):([1-9][0-9]{0,9})=([a-z0-9][a-z0-9_-]{0,62})$`);
  const seen = new Set<string>();
  const rows: ProxmoxGuestSshMapping[] = [];
  for (const item of entries) {
    const match = mapping.exec(item);
    if (!match) {
      warn('[discovery] Explicit guest SSH mappings disabled: VMCC_DISCOVERY_PROXMOX_GUEST_SSH_TARGETS contains an invalid entry.');
      return [];
    }
    const [, connectionId, guestType, vmid, targetId] = match;
    const guestKey = `${connectionId}:${guestType}:${vmid}`;
    if (seen.has(guestKey)) {
      warn('[discovery] Explicit guest SSH mappings disabled: duplicate guest identity in VMCC_DISCOVERY_PROXMOX_GUEST_SSH_TARGETS.');
      return [];
    }
    seen.add(guestKey);
    rows.push({ connectionId, guestType: guestType as 'qemu' | 'lxc', vmid, targetId });
  }
  return rows;
}

/** Explicitly selects one preconfigured kubeconfig context for each registered SSH target. */
export function kubernetesDiscoveryContexts(raw: string | undefined,
  warn: (message: string) => void = console.warn): KubernetesContextTarget[] {
  if (!raw?.trim()) return [];
  const entries = raw.split(',').map(value => value.trim());
  if (entries.length > 100) {
    warn('[discovery] Kubernetes discovery disabled: VMCC_DISCOVERY_KUBERNETES_CONTEXTS exceeds its target limit.');
    return [];
  }
  const entry = /^([a-z0-9][a-z0-9_-]{0,62})=([A-Za-z0-9][A-Za-z0-9_.:/@-]{0,127})$/;
  const seen = new Set<string>();
  const mappings: KubernetesContextTarget[] = [];
  for (const value of entries) {
    const match = entry.exec(value);
    if (!match || !VM_ID_RE.test(match[1])) {
      warn('[discovery] Kubernetes discovery disabled: VMCC_DISCOVERY_KUBERNETES_CONTEXTS contains an invalid mapping.');
      return [];
    }
    const [, targetId, context] = match;
    if (seen.has(targetId)) {
      warn('[discovery] Kubernetes discovery disabled: duplicate SSH target in VMCC_DISCOVERY_KUBERNETES_CONTEXTS.');
      return [];
    }
    seen.add(targetId);
    mappings.push({ targetId, context });
  }
  return mappings;
}

export function discoveryTargetAllowed(id: string, vm: { mock?: unknown } | undefined, demo: boolean, sshIds: ReadonlySet<string>): boolean {
  if (!vm) return false;
  return demo ? Boolean(vm.mock) : !vm.mock && sshIds.has(id);
}
