import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { DiscoveryJobs } from './jobs.js';
import { discoveryRouter } from './routes.js';
import { openDiscoveryDatabase } from './storage.js';

test('REST submission persists before waking the worker; reads do not drive progress', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-http-'));
  const db = openDiscoveryDatabase(dir);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const jobs = new DiscoveryJobs(db, new Map([['fixture', { run: () => held }]]));
  const app = express();
  app.use(express.json());
  app.use('/api/discovery', discoveryRouter(jobs, id => id === 'demo', () => { void jobs.drain(); },
    () => ({ mode: 'demo', targets: [{ id: 'demo', name: 'Demo host' }] })));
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
  assert.deepEqual(await eligible.json(), { mode: 'demo', targets: [{ id: 'demo', name: 'Demo host' }] });
  const post = (url: string, body: unknown) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await post(list, { targetId: 'missing', providers: ['fixture'] })).status, 404);
  assert.equal((await post(list, { targetId: 'demo', providers: ['other'] })).status, 400);
  assert.equal((await fetch(base + list + '?limit=101')).status, 400);
  const created = await post(list, { targetId: 'demo', providers: ['fixture'] });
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
});
