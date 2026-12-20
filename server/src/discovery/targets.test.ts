import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoveryAllowlist, discoveryTargetAllowed, kubernetesDiscoveryContexts, proxmoxDiscoveryAllowlist, proxmoxGuestSshMappings } from './targets.js';

test('Proxmox discovery allowlist accepts only registered-connection UUID syntax and fails closed', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  assert.deepEqual([...proxmoxDiscoveryAllowlist(id)], [id]);
  for (const input of [`${id},bad`, `${id},`, `${id},,${id}`, 'https://pve.example']) {
    const warnings: string[] = [];
    assert.equal(proxmoxDiscoveryAllowlist(input, warning => warnings.push(warning)).size, 0);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Proxmox discovery disabled/);
    assert.ok(!warnings[0].includes(input));
  }
});

test('guest SSH mappings require exact Proxmox guest identity and registered-style VM target IDs', () => {
  const connection = '01234567-89ab-cdef-0123-456789abcdef';
  assert.deepEqual(proxmoxGuestSshMappings(`${connection}:qemu:101=linux-vm,${connection}:lxc:102=dns`), [
    { connectionId: connection, guestType: 'qemu', vmid: '101', targetId: 'linux-vm' },
    { connectionId: connection, guestType: 'lxc', vmid: '102', targetId: 'dns' },
  ]);
  for (const input of [`${connection}:qemu:101=10.0.0.2`, `${connection}:qemu:101=linux-vm,${connection}:qemu:101=other`, `${connection}:qemu:0=linux-vm`]) {
    const warnings: string[] = [];
    assert.deepEqual(proxmoxGuestSshMappings(input, warning => warnings.push(warning)), []);
    assert.equal(warnings.length, 1);
    assert.ok(!warnings[0].includes(input));
  }
});

test('SSH discovery is default-deny and demo mode cannot authorize real targets', () => {
  assert.equal(discoveryAllowlist(undefined).size, 0);
  assert.deepEqual([...discoveryAllowlist('linux')], ['linux']);
  const allowed = discoveryAllowlist('linux, backup,linux');
  assert.equal(discoveryTargetAllowed('linux', {}, false, allowed), true);
  assert.equal(discoveryTargetAllowed('other', {}, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', undefined, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', { mock: {} }, false, allowed), false);
  assert.equal(discoveryTargetAllowed('linux', {}, true, allowed), false);
  assert.equal(discoveryTargetAllowed('mock', { mock: {} }, true, allowed), true);
});


test('Kubernetes context mappings require unique registered-style SSH targets and safe context names', () => {
  assert.deepEqual(kubernetesDiscoveryContexts('linux=k3s-prod,backup=cluster:west_2'), [
    { targetId: 'linux', context: 'k3s-prod' },
    { targetId: 'backup', context: 'cluster:west_2' },
  ]);
  for (const input of ['linux=ctx,linux=other', '192.0.2.5=ctx', 'linux=ctx;touch', 'linux=']) {
    const warnings: string[] = [];
    assert.deepEqual(kubernetesDiscoveryContexts(input, message => warnings.push(message)), []);
    assert.equal(warnings.length, 1);
    assert.ok(!warnings[0].includes(input));
  }
  assert.deepEqual(kubernetesDiscoveryContexts(undefined), []);
});

test('malformed optional configuration disables all SSH discovery without throwing or logging the input', () => {
  for (const input of ['linux,192.0.2.1', 'linux,', 'linux,,backup', '"linux"', 'Linux Host']) {
    const warnings: string[] = [];
    const ids = discoveryAllowlist(input, message => warnings.push(message));
    assert.equal(ids.size, 0);
    assert.equal(discoveryTargetAllowed('linux', {}, false, ids), false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /SSH discovery disabled: VMCC_DISCOVERY_SSH_TARGETS/);
    assert.ok(!warnings[0].includes(input));
  }
});
