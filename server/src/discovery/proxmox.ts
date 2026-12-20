import { z } from 'zod';
import type { DiscoveryProvider } from './jobs.js';
import { validateObservations, type Observation } from './inventory.js';

const connectionIdSchema = z.string().uuid();
const nodeSchema = z.object({
  node: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  status: z.string().max(64).optional(),
}).strict();
const guestSchema = z.object({
  node: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  type: z.enum(['qemu', 'lxc']),
  vmid: z.number().int().positive().max(2_147_483_647),
  name: z.string().trim().min(1).max(128),
  status: z.string().max(64).optional(),
  cpus: z.number().int().positive().max(256).optional(),
  maxmem: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  maxdisk: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();
export const proxmoxSnapshotSchema = z.object({
  connectionName: z.string().trim().min(1).max(80),
  nodes: z.array(nodeSchema).max(64),
  guests: z.array(guestSchema).max(1935),
  warnings: z.array(z.literal('guest_inventory_incomplete')).max(64).optional(),
}).strict().superRefine((snapshot, ctx) => {
  const nodeNames = new Set(snapshot.nodes.map(node => node.node));
  if (nodeNames.size !== snapshot.nodes.length) ctx.addIssue({ code: 'custom', message: 'Duplicate Proxmox node' });
  const guests = new Set<string>();
  for (const guest of snapshot.guests) {
    const identity = `${guest.type}:${guest.vmid}`;
    if (guests.has(identity)) ctx.addIssue({ code: 'custom', message: 'Duplicate Proxmox guest identity' });
    guests.add(identity);
    if (!nodeNames.has(guest.node)) ctx.addIssue({ code: 'custom', message: 'Proxmox guest refers to an unknown node' });
  }
  if (snapshot.nodes.length + snapshot.guests.length + 1 > 2000) {
    ctx.addIssue({ code: 'custom', message: 'Proxmox inventory resource limit exceeded' });
  }
});

export type ProxmoxSnapshot = z.infer<typeof proxmoxSnapshotSchema>;
export const proxmoxDiscoveryTargetId = (connectionId: string) => `proxmox:${connectionId}`;

function state(value: string | undefined, allowed: readonly string[]): string {
  return value && allowed.includes(value.toLowerCase()) ? value.toLowerCase() : 'unknown';
}

export function proxmoxObservations(input: unknown): Observation[] {
  const snapshot = proxmoxSnapshotSchema.parse(input);
  const rows: Observation[] = [
    { kind: 'proxmox-cluster', nativeKey: 'cluster', detected: { connectionName: snapshot.connectionName } },
    ...snapshot.nodes.map(node => ({
      kind: 'proxmox-node' as const,
      nativeKey: `node:${node.node}`,
      parentNativeKey: 'cluster' as const,
      detected: { nodeName: node.node, status: state(node.status, ['online', 'offline']) as 'online' | 'offline' | 'unknown' },
    })),
    ...snapshot.guests.map(guest => ({
      kind: 'proxmox-guest' as const,
      nativeKey: `${guest.type}:${guest.vmid}`,
      parentNativeKey: `node:${guest.node}`,
      detected: {
        guestType: guest.type,
        vmid: String(guest.vmid),
        nodeName: guest.node,
        name: guest.name,
        status: state(guest.status, ['running', 'stopped']) as 'running' | 'stopped' | 'unknown',
        ...(guest.cpus !== undefined ? { cpus: String(guest.cpus) } : {}),
        ...(guest.maxmem ? { maxMemoryBytes: String(guest.maxmem) } : {}),
        ...(guest.maxdisk ? { maxDiskBytes: String(guest.maxdisk) } : {}),
      },
    })),
  ];
  return validateObservations(rows);
}

export function proxmoxDiscoveryProvider(
  allowedConnectionIds: ReadonlySet<string>,
  snapshotFor: (connectionId: string) => Promise<unknown>,
): DiscoveryProvider {
  const targetMap = new Map<string, string>();
  for (const id of allowedConnectionIds) {
    if (connectionIdSchema.safeParse(id).success) targetMap.set(proxmoxDiscoveryTargetId(id), id);
  }
  const collect = async (targetId: string) => {
    const connectionId = targetMap.get(targetId);
    if (!connectionId) throw new Error('Proxmox discovery is not enabled for this connection');
    const snapshot = proxmoxSnapshotSchema.parse(await snapshotFor(connectionId));
    return { observations: proxmoxObservations(snapshot), partial: Boolean(snapshot.warnings?.length) };
  };
  return {
    appliesTo: targetId => targetMap.has(targetId),
    retryInterrupted: true,
    async run(targetId) { return (await collect(targetId)).observations; },
    runWithStatus: collect,
  };
}
