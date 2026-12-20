import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const migrationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcc-vm-credentials-'));
process.env.VMCC_DATA_DIR = migrationDir;

test('credential vault encrypts secrets at rest, lists only metadata, and reopens with the same key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcc-vault-'));
  const { CredentialVault } = await import('./credentials.js');
  const masterKey = 'a'.repeat(64);
  const vault = new CredentialVault(dir, masterKey);
  const saved = vault.create({ name: 'Home SSH', username: 'admin', authMethod: 'password', password: 'never-write-in-plaintext' });
  assert.equal(saved.name, 'Home SSH');
  assert.equal(saved.hasPassword, true);
  assert.equal('password' in saved, false);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'credentials.vault'), 'utf8'), /never-write-in-plaintext/);

  const reopened = new CredentialVault(dir, masterKey);
  assert.deepEqual(reopened.list(), [saved]);
  assert.equal(reopened.get(saved.id)?.password, 'never-write-in-plaintext');
  assert.throws(() => new CredentialVault(dir, 'b'.repeat(64)), /Cannot open SSH credential vault/);
  assert.equal(reopened.remove(saved.id), true);
  assert.equal(reopened.list().length, 0);
});

test('switching from the generated vault key to an environment key re-encrypts without losing entries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcc-vault-rotate-'));
  const { CredentialVault } = await import('./credentials.js');
  const generated = new CredentialVault(dir, undefined);
  const saved = generated.create({ name: 'Ops key', username: 'ops', authMethod: 'agent' });
  assert.equal(fs.existsSync(path.join(dir, 'credentials.key')), true);
  const rotated = new CredentialVault(dir, 'c'.repeat(64));
  assert.equal(rotated.list()[0].id, saved.id);
  assert.equal(fs.existsSync(path.join(dir, 'credentials.key')), false);
  assert.equal(new CredentialVault(dir, 'c'.repeat(64)).list()[0].id, saved.id);
});

test('legacy VM secrets migrate out of vms.json and remain usable through the credential reference', async () => {
  const dir = migrationDir;
  fs.writeFileSync(path.join(dir, 'vms.json'), JSON.stringify({ vms: [{
    id: 'legacy', name: 'Legacy host', host: 'legacy.example', port: 22, username: 'operator',
    authMethod: 'password', password: 'legacy-password-value', useSudo: false,
  }] }));

  const { VmManager } = await import('./vms.js');
  const manager = new VmManager();
  const vm = manager.get('legacy')!;
  assert.ok(vm.credentialId);
  assert.throws(() => manager.removeCredential(vm.credentialId!), /assigned to one or more VMs/);
  assert.equal(vm.password, undefined);
  assert.equal(manager.listCredentials()[0].username, 'operator');
  const persisted = fs.readFileSync(path.join(dir, 'vms.json'), 'utf8');
  assert.doesNotMatch(persisted, /legacy-password-value/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'credentials.vault'), 'utf8'), /legacy-password-value/);
  const transport = manager.transport(vm) as unknown as { vm: { password?: string } };
  assert.equal(transport.vm.password, 'legacy-password-value');

  const restarted = new VmManager();
  assert.equal(restarted.listCredentials().length, 1, 'migration should be repeat-safe');
  assert.equal(restarted.get('legacy')?.credentialId, vm.credentialId);
});
