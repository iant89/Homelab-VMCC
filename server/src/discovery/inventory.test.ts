import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { DiscoveryInventory, type Observation } from './inventory.js';
import { DiscoveryJobs, type DiscoveryProvider } from './jobs.js';
import { openDiscoveryDatabase } from './storage.js';

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-inventory-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  return db;
}

const unit = (activeState: string): Observation => ({
  kind: 'systemd-service', nativeKey: 'example.service',
  detected: { loadState: 'loaded', activeState, subState: 'running', enabledState: 'enabled' },
});

test('repeat runs reconcile identities but preserve historical detections and target isolation', async t => {
  const db = fixture(t);
  const inventory = new DiscoveryInventory(db);
  let state = 'active';
  const jobs = new DiscoveryJobs(db, new Map([['systemd', { run: async () => [unit(state)] }]]));
  const first = jobs.create('alpha', ['systemd']);
  await jobs.drain();
  const firstRow = inventory.forJob(first)[0];
  assert.equal(jobs.setResourceOverrides(first, firstRow.resource_id, { displayName: 'Example workload', notes: 'Reviewed', endpointUrl: 'http://example.test:8080/' }), true);
  assert.equal(jobs.setResourceIgnored(first, firstRow.resource_id, true), true);
  state = 'failed';
  const second = jobs.create('alpha', ['systemd']);
  const other = jobs.create('beta', ['systemd']);
  await jobs.drain();
  const [original] = inventory.forJob(first);
  const [latest] = inventory.forJob(second);
  assert.equal(original.resource_id, latest.resource_id);
  assert.notEqual(latest.resource_id, inventory.forJob(other)[0].resource_id);
  assert.deepEqual(original.detected, unit('active').detected);
  assert.deepEqual(latest.detected, unit('failed').detected);
  assert.deepEqual(latest.overrides, { displayName: 'Example workload', notes: 'Reviewed', endpointUrl: 'http://example.test:8080/' });
  assert.equal(latest.ignored, true, 'ignore state must follow a stable resource identity into later observations');
  assert.equal(inventory.forJob(other)[0].overrides.displayName, null);
  assert.equal(inventory.forJob(other)[0].ignored, false, 'ignore state must remain target-scoped');
  assert.equal(jobs.setResourceIgnored(other, latest.resource_id, false), false);
  assert.equal(jobs.setResourceIgnored(second, latest.resource_id, false), true);
  assert.equal(inventory.forJob(first)[0].ignored, false, 'unignore must update the resource across historical runs');
  assert.equal(jobs.setResourceOverrides(other, latest.resource_id, { displayName: 'Wrong target', notes: null }), false);
  assert.equal(db.prepare('SELECT count(*) AS total FROM resources').get()?.total, 2);
});

test('host relationships reconcile out-of-order target observations without claiming endpoint ownership', async t => {
  const db = fixture(t);
  const inventory = new DiscoveryInventory(db);
  const endpoint: Observation = {
    kind: 'http-endpoint', nativeKey: 'https://example.test/',
    detected: { outcome: 'responded', status: '200', serverHint: 'unknown', confidence: 'none' },
  };
  const jobs = new DiscoveryJobs(db, new Map([
    ['local', { run: async () => [unit('active')] }],
    ['platform', { run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
    ['http', { run: async () => [endpoint] }],
  ]));
  const id = jobs.create('alpha', ['local', 'http', 'platform']);
  await jobs.drain();
  const rows = inventory.forJob(id);
  const platform = rows.find(row => row.kind === 'platform')!;
  const service = rows.find(row => row.kind === 'systemd-service')!;
  const http = rows.find(row => row.kind === 'http-endpoint')!;
  assert.deepEqual(platform.relationships, [{ relatedResourceId: service.resource_id, relationship: 'hosts', direction: 'outgoing', evidence: 'same-registered-target' }]);
  assert.deepEqual(service.relationships, [{ relatedResourceId: platform.resource_id, relationship: 'hosts', direction: 'incoming', evidence: 'same-registered-target' }]);
  assert.deepEqual(http.relationships, []);
  assert.equal(db.prepare('SELECT count(*) AS total FROM resource_relationships').get()?.total, 1);

  const partial = jobs.create('alpha', ['local']);
  await jobs.drain();
  assert.deepEqual(inventory.forJob(partial)[0].relationships, [], 'prior jobs must not supply missing relationship evidence');
});

test('invalid provider output does not erase inventory from a successful stage', async t => {
  const db = fixture(t);
  const inventory = new DiscoveryInventory(db);
  const providers = new Map<string, DiscoveryProvider>([
    ['duplicate', { run: async () => [unit('active'), unit('failed')] }],
    ['platform', { run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
  ]);
  const jobs = new DiscoveryJobs(db, providers);
  const id = jobs.create('alpha', ['duplicate', 'platform']);
  await jobs.drain();
  assert.equal(jobs.read(id)?.job.state, 'partial');
  assert.deepEqual(inventory.forJob(id).map(row => row.kind), ['platform']);
});

test('observation writes roll back if stage completion cannot commit', async t => {
  const db = fixture(t);
  const jobs = new DiscoveryJobs(db, new Map([['systemd', { run: async () => [unit('active')] }]]));
  const id = jobs.create('alpha', ['systemd']);
  db.exec(`CREATE TRIGGER reject_completion BEFORE UPDATE ON stages WHEN NEW.state = 'succeeded'
    BEGIN SELECT RAISE(ABORT, 'test completion failure'); END`);
  await assert.rejects(jobs.drain(), /test completion failure/);
  assert.deepEqual(new DiscoveryInventory(db).forJob(id), []);
  assert.equal(db.prepare('SELECT count(*) AS total FROM resources').get()?.total, 0);
  assert.equal(jobs.read(id)?.stages[0].state, 'running');
});
