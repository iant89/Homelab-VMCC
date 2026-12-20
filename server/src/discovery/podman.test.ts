import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { podmanProvider } from './podman.js';
import { DiscoveryJobs, type DiscoveryProvider } from './jobs.js';
import { openDiscoveryDatabase } from './storage.js';

const id = 'b'.repeat(64);
const listing = `${id}\tapi\tregistry.example/api:v2\trunning\t127.0.0.1:8080->80/tcp`;

test('Podman collection uses fixed local read-only commands and records rootless scope only', async () => {
  const calls: string[][] = [];
  let scope = 'true';
  const provider = podmanProvider(() => ({ async exec(argv, opts) {
    calls.push(argv);
    assert.deepEqual(opts, { timeoutMs: 10_000, maxOutputBytes: argv.includes('info') ? 64 : 512 * 1024, sudo: false });
    if (argv.includes('info')) return { stdout: scope, stderr: '', code: 0 };
    return { stdout: listing, stderr: '', code: 0 };
  } }), target => target === 'allowed');
  await assert.rejects(provider.run('unapproved'), /not enabled/);
  assert.deepEqual(await provider.run('allowed'), [{
    kind: 'podman-container', nativeKey: id,
    detected: { containerName: 'api', image: 'registry.example/api:v2', state: 'running', ports: '127.0.0.1:8080->80/tcp', scope: 'rootless' },
  }]);
  assert.deepEqual(calls[0], ['env', '-u', 'CONTAINER_HOST', '-u', 'CONTAINER_CONNECTION', 'LC_ALL=C', 'podman', 'info', '--format', '{{.Host.Security.Rootless}}']);
  assert.deepEqual(calls[1].slice(0, -1), ['env', '-u', 'CONTAINER_HOST', '-u', 'CONTAINER_CONNECTION', 'LC_ALL=C', 'podman', 'ps', '--all', '--no-trunc', '--format']);
  assert.equal(calls[1].at(-1), '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Ports}}');
  assert.doesNotMatch(calls[1].at(-1)!, /Command|Labels|Env|Mounts/);
  scope = 'false';
  const rootful = await provider.run('allowed');
  assert.ok(Array.isArray(rootful));
  assert.equal((rootful[0].detected as { scope?: string }).scope, 'rootful');
  scope = 'unexpected';
  await assert.rejects(provider.run('allowed'), /security scope/);
});

test('Podman identities remain stable across scope/count changes and failures preserve other stages', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-podman-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let failed = false;
  let scope = 'true';
  const providers = new Map<string, DiscoveryProvider>([
    ['podman', podmanProvider(() => ({ exec: async argv => argv.includes('info')
      ? { stdout: scope, stderr: '', code: 0 }
      : { stdout: failed ? '' : listing, stderr: '', code: failed ? 1 : 0 } }), target => target === 'allowed')],
    ['platform', { run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
  ]);
  const jobs = new DiscoveryJobs(db, providers);
  const first = jobs.create('allowed', ['podman']);
  await jobs.drain();
  scope = 'false';
  const second = jobs.create('allowed', ['podman']);
  await jobs.drain();
  assert.equal(jobs.readInventory(first)?.[0].resource_id, jobs.readInventory(second)?.[0].resource_id);
  assert.equal((jobs.readInventory(second)?.[0].detected as { scope: string }).scope, 'rootful');
  failed = true;
  const partial = jobs.create('allowed', ['podman', 'platform']);
  await jobs.drain();
  assert.equal(jobs.read(partial)?.job.state, 'partial');
  assert.deepEqual(jobs.readInventory(partial)?.map(row => row.kind), ['platform']);
});
