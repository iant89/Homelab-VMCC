import { VM_ID_RE } from '../vms.js';

/** Operator-controlled opt-in; invalid input fails closed. */
export function discoveryAllowlist(raw: string | undefined): ReadonlySet<string> {
  if (!raw?.trim()) return new Set();
  const ids = raw.split(',').map(id => id.trim());
  if (ids.some(id => !VM_ID_RE.test(id))) throw new Error('Invalid VMCC_DISCOVERY_SSH_TARGETS: expected comma-separated VM IDs');
  return new Set(ids);
}

export function discoveryTargetAllowed(id: string, vm: { mock?: unknown } | undefined, demo: boolean, sshIds: ReadonlySet<string>): boolean {
  if (!vm) return false;
  return demo ? Boolean(vm.mock) : !vm.mock && sshIds.has(id);
}
