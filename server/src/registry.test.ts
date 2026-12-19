import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.VMCC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcc-'));

test('registry: identity, metadata survival, disappearance, unreachable VMs', async () => {
  const { VmManager } = await import('./vms.js');
  const { ServiceRegistry } = await import('./registry.js');
  const { mockRemoveUnit } = await import('./mock.js');
  const vms = new VmManager();
  vms.create({ id: 'a', name: 'A', host: 'a.lab', username: 'u', authMethod: 'agent', mock: { profile: 'web' } });
  vms.create({ id: 'b', name: 'B', host: 'b.lab', username: 'u', authMethod: 'agent', mock: { profile: 'web' } });
  vms.create({ id: 'c', name: 'C', host: 'c.lab', username: 'u', authMethod: 'agent', mock: { profile: 'web', offline: true } });
  const reg = new ServiceRegistry(vms);
  await reg.discoverAll();

  // same unit on two VMs = two distinct services, no duplicates
  const nginx = reg.list().filter((s) => s.unitName === 'nginx.service');
  assert.deepEqual(nginx.map((s) => s.id).sort(), ['a:nginx.service', 'b:nginx.service']);
  await reg.discoverAll();
  assert.equal(reg.list().filter((s) => s.id === 'a:nginx.service').length, 1);

  // user metadata is independent from discovery
  reg.updateConfig('a:nginx.service', { displayName: 'Edge Proxy', tags: ['Web', 'web ', ''], notes: 'n', url: { port: 8080, path: 'status' } });
  mockRemoveUnit('a', 'nginx.service');
  await reg.discoverVm('a');
  let s = reg.get('a:nginx.service')!;
  assert.equal(s.available, false, 'vanished unit flagged, not deleted');
  assert.equal(s.displayName, 'Edge Proxy');
  assert.deepEqual(s.tags, ['Web', 'web']);
  assert.equal(s.serviceUrl, 'http://a.lab:8080/status');
  assert.equal(reg.get('b:nginx.service')!.displayName, 'Nginx', 'other VM untouched');
  await assert.rejects(reg.operate('a:nginx.service', 'restart'), /no longer exists/);

  // bad URL rejected
  assert.throws(() => reg.updateConfig('b:nginx.service', { url: { urlOverride: 'file:///etc/passwd' } }), /Invalid service URL/);

  // lifecycle re-reads real state; unreachable VM refuses operations
  const r = await reg.operate('b:nginx.service', 'stop');
  assert.equal(r.service.activeState, 'inactive');
  assert.equal(reg.summary().stopped >= 1, true);
  assert.equal(vms.status('c').state, 'offline');
  assert.equal(reg.summary().vmsUnreachable, 1);
  await assert.rejects(reg.operate('b:nginx.service', 'start').then(() => reg.operate('c:nginx.service', 'stop')), /unreachable|not found/i);
});
