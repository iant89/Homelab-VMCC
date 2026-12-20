import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { dockerProvider } from './docker.js';
import { DiscoveryJobs, type DiscoveryProvider } from './jobs.js';
import { openDiscoveryDatabase } from './storage.js';

const id = 'a'.repeat(64);
const fixture = { id, containerName: 'web', image: 'example.test/web:v1', state: 'running', ports: '0.0.0.0:8080->80/tcp, [::]:8080->80/tcp' };

test('Docker discovery uses a fixed local, non-privileged listing and rejects unexpected fields', async () => {
  let output = JSON.stringify(fixture);
  let calls = 0;
  const provider = dockerProvider(() => ({ async exec(argv, opts) {
    calls++;
    assert.deepEqual(argv.slice(0, -1), [
      'env', '-u', 'DOCKER_HOST', '-u', 'DOCKER_CONTEXT', 'docker', '--host', 'unix:///var/run/docker.sock',
      'container', 'ls', '--all', '--no-trunc', '--format',
    ]);
    assert.doesNotMatch(argv.at(-1)!, /\.Command|\.Labels|\.Env|\.Mounts/);
    assert.deepEqual(opts, { timeoutMs: 10_000, maxOutputBytes: 512 * 1024, sudo: false });
    return { stdout: output, stderr: '', code: 0 };
  } }), target => target === 'approved');
  await assert.rejects(provider.run('unapproved'), /not enabled/);
  assert.equal(calls, 0);
  const { id: _, ...detected } = fixture;
  assert.deepEqual(await provider.run('approved'), [{ kind: 'docker-container', nativeKey: id, detected }]);
  output = JSON.stringify({ ...fixture, Env: ['SECRET=example'] });
  await assert.rejects(provider.run('approved'));
  output = 'x'.repeat(512 * 1024 + 1);
  await assert.rejects(provider.run('approved'), /output limit/);
});

test('Docker identities survive renames and a Docker failure preserves platform inventory', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-docker-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let name = 'web';
  let failed = false;
  const jobs = new DiscoveryJobs(db, new Map<string, DiscoveryProvider>([
    ['docker', dockerProvider(() => ({ exec: async () => ({ stdout: failed ? '' : JSON.stringify({ ...fixture, containerName: name }), stderr: '', code: failed ? 1 : 0 }) }), target => target === 'approved')],
    ['platform', { run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
  ]));
  assert.throws(() => jobs.create('unapproved', ['docker']), /Invalid discovery target or provider/);
  const first = jobs.create('approved', ['docker']);
  await jobs.drain();
  name = 'renamed';
  const second = jobs.create('approved', ['docker']);
  await jobs.drain();
  const before = jobs.readInventory(first)?.[0];
  const after = jobs.readInventory(second)?.[0];
  assert.equal(before?.name, 'web');
  assert.equal(after?.name, 'renamed');
  assert.equal(before?.resource_id, after?.resource_id);
  failed = true;
  const partial = jobs.create('approved', ['docker', 'platform']);
  await jobs.drain();
  assert.equal(jobs.read(partial)?.job.state, 'partial');
  assert.deepEqual(jobs.readInventory(partial)?.map(row => row.kind), ['platform']);
  assert.equal(jobs.readInventory(second)?.[0].resource_id, before?.resource_id);
});
