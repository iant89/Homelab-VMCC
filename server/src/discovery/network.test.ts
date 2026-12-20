import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DiscoveryJobs, type DiscoveryProvider } from './jobs.js';
import { networkProvider } from './network.js';
import { openDiscoveryDatabase } from './storage.js';

const interfaces = JSON.stringify([{ ifname: 'eth0', operstate: 'UP', address: '00:00:00:00:00:00', addr_info: [
  { family: 'inet6', local: 'FE80:0:0:0:0:0:0:1', prefixlen: 64 },
  { family: 'inet', local: '192.0.2.5', prefixlen: 24 },
] }]);
const listeners = [
  'tcp LISTEN 0 128 127.0.0.1:22 0.0.0.0:*',
  'udp UNCONN 0 0 [fe80::1]%eth0:53 [::]:*',
  'udp UNCONN 0 0 [fe80:0::1%eth0]:53 [::]:*',
  'tcp LISTEN 0 128 *:8080 *:*',
].join('\n');

test('network provider records bounded local metadata without resolving names or showing socket owners', async () => {
  const calls: string[][] = [];
  const provider = networkProvider(() => ({ async exec(argv, opts) {
    calls.push(argv);
    assert.deepEqual(opts, { timeoutMs: 10000, sudo: false, maxOutputBytes: 512 * 1024 });
    return { stdout: argv[0] === 'ip' ? interfaces : listeners, stderr: '', code: 0 };
  } }), id => id === 'eligible');
  await assert.rejects(provider.run('other'), /not enabled/);
  assert.deepEqual(calls, []);
  const result = await provider.run('eligible');
  assert.deepEqual(calls, [['ip', '-j', 'address', 'show'], ['ss', '-H', '-lntu']]);
  assert.deepEqual(result?.map(row => row.nativeKey), ['eth0', 'tcp:127.0.0.1:22', 'udp:fe80::1%eth0:53', 'tcp:*:8080']);
  assert.deepEqual(result?.[0].detected, { operState: 'UP', addresses: '192.0.2.5/24, fe80::1/64' });
  assert.equal(JSON.stringify(result).includes('00:00:00:00:00:00'), false);
});

test('repeat network discovery retains stable identities and failed collection preserves other results', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-network-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let invalid = false;
  const providers = new Map<string, DiscoveryProvider>([
    ['network', networkProvider(() => ({ exec: async argv => ({
      stdout: argv[0] === 'ip' ? interfaces : invalid ? 'tcp LISTEN 0 0 127.0.0.1:99999 *:*' : listeners,
      stderr: '', code: 0,
    }) }), () => true)],
    ['platform', { run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
  ]);
  const jobs = new DiscoveryJobs(db, providers);
  const first = jobs.create('linux', ['network']);
  await jobs.drain();
  const second = jobs.create('linux', ['network']);
  await jobs.drain();
  assert.equal(jobs.read(first)?.job.state, 'succeeded');
  assert.equal(jobs.readInventory(second)?.length, 4);
  assert.deepEqual(jobs.readInventory(first)?.map(row => row.resource_id), jobs.readInventory(second)?.map(row => row.resource_id));
  invalid = true;
  const partial = jobs.create('linux', ['network', 'platform']);
  await jobs.drain();
  assert.equal(jobs.read(partial)?.job.state, 'partial');
  assert.deepEqual(jobs.readInventory(partial)?.map(row => row.kind), ['platform']);
});
