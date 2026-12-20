import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DiscoveryJobs, type DiscoveryProvider } from './jobs.js';
import { processProvider } from './process.js';
import { openDiscoveryDatabase } from './storage.js';

test('process inventory uses fixed name-only args, groups repeated names and does not persist unexpected lines', async () => {
  let calls = 0;
  let output = 'nginx\nnginx\nsshd\npython --token example\nTOKEN=sample\nkworker/0:1\n';
  const provider = processProvider(() => ({ async exec(argv, opts) {
    calls++;
    assert.deepEqual(argv, ['env', 'LC_ALL=C', 'ps', '-e', '-o', 'comm=']);
    assert.deepEqual(opts, { timeoutMs: 10_000, maxOutputBytes: 256 * 1024, sudo: false });
    return { stdout: output, stderr: '', code: 0 };
  } }), id => id === 'eligible');
  await assert.rejects(provider.run('other'), /not enabled/);
  assert.equal(calls, 0);
  const results = await provider.run('eligible');
  assert.deepEqual(results?.find(entry => entry.nativeKey === 'nginx')?.detected, { taskName: 'nginx', instances: '2' });
  assert.equal(results?.length, 3);
  assert.doesNotMatch(JSON.stringify(results), /example|sample|TOKEN/);
  output = 'ps\n'.repeat(16_385);
  await assert.rejects(provider.run('eligible'), /row limit/);
  output = 'x'.repeat(256 * 1024 + 1);
  await assert.rejects(provider.run('eligible'), /output limit/);
});

test('process group identity survives count changes and process failure preserves the platform result', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-process-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let output = 'nginx\n';
  let code = 0;
  const jobs = new DiscoveryJobs(db, new Map<string, DiscoveryProvider>([
    ['process', processProvider(() => ({ exec: async () => ({ stdout: output, stderr: '', code }) }), () => true)],
    ['platform', { run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
  ]));
  const first = jobs.create('linux', ['process']);
  await jobs.drain();
  output = 'nginx\nnginx\n';
  const second = jobs.create('linux', ['process']);
  await jobs.drain();
  const firstRow = jobs.readInventory(first)?.[0];
  const secondRow = jobs.readInventory(second)?.[0];
  assert.ok(firstRow && secondRow);
  assert.equal(firstRow.resource_id, secondRow.resource_id);
  assert.deepEqual(firstRow.detected, { taskName: 'nginx', instances: '1' });
  assert.deepEqual(secondRow.detected, { taskName: 'nginx', instances: '2' });
  code = 1;
  const partial = jobs.create('linux', ['platform', 'process']);
  await jobs.drain();
  assert.equal(jobs.read(partial)?.job.state, 'partial');
  assert.deepEqual(jobs.readInventory(partial)?.map(entry => entry.kind), ['platform']);
});
