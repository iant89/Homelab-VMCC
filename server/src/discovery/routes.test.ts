import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import type { Observation } from './inventory.js';
import { DiscoveryJobs } from './jobs.js';
import { discoveryRouter } from './routes.js';
import { openDiscoveryDatabase } from './storage.js';

test('Proxmox connection targets use their own validated namespace in job submission', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-proxmox-route-'));
  const db = openDiscoveryDatabase(dir);
  const connectionTarget = 'proxmox:01234567-89ab-cdef-0123-456789abcdef';
  const jobs = new DiscoveryJobs(db, new Map([['proxmox', { run: async () => [] }]]));
  const app = express();
  app.use(express.json());
  app.use('/api/discovery', discoveryRouter(jobs, id => id === connectionTarget, () => {},
    () => ({ mode: 'proxmox', targets: [{ id: connectionTarget, name: 'PVE', providers: ['proxmox'] }] })));
  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof ZodError) res.sendStatus(400);
    else next(err);
  };
  app.use(errors);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/discovery`;
  const create = (targetId: string) => fetch(`${base}/jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetId, providers: ['proxmox'] }),
  });
  assert.equal((await create(connectionTarget)).status, 202);
  assert.equal((await create('proxmox:not-a-uuid')).status, 400);
});

test('guest OS discovery requires its configured SSH mapping and links the separate job back to the guest', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-guest-route-'));
  const db = openDiscoveryDatabase(dir);
  const pveTarget = 'proxmox:01234567-89ab-cdef-0123-456789abcdef';
  const guestRows: Observation[] = [
    { kind: 'proxmox-cluster', nativeKey: 'cluster', detected: { connectionName: 'PVE' } },
    { kind: 'proxmox-node', nativeKey: 'node:pve-a', parentNativeKey: 'cluster', detected: { nodeName: 'pve-a', status: 'online' } },
    { kind: 'proxmox-guest', nativeKey: 'qemu:101', parentNativeKey: 'node:pve-a', detected: { guestType: 'qemu', vmid: '101', nodeName: 'pve-a', name: 'web', status: 'running' } },
    { kind: 'proxmox-guest', nativeKey: 'lxc:102', parentNativeKey: 'node:pve-a', detected: { guestType: 'lxc', vmid: '102', nodeName: 'pve-a', name: 'dns', status: 'stopped' } },
  ];
  const jobs = new DiscoveryJobs(db, new Map([
    ['proxmox', { run: async () => guestRows }],
    ['platform', { appliesTo: (id: string) => id === 'ssh-vm', run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
    ['systemd', { appliesTo: (id: string) => id === 'ssh-vm', run: async () => [] }],
  ]));
  const app = express();
  app.use(express.json());
  app.use('/api/discovery', discoveryRouter(jobs, id => id === pveTarget || id === 'ssh-vm', () => { void jobs.drain(); },
    () => ({ mode: 'mixed', targets: [] }), undefined, undefined,
    (target, key) => target === pveTarget && key === 'qemu:101'
      ? { targetId: 'ssh-vm', targetName: 'SSH guest', providers: ['platform', 'systemd'] } : undefined));
  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof ZodError) res.sendStatus(400);
    else next(err);
  };
  app.use(errors);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/discovery`;
  const post = (url: string, body: unknown = {}) => fetch(`${base}${url}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const created = await post('/jobs', { targetId: pveTarget, providers: ['proxmox'] });
  assert.equal(created.status, 202);
  const parentId = (await created.json()).job.id as string;
  await jobs.drain();
  const guestId = jobs.readInventory(parentId)!.find(row => row.native_key === 'qemu:101')!.resource_id;
  const childResponse = await post(`/jobs/${parentId}/inventory/${guestId}/guest-discovery`);
  assert.equal(childResponse.status, 202);
  const childId = (await childResponse.json()).job.job.id as string;
  await jobs.drain();
  assert.deepEqual(jobs.read(childId)?.stages.map(stage => stage.provider_id), ['platform', 'systemd']);
  assert.equal(jobs.readInventory(childId)![0].relationships[0]?.relatedResourceId, guestId);
  assert.equal(jobs.readInventory(parentId)!.find(row => row.resource_id === guestId)?.guestDiscoveryJobs?.[0].jobId, childId);
  const unmappedGuest = jobs.readInventory(parentId)!.find(row => row.native_key === 'lxc:102')!;
  const unauthorized = await post(`/jobs/${parentId}/inventory/${unmappedGuest.resource_id}/guest-discovery`);
  assert.equal(unauthorized.status, 403);
});

test('REST submission persists before waking the worker; reads do not drive progress', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-http-'));
  const db = openDiscoveryDatabase(dir);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const observation: Observation = { kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } };
  const unit: Observation = { kind: 'systemd-service', nativeKey: 'example.service', detected: {
    loadState: 'loaded', activeState: 'active', subState: 'running', enabledState: 'enabled',
  } };
  const jobs = new DiscoveryJobs(db, new Map([['systemd', { run: async () => { await held; return [observation, unit, { ...unit, nativeKey: 'other.service' }, { ...unit, nativeKey: 'retry.service' }]; } }]]));
  const imported: string[] = [];
  let retryFails = true;
  const probed: string[] = [];
  const app = express();
  app.use(express.json());
  app.use('/api/discovery', discoveryRouter(jobs, id => id === 'demo', () => { void jobs.drain(); },
    () => ({ mode: 'demo', targets: [{ id: 'demo', name: 'Demo host' }] }),
    async url => { probed.push(url); return { outcome: 'responded', statusCode: 200 }; }, {
      get: id => imported.includes(id) ? { id } : undefined,
      importSystemdService: (target, item) => {
        const serviceId = `${target}:${item.unitName}`;
        if (imported.includes(serviceId)) return { outcome: 'already_managed', serviceId };
        if (retryFails && item.unitName === 'retry.service') throw new Error('fixture write failure');
        imported.push(serviceId);
        return { outcome: 'imported', serviceId };
      },
    }));
  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof ZodError) res.sendStatus(400);
    else next(err);
  };
  app.use(errors);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    release();
    await jobs.drain();
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const list = '/api/discovery/jobs';
  const eligible = await fetch(base + '/api/discovery/targets');
  assert.equal(eligible.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await eligible.json(), { mode: 'demo', targets: [{ id: 'demo', name: 'Demo host' }], endpointTests: true });
  const post = (url: string, body: unknown) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await post(list, { targetId: 'missing', providers: ['systemd'] })).status, 404);
  assert.equal((await post(list, { targetId: 'demo', providers: ['other'] })).status, 400);
  assert.equal((await fetch(base + list + '?limit=101')).status, 400);
  const created = await post(list, { targetId: 'demo', providers: ['systemd'] });
  assert.equal(created.status, 202);
  const body = await created.json();
  const detail = `${list}/${body.job.id}`;
  assert.equal(created.headers.get('location'), detail);
  assert.equal(body.job.state, 'queued');
  assert.equal((await post(detail + '/control', { action: 'cancel' })).status, 200);
  assert.equal((await (await post(detail + '/control', { action: 'cancel' })).json()).changed, false);
  release();
  await jobs.drain();
  const final = await (await fetch(base + detail)).json();
  assert.equal(final.job.state, 'cancelled');
  assert.equal(final.stages[0].state, 'succeeded');
  const page = await (await fetch(base + list + '?limit=1')).json();
  assert.equal(page.jobs[0].id, body.job.id);
  assert.equal(page.nextOffset, null);
  const before = await (await fetch(`${base}${detail}/inventory`)).json();
  assert.deepEqual(before.comparison, [{
    providerId: 'systemd', comparable: true, previousJobId: null,
    changes: before.inventory.map((row: { resource_id: number }) => ({ resourceId: row.resource_id, status: 'first-seen', changedFields: [] })),
    notSeen: [],
  }]);
  const id = before.inventory[0].resource_id;
  const reviewPath = `${detail}/inventory/${id}/review-state`;
  assert.equal((await post(reviewPath, { ignored: 'yes' })).status, 400);
  assert.deepEqual(await (await post(reviewPath, { ignored: true })).json(), { ignored: true });
  assert.equal((await (await fetch(`${base}${detail}/inventory`)).json()).inventory[0].ignored, true);
  assert.deepEqual(await (await post(reviewPath, { ignored: false })).json(), { ignored: false });
  assert.equal((await (await fetch(`${base}${detail}/inventory`)).json()).inventory[0].ignored, false);
  const serviceId = before.inventory.find((row: { kind: string }) => row.kind === 'systemd-service').resource_id;
  const importPath = `${detail}/inventory/${serviceId}/import`;
  assert.equal((await post(importPath, {})).status, 400);
  assert.equal((await post(`${detail}/inventory/${id}/import`, { confirm: true })).status, 409);
  assert.equal((await post(importPath, { confirm: true })).status, 201);
  assert.deepEqual(await (await post(importPath, { confirm: true })).json(), { outcome: 'already_managed', serviceId: 'demo:example.service' });
  assert.deepEqual(imported, ['demo:example.service']);
  const other = before.inventory.find((row: { native_key: string }) => row.native_key === 'other.service').resource_id;
  const retry = before.inventory.find((row: { native_key: string }) => row.native_key === 'retry.service').resource_id;
  const batch = { resourceIds: [serviceId, other, retry, id] };
  const bulkPath = `${detail}/import`;
  assert.equal((await post(bulkPath, batch)).status, 400);
  assert.equal((await post(`${bulkPath}/preflight`, { resourceIds: [other, other] })).status, 400);
  assert.equal((await post(`${bulkPath}/preflight`, { resourceIds: Array.from({ length: 51 }, (_, i) => i + 1) })).status, 400);
  const preview = await (await post(`${bulkPath}/preflight`, batch)).json();
  assert.deepEqual(preview.results.map((row: { outcome: string }) => row.outcome), ['already_managed', 'ready', 'ready', 'ineligible']);
  assert.deepEqual(imported, ['demo:example.service']);
  const bulk = await (await post(bulkPath, { ...batch, confirm: true })).json();
  assert.deepEqual(bulk.results.map((row: { outcome: string }) => row.outcome), ['already_managed', 'imported', 'failed', 'ineligible']);
  retryFails = false;
  const retried = await (await post(bulkPath, { resourceIds: [retry], confirm: true })).json();
  assert.equal(retried.results[0].outcome, 'imported');
  assert.deepEqual(imported, ['demo:example.service', 'demo:other.service', 'demo:retry.service']);
  const overridesUrl = `${detail}/inventory/${id}/overrides`;
  assert.equal((await post(`${detail}/inventory/${retry + 1}/overrides`, { displayName: 'Unknown', notes: null })).status, 404);
  assert.equal((await post(overridesUrl, { displayName: 'x'.repeat(101), notes: null })).status, 400);
  assert.equal((await post(overridesUrl, { displayName: null, notes: null, endpoint: 'invalid' })).status, 400);
  const saved = await post(overridesUrl, { displayName: ' Linux server ', notes: ' Reviewed ', endpointUrl: ' HTTPS://EXAMPLE.test:443/status ' });
  assert.equal(saved.status, 200);
  const after = await (await fetch(`${base}${detail}/inventory`)).json();
  assert.deepEqual(after.inventory[0].overrides, { displayName: 'Linux server', notes: 'Reviewed', endpointUrl: 'https://example.test/status' });
  assert.deepEqual(after.inventory[0].detected, before.inventory[0].detected);
  const testUrl = `${detail}/inventory/${id}/test-endpoint`;
  assert.equal((await post(testUrl, { url: 'http://192.168.1.5/' })).status, 400);
  assert.deepEqual(probed, []);
  const checked = await post(testUrl, {});
  assert.deepEqual(await checked.json(), { outcome: 'responded', statusCode: 200 });
  assert.deepEqual(probed, ['https://example.test/status']);
  assert.equal((await post(overridesUrl, { displayName: null, notes: null, endpointUrl: 'javascript:alert(1)' })).status, 400);
  const cleared = await post(overridesUrl, { displayName: ' ', notes: null, endpointUrl: '' });
  assert.deepEqual(await cleared.json(), { overrides: { displayName: null, notes: null, endpointUrl: null } });
  const reset = await (await fetch(`${base}${detail}/inventory`)).json();
  assert.deepEqual(reset.inventory[0].overrides, { displayName: null, notes: null, endpointUrl: null });
  assert.equal((await post(testUrl, {})).status, 409);
});
