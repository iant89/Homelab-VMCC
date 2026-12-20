import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DiscoveryJobs, type DiscoveryProvider } from './jobs.js';
import { openDiscoveryDatabase } from './storage.js';
import type { Observation } from './inventory.js';

const platform = (architecture: string): Observation => ({
  kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture },
});
const service = (unit: string, activeState = 'active'): Observation => ({
  kind: 'systemd-service', nativeKey: `${unit}.service`,
  detected: { loadState: 'loaded', activeState, subState: 'running', enabledState: 'enabled' },
});

test('historical comparison reports changes and disappearance only for complete provider snapshots', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-history-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let observations: readonly Observation[] = [platform('x86_64'), service('old-worker')];
  let partial = false;
  let fail = false;
  const provider: DiscoveryProvider = {
    async runWithStatus() {
      if (fail) throw new Error('simulated provider failure');
      return { observations, partial };
    },
    async run() { return undefined; },
  };
  const jobs = new DiscoveryJobs(db, new Map([['fixture', provider]]));
  async function run() {
    const id = jobs.create('target', ['fixture']);
    await jobs.drain();
    return id;
  }

  const first = await run();
  const initial = jobs.readComparison(first)![0];
  assert.equal(initial.comparable, true);
  assert.equal(initial.previousJobId, null);
  assert.ok(initial.changes.every(change => change.status === 'first-seen'));

  observations = [platform('aarch64'), service('new-worker', 'inactive')];
  const second = await run();
  const comparison = jobs.readComparison(second)![0];
  assert.equal(comparison.previousJobId, first);
  const changedPlatform = comparison.changes.find(change => change.status === 'changed');
  assert.deepEqual(changedPlatform?.changedFields, ['architecture']);
  assert.equal(comparison.changes.filter(change => change.status === 'added').length, 1);
  assert.deepEqual(comparison.notSeen.map(row => row.nativeKey), ['old-worker.service']);

  partial = true;
  observations = [platform('aarch64')];
  const partialRun = await run();
  const partialComparison = jobs.readComparison(partialRun)![0];
  assert.equal(partialComparison.comparable, false);
  assert.equal(partialComparison.reason, 'partial-results');
  assert.deepEqual(partialComparison.notSeen, []);

  partial = false;
  observations = [platform('aarch64'), service('new-worker', 'inactive')];
  const completeAgain = await run();
  const recoveredComparison = jobs.readComparison(completeAgain)![0];
  assert.equal(recoveredComparison.previousJobId, second, 'partial snapshots must not become a comparison baseline');
  assert.ok(recoveredComparison.changes.every(change => change.status === 'unchanged'));

  fail = true;
  const failedRun = await run();
  const failedComparison = jobs.readComparison(failedRun)![0];
  assert.equal(failedComparison.comparable, false);
  assert.equal(failedComparison.reason, 'stage-incomplete');
  assert.deepEqual(failedComparison.notSeen, []);
});
