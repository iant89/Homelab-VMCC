import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { approvedProbeUrls, createEndpointProbe } from './endpoint-probe.js';
import { httpIdentificationProvider } from './http-identification.js';
import { DiscoveryInventory } from './inventory.js';
import { DiscoveryJobs, type DiscoveryProvider } from './jobs.js';
import { openDiscoveryDatabase } from './storage.js';

const allowedUrl = 'http://192.168.1.50/status';
const otherUrl = 'http://192.168.1.51/status';
const unapproved = 'http://192.168.1.52/status';

test('HTTP identification tests only distinct saved approved URLs for the selected target', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-http-identification-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const inventory = new DiscoveryInventory(db);
  const approved = approvedProbeUrls(`${allowedUrl},${otherUrl}`);
  const calls: string[] = [];
  const check = createEndpointProbe(approved, async (url, _timeout, includeHint) => {
    assert.equal(includeHint, true);
    calls.push(url.href);
    return { outcome: 'responded', statusCode: 200, serverHint: 'nginx' };
  });
  const providers = new Map<string, DiscoveryProvider>([
    ['platform', { run: async () => [{ kind: 'platform', nativeKey: 'host', detected: { os: 'linux', architecture: 'x86_64' } }] }],
    ['systemd', { run: async () => [{ kind: 'systemd-service', nativeKey: 'example.service', detected: { loadState: 'loaded', activeState: 'active', subState: 'running', enabledState: 'enabled' } }] }],
    ['http', httpIdentificationProvider(id => inventory.approvedEndpoints(id, approved), check, id => id === 'one')],
  ]);
  const jobs = new DiscoveryJobs(db, providers);
  const first = jobs.create('one', ['platform', 'systemd']);
  const other = jobs.create('two', ['platform']);
  await jobs.drain();
  const firstId = jobs.readInventory(first)![0].resource_id;
  const unitId = jobs.readInventory(first)![1].resource_id;
  const otherId = jobs.readInventory(other)![0].resource_id;
  jobs.setResourceOverrides(first, firstId, { notes: null, displayName: null, endpointUrl: unapproved });
  jobs.setResourceOverrides(other, otherId, { notes: null, displayName: null, endpointUrl: otherUrl });
  const empty = jobs.create('one', ['http']);
  await jobs.drain();
  assert.deepEqual(jobs.readInventory(empty), []);
  assert.deepEqual(calls, []);
  assert.throws(() => jobs.create('two', ['http']), /Invalid discovery target or provider/);
  jobs.setResourceOverrides(first, firstId, { notes: null, displayName: null, endpointUrl: allowedUrl });
  jobs.setResourceOverrides(first, unitId, { notes: null, displayName: null, endpointUrl: allowedUrl });
  const run = jobs.create('one', ['http']);
  await jobs.drain();
  jobs.setResourceOverrides(first, unitId, { notes: null, displayName: null, endpointUrl: null });
  const repeat = jobs.create('one', ['http']);
  await jobs.drain();
  assert.deepEqual(calls, [allowedUrl, allowedUrl]);
  const [observation] = jobs.readInventory(run)!;
  assert.equal(observation.kind, 'http-endpoint');
  assert.deepEqual(observation.detected, { outcome: 'responded', status: '200', serverHint: 'nginx', confidence: 'low' });
  assert.deepEqual(observation.endpointSources, [
    { resourceId: firstId, kind: 'platform', nativeKey: 'host' },
    { resourceId: unitId, kind: 'systemd-service', nativeKey: 'example.service' },
  ]);
  const later = jobs.readInventory(repeat)![0];
  assert.equal(later.resource_id, observation.resource_id);
  assert.deepEqual(later.endpointSources, [{ resourceId: firstId, kind: 'platform', nativeKey: 'host' }]);
});

test('identification is bounded and records transport failures without implying a product', async () => {
  let probed = 0;
  const probe = async () => { probed++; return { outcome: 'timeout' as const }; };
  const tooMany = httpIdentificationProvider(() => Array.from({ length: 9 }, (_, i) => ({ url: `${allowedUrl}/${i}`, resourceIds: [] })), probe, () => true);
  await assert.rejects(tooMany.run('host'), /eight approved endpoints/);
  assert.equal(probed, 0);
  const check = httpIdentificationProvider(() => [{ url: allowedUrl, resourceIds: [] }, { url: allowedUrl, resourceIds: [] }], probe, () => true);
  const rows = await check.run('host');
  assert.equal(probed, 1);
  assert.deepEqual(rows?.[0]?.detected, { outcome: 'timeout', status: 'unknown', serverHint: 'unknown', confidence: 'none' });
});
