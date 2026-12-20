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
  assert.equal(inventory.forJob(other)[0].overrides.displayName, null);
  assert.equal(jobs.setResourceOverrides(other, latest.resource_id, { displayName: 'Wrong target', notes: null }), false);
  assert.equal(db.prepare('SELECT count(*) AS total FROM resources').get()?.total, 2);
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
