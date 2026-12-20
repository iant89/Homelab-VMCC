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

test('retention bounds terminal history but preserves active work, imported provenance, and user review data', async t => {
  const db = fixture(t)();
  const protectedProvenance = { jobIds: new Set(['imported-job']), resourceIds: new Set([1]) };
  const jobs = new DiscoveryJobs(db, new Map(), () => protectedProvenance, { maxCompletedJobs: 1, maxAgeMs: 100 });
  db.exec(`INSERT INTO jobs VALUES
    ('imported-job','target','succeeded',NULL,1,1),
    ('old-job','target','failed',NULL,2,2),
    ('recent-job','target','succeeded',NULL,950,950),
    ('newest-job','target','partial',NULL,960,960),
    ('active-job','target','running',NULL,1,1);
    INSERT INTO stages (job_id,position,provider_id,state) VALUES
      ('imported-job',0,'fixture','succeeded'),('old-job',0,'fixture','failed'),
      ('recent-job',0,'fixture','succeeded'),('newest-job',0,'fixture','succeeded'),
      ('active-job',0,'fixture','running');
    INSERT INTO resources VALUES
      (1,'target','systemd','systemd-service','imported.service',1,1),
      (2,'target','systemd','systemd-service','old.service',2,2),
      (3,'target','systemd','systemd-service','new.service',960,960),
      (4,'target','systemd','systemd-service','user-review.service',1,1);
    INSERT INTO observations VALUES (1,'imported-job',0,'imported.service','{}',1);
    INSERT INTO observations VALUES (2,'recent-job',0,'old.service','{}',950);
    INSERT INTO observations VALUES (3,'newest-job',0,'new.service','{}',960);
    INSERT INTO resource_overrides VALUES (4,'Important service',NULL);`);
  const result = jobs.pruneHistory(1000);
  assert.deepEqual(result, { jobs: 2, resources: 1 });
  assert.equal(jobs.read('imported-job')?.job.state, 'succeeded', 'import source job survives age retention');
  assert.equal(jobs.read('newest-job')?.job.state, 'partial', 'most recent completed job survives count retention');
  assert.equal(jobs.read('active-job')?.job.state, 'running', 'active job is never pruned');
  assert.equal(jobs.read('old-job'), undefined);
  assert.equal(jobs.read('recent-job'), undefined);
  assert.equal(db.prepare('SELECT count(*) AS total FROM resources WHERE id = 1').get()?.total, 1);
  assert.equal(db.prepare('SELECT count(*) AS total FROM resources WHERE id = 2').get()?.total, 0);
  assert.equal(db.prepare('SELECT display_name FROM resource_overrides WHERE resource_id = 4').get()?.display_name, 'Important service');
});

test('unreachable target fixture keeps successful stages and exposes no transport details', async t => {
  const jobs = new DiscoveryJobs(fixture(t)(), new Map([
    ['platform', { run: async () => [{ kind: 'platform' as const, nativeKey: 'host' as const, detected: { os: 'linux' as const, architecture: 'x86_64' } }] }],
    ['docker', { run: async () => { throw new Error('connect ECONNREFUSED 10.0.0.25:22; password=do-not-log'); } }],
  ]));
  const id = jobs.create('fixture-unreachable', ['platform', 'docker']);
  await jobs.drain();
  assert.equal(jobs.read(id)?.job.state, 'partial');
  assert.deepEqual(jobs.read(id)?.stages.map(stage => stage.state), ['succeeded', 'failed']);
  assert.deepEqual(jobs.readInventory(id)?.map(row => row.kind), ['platform']);
  const detail = JSON.stringify(jobs.read(id));
  assert.doesNotMatch(detail, /10\.0\.0\.25|do-not-log|ECONNREFUSED/);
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
