import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clusterResourceGuests, proxmoxGuestAddresses } from './proxmox.js';

test('Proxmox cluster resources map visible QEMU/LXC guests and ignore non-guest or malformed rows', () => {
  const guests = clusterResourceGuests([
    { type: 'node', node: 'pve-a', status: 'online' },
    { type: 'qemu', vmid: 101, node: 'pve-a', name: 'web', status: 'running', maxcpu: 4, maxmem: 4096, maxdisk: 1024 },
    { type: 'lxc', vmid: '102', node: 'pve-b', status: 'stopped' },
    { type: 'qemu', vmid: 'bad', node: 'pve-a', name: 'invalid' },
    { type: 'storage', vmid: 103, node: 'pve-a', name: 'not a VM' },
  ], 'connection-id', 'PVE');
  assert.deepEqual(guests, [
    { connectionId: 'connection-id', connectionName: 'PVE', node: 'pve-a', vmid: 101, type: 'qemu', name: 'web', status: 'running', cpus: 4, maxmem: 4096, maxdisk: 1024 },
    { connectionId: 'connection-id', connectionName: 'PVE', node: 'pve-b', vmid: 102, type: 'lxc', name: 'Container 102', status: 'stopped', cpus: undefined, maxmem: undefined, maxdisk: undefined },
  ]);
  assert.deepEqual(clusterResourceGuests([], 'connection-id', 'PVE'), []);
  assert.deepEqual(clusterResourceGuests({ data: [] }, 'connection-id', 'PVE'), []);
});

test('Proxmox guest IP extraction accepts QEMU-agent and LXC interface formats and filters non-routable addresses', () => {
  const qemu = proxmoxGuestAddresses({ result: [
    { name: 'lo', 'ip-addresses': [{ 'ip-address': '127.0.0.1', 'ip-address-type': 'ipv4' }] },
    { name: 'eth0', 'ip-addresses': [
      { 'ip-address': '192.168.1.50/24', 'ip-address-type': 'ipv4' },
      { 'ip-address': 'fe80::1%eth0/64', 'ip-address-type': 'ipv6' },
      { 'ip-address': '2001:db8::5/64', 'ip-address-type': 'ipv6' },
    ] },
  ] });
  assert.deepEqual(qemu, ['192.168.1.50', '2001:db8::5']);

  const lxc = proxmoxGuestAddresses([
    { name: 'lo', inet: '127.0.0.1/8', inet6: '::1/128' },
    { name: 'eth0', inet: '10.2.3.4/24', inet6: 'fe80::2/64' },
  ]);
  assert.deepEqual(lxc, ['10.2.3.4']);
});
