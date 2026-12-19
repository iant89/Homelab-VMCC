import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { DiscoveryJobs } from './jobs';
import { openDiscoveryDatabase } from './storage';

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-jobs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return () => {
    const db = openDiscoveryDatabase(dir);
    t.after(() => { if (db.isOpen) db.close(); });
    return db;
  };
}

test('drain is single-flight; pause waits for a stage and cancel does not rerun it', async t => {
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const jobs = new DiscoveryJobs(fixture(t)(), new Map([
    ['first', { run: async () => { started(); await hold; } }],
    ['second', { run: async () => assert.fail('cancelled stage ran') }],
  ]));
  const id = jobs.create('target', ['first', 'second']);
  const drain = jobs.drain();
  assert.equal(jobs.drain(), drain);
  await entered;
  assert.equal(jobs.control(id, 'pause'), true);
  assert.equal(jobs.control(id, 'pause'), false);
  assert.equal(jobs.read(id)?.job.state, 'running');
  release();
  await drain;
  assert.equal(jobs.read(id)?.job.state, 'paused');
  assert.equal(jobs.control(id, 'resume'), true);
  assert.equal(jobs.control(id, 'resume'), false);
  assert.equal(jobs.control(id, 'cancel'), true);
  assert.equal(jobs.control(id, 'cancel'), false);
  await jobs.drain();
  assert.deepEqual(jobs.read(id)?.stages.map(s => s.state), ['succeeded', 'cancelled']);
});

test('startup preserves completed stages and retries only safe interrupted stages within budget', async t => {
  const open = fixture(t);
  for (const [retryInterrupted, attempts, expected] of [[true, 1, 'succeeded'], [true, 2, 'partial'], [false, 1, 'partial']] as const) {
    const calls: string[] = [];
    const handlers = new Map([
      ['done', { run: async () => { calls.push('done'); } }],
      ['interrupted', { retryInterrupted, run: async () => { calls.push('interrupted'); } }],
    ]);
    const db = open();
    const id = new DiscoveryJobs(db, handlers).create('target', ['done', 'interrupted']);
    db.prepare("UPDATE jobs SET state='running' WHERE id=?").run(id);
    db.prepare("UPDATE stages SET state='succeeded', attempts=1 WHERE job_id=? AND position=0").run(id);
    db.prepare("UPDATE stages SET state='running', attempts=? WHERE job_id=? AND position=1").run(attempts, id);
    db.close();
    const recovered = new DiscoveryJobs(open(), handlers);
    await recovered.drain();
    assert.equal(recovered.read(id)?.job.state, expected);
    assert.deepEqual(calls, expected === 'succeeded' ? ['interrupted'] : []);
  }
});

test('provider failure preserves other stage outcomes and does not persist raw errors', async t => {
  const jobs = new DiscoveryJobs(fixture(t)(), new Map([
    ['fail', { run: async () => { throw new Error('raw sensitive text'); } }],
    ['pass', { run: async () => {} }],
  ]));
  const id = jobs.create('target', ['fail', 'pass']);
  await jobs.drain();
  const result = jobs.read(id);
  assert.equal(result?.job.state, 'partial');
  assert.deepEqual(result?.stages.map(s => s.state), ['failed', 'succeeded']);
  assert.doesNotMatch(JSON.stringify(result), /raw sensitive text/);
});
