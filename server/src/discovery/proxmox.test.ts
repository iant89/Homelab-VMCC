import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { DiscoveryJobs } from './jobs.js';
import { openDiscoveryDatabase } from './storage.js';
import { proxmoxDiscoveryProvider, proxmoxDiscoveryTargetId } from './proxmox.js';

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-proxmox-discovery-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  return db;
}

const connectionId = '01234567-89ab-cdef-0123-456789abcdef';
const snapshot = {
  connectionName: 'Homelab PVE',
  nodes: [{ node: 'pve-a', status: 'online' }],
  guests: [
    { node: 'pve-a', type: 'qemu', vmid: 101, name: 'web-vm', status: 'running', cpus: 4, maxmem: 8_589_934_592 },
    { node: 'pve-a', type: 'lxc', vmid: 102, name: 'dns', status: 'stopped', maxdisk: 32_212_254_720 },
  ],
};

test('Proxmox discovery is read-only, allowlisted, bounded and persists node containment', async t => {
  const db = fixture(t);
  const calls: string[] = [];
  let partial = false;
  const provider = proxmoxDiscoveryProvider(new Set([connectionId]), async id => {
    calls.push(id);
    return partial ? { ...snapshot, warnings: ['guest_inventory_incomplete'] } : snapshot;
  });
  const targetId = proxmoxDiscoveryTargetId(connectionId);
  assert.equal(provider.appliesTo?.(targetId), true);
  assert.equal(provider.appliesTo?.('proxmox:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), false);
  const jobs = new DiscoveryJobs(db, new Map([
    ['proxmox', provider],
    ['platform', {
      appliesTo: (id: string) => id === 'ssh-vm',
      run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }],
    }],
    ['systemd', { appliesTo: (id: string) => id === 'ssh-vm', run: async () => [] }],
  ]));
  const jobId = jobs.create(targetId, ['proxmox']);
  await jobs.drain();
  assert.deepEqual(calls, [connectionId]);
  assert.equal(jobs.read(jobId)?.job.state, 'succeeded');
  const rows = jobs.readInventory(jobId)!;
  const cluster = rows.find(row => row.kind === 'proxmox-cluster')!;
  const node = rows.find(row => row.kind === 'proxmox-node')!;
  const guests = rows.filter(row => row.kind === 'proxmox-guest');
  assert.equal(guests.length, 2);
  assert.equal((guests.find(row => row.native_key === 'qemu:101')?.detected as { name?: string } | undefined)?.name, 'web-vm');
  assert.equal((guests.find(row => row.native_key === 'lxc:102')?.detected as { status?: string } | undefined)?.status, 'stopped');
  assert.deepEqual(cluster.relationships, [{ relatedResourceId: node.resource_id, relationship: 'contains', direction: 'outgoing', evidence: 'proxmox-parent-key' }]);
  assert.equal(node.relationships.filter(link => link.direction === 'incoming').length, 1);
  assert.equal(node.relationships.filter(link => link.direction === 'outgoing').length, 2);
  assert.ok(guests.every(row => row.relationships[0]?.relatedResourceId === node.resource_id));

  partial = true;
  const partialJobId = jobs.create(targetId, ['proxmox']);
  await jobs.drain();
  assert.equal(jobs.read(partialJobId)?.job.state, 'succeeded');
  assert.ok(jobs.read(partialJobId)?.events.some(event => event.code === 'provider_partial'));
  assert.equal(jobs.readInventory(partialJobId)?.filter(row => row.kind === 'proxmox-guest').length, 2);

  const guest = rows.find(row => row.native_key === 'qemu:101')!;
  const guestJob = jobs.createGuestTargetJob(jobId, guest.resource_id, 'ssh-vm', ['platform', 'systemd']);
  await jobs.drain();
  assert.equal(jobs.read(guestJob)?.job.state, 'succeeded');
  const guestPlatform = jobs.readInventory(guestJob)!.find(row => row.kind === 'platform')!;
  assert.deepEqual(guestPlatform.relationships, [{ relatedResourceId: guest.resource_id, relationship: 'guest-ssh-target', direction: 'incoming', evidence: 'explicit-operator-target' }]);
  const guestDiscoveryJob = jobs.readInventory(jobId)!.find(row => row.resource_id === guest.resource_id)?.guestDiscoveryJobs?.[0];
  assert.equal(guestDiscoveryJob?.jobId, guestJob);
  assert.equal(guestDiscoveryJob?.targetId, 'ssh-vm');
  assert.equal(guestDiscoveryJob?.state, 'succeeded');
  assert.ok((guestDiscoveryJob?.createdAt ?? 0) > 0);
});

test('Proxmox discovery rejects unknown parents, duplicate IDs, invalid target data and resource overflow', async t => {
  const provider = proxmoxDiscoveryProvider(new Set([connectionId]), async () => ({
    ...snapshot,
    guests: [{ node: 'missing', type: 'qemu', vmid: 7, name: 'orphan', status: 'running' }],
  }));
  await assert.rejects(provider.run(proxmoxDiscoveryTargetId(connectionId)), /unknown node/);

  const duplicate = { ...snapshot, guests: [snapshot.guests[0], snapshot.guests[0]] };
  const duplicateProvider = proxmoxDiscoveryProvider(new Set([connectionId]), async () => duplicate);
  await assert.rejects(duplicateProvider.run(proxmoxDiscoveryTargetId(connectionId)), /Duplicate Proxmox guest identity/);

  const tooMany = {
    ...snapshot,
    nodes: Array.from({ length: 65 }, (_, index) => ({ node: `node-${index}` })),
    guests: [],
  };
  const boundedProvider = proxmoxDiscoveryProvider(new Set([connectionId]), async () => tooMany);
  await assert.rejects(boundedProvider.run(proxmoxDiscoveryTargetId(connectionId)));
});
