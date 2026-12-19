import { VM_ID_RE } from '../vms.js';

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

export function discoveryTargetAllowed(id: string, vm: { mock?: unknown } | undefined, demo: boolean, sshIds: ReadonlySet<string>): boolean {
  if (!vm) return false;
  return demo ? Boolean(vm.mock) : !vm.mock && sshIds.has(id);
}
