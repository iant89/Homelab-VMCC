import { EventEmitter } from 'node:events';
import type { CredentialInput, CredentialSummary, VmConfig, VmInput, VmStatus } from '../../shared/types.js';
import { credentialVault } from './credentials.js';
import { MockTransport } from './mock.js';
import { SshTransport } from './ssh.js';
import { JsonStore } from './store.js';
import type { Transport } from './transport.js';

export const VM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const demoVms = (): VmConfig[] => [
  { id: 'saturn', name: 'Saturn', host: 'saturn.lab', port: 22, username: 'admin', authMethod: 'agent', useSudo: true, mock: { profile: 'infra' }, description: 'Docker & monitoring host' },
  { id: 'jupiter', name: 'Jupiter', host: 'jupiter.lab', port: 22, username: 'admin', authMethod: 'agent', useSudo: true, mock: { profile: 'media' }, description: 'Media server' },
  { id: 'earth', name: 'Earth', host: 'earth.lab', port: 22, username: 'admin', authMethod: 'agent', useSudo: true, mock: { profile: 'web' }, description: 'Reverse proxy' },
  { id: 'pluto', name: 'Pluto', host: 'pluto.lab', port: 22, username: 'admin', authMethod: 'agent', useSudo: true, mock: { profile: 'db', offlineAfterMs: 6000 }, description: 'Database server (offline demo)' },
];

export class VmManager extends EventEmitter {
  private store = new JsonStore<{ vms: VmConfig[] }>('vms.json', { vms: [] });
  private transports = new Map<string, Transport>();
  private statuses = new Map<string, VmStatus>();

  constructor() {
    super();
    if (!this.store.existed && process.env.VMCC_DEMO) {
      this.store.data.vms = demoVms();
      this.store.flush();
    }
    this.migrateCredentials();
  }

  private migrateCredentials() {
    let changed = false;
    for (const vm of this.store.data.vms) {
      if (vm.mock) continue;
      if (vm.credentialId) {
        const credential = credentialVault.get(vm.credentialId);
        if (!credential) throw new Error(`VM "${vm.name}" references a missing SSH credential (${vm.credentialId})`);
        this.applyCredential(vm, credential);
        changed = true;
      } else {
        const { password, passphrase } = vm;
        const credential = credentialVault.create({
          name: `${vm.name} SSH`, username: vm.username, authMethod: vm.authMethod ?? 'key',
          privateKeyPath: vm.privateKeyPath, password, passphrase,
        });
        vm.credentialId = credential.id;
        delete vm.password;
        delete vm.passphrase;
        changed = true;
      }
    }
    if (changed) this.store.flush();
  }

  private applyCredential(vm: VmConfig, credential: CredentialInput & { id: string }) {
    vm.credentialId = credential.id;
    vm.username = credential.username;
    vm.authMethod = credential.authMethod;
    vm.privateKeyPath = credential.privateKeyPath;
    delete vm.password;
    delete vm.passphrase;
  }

  listCredentials(): CredentialSummary[] { return credentialVault.list(); }

  createCredential(input: CredentialInput): CredentialSummary { return credentialVault.create(input); }

  removeCredential(id: string): boolean {
    if (this.store.data.vms.some(vm => vm.credentialId === id)) throw new Error('This credential is assigned to one or more VMs. Assign a different credential first.');
    return credentialVault.remove(id);
  }

  credentialFlags(vm: VmConfig): { hasPassword: boolean; hasPassphrase: boolean } {
    const credential = vm.credentialId ? credentialVault.get(vm.credentialId) : undefined;
    return { hasPassword: !!(credential?.password ?? vm.password), hasPassphrase: !!(credential?.passphrase ?? vm.passphrase) };
  }

  list(): VmConfig[] {
    return this.store.data.vms;
  }
  get(id: string): VmConfig | undefined {
    return this.store.data.vms.find((v) => v.id === id);
  }
  status(id: string): VmStatus {
    return this.statuses.get(id) ?? { state: 'unknown' };
  }

  setStatus(id: string, patch: Partial<VmStatus> & { state: VmStatus['state'] }) {
    const prev = this.status(id);
    const now = new Date().toISOString();
    const next: VmStatus = { ...prev, ...patch, checkedAt: now, error: patch.state === 'online' ? undefined : patch.error ?? prev.error };
    if (patch.state === 'online') next.lastOnlineAt = now;
    this.statuses.set(id, next);
    if (prev.state !== next.state) this.emit('status', id, next);
  }

  create(input: VmInput): VmConfig {
    const id = (input.id ?? input.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')).slice(0, 63);
    if (!VM_ID_RE.test(id)) throw new Error('Invalid VM id (use lowercase letters, digits, - and _)');
    if (this.get(id)) throw new Error(`A VM with id "${id}" already exists`);

    const { password, passphrase, credentialId, ...values } = input;
    let credential = credentialId ? credentialVault.get(credentialId) : undefined;
    if (credentialId && !credential) throw new Error('Selected SSH credential was not found');
    if (!input.mock && !credential) {
      const created = credentialVault.create({
        name: `${input.name} SSH`, username: input.username, authMethod: input.authMethod ?? 'key',
        privateKeyPath: input.privateKeyPath, password, passphrase,
      });
      credential = credentialVault.get(created.id);
    }
    const vm: VmConfig = { port: 22, authMethod: 'key', useSudo: false, ...values, id };
    if (credential) this.applyCredential(vm, credential);
    this.store.data.vms.push(vm);
    this.store.flush();
    this.emit('changed');
    return vm;
  }

  update(id: string, patch: Partial<VmInput>): VmConfig {
    const vm = this.get(id);
    if (!vm) throw new Error('VM not found');
    const { id: _ignore, credentialId, password, passphrase, username, authMethod, privateKeyPath, ...rest } = patch;
    if (credentialId) {
      const credential = credentialVault.get(credentialId);
      if (!credential) throw new Error('Selected SSH credential was not found');
      this.applyCredential(vm, credential);
    } else if (username !== undefined || authMethod !== undefined || privateKeyPath !== undefined || password !== undefined || passphrase !== undefined) {
      const previous = vm.credentialId ? credentialVault.get(vm.credentialId) : undefined;
      const credential = credentialVault.create({
        name: `${vm.name} SSH`, username: username ?? previous?.username ?? vm.username,
        authMethod: authMethod ?? previous?.authMethod ?? vm.authMethod,
        privateKeyPath: privateKeyPath ?? previous?.privateKeyPath ?? vm.privateKeyPath,
        password: password ?? previous?.password,
        passphrase: passphrase ?? previous?.passphrase,
      });
      const stored = credentialVault.get(credential.id)!;
      this.applyCredential(vm, stored);
    }
    Object.assign(vm, rest);
    this.dropTransport(id);
    this.store.flush();
    this.emit('changed');
    return vm;
  }

  remove(id: string): boolean {
    const i = this.store.data.vms.findIndex((v) => v.id === id);
    if (i < 0) return false;
    this.store.data.vms.splice(i, 1);
    this.dropTransport(id);
    this.statuses.delete(id);
    this.store.flush();
    this.emit('removed', id);
    this.emit('changed');
    return true;
  }

  transport(vm: VmConfig): Transport {
    let t = this.transports.get(vm.id);
    if (!t) {
      const credential = vm.credentialId ? credentialVault.get(vm.credentialId) : undefined;
      if (vm.credentialId && !credential) throw new Error('The VM SSH credential is missing from the credential vault');
      const runtimeVm: VmConfig = credential ? {
        ...vm, username: credential.username, authMethod: credential.authMethod,
        privateKeyPath: credential.privateKeyPath, password: credential.password, passphrase: credential.passphrase,
      } : vm;
      t = vm.mock ? new MockTransport(vm) : new SshTransport(runtimeVm);
      this.transports.set(vm.id, t);
    }
    return t;
  }

  dropTransport(id: string) {
    this.transports.get(id)?.dispose();
    this.transports.delete(id);
  }

  /** Verify SSH reachability and update the VM's connection status. */
  async check(id: string): Promise<VmStatus> {
    const vm = this.get(id);
    if (!vm) throw new Error('VM not found');
    try {
      const r = await this.transport(vm).exec(['true'], { timeoutMs: 10000 });
      if (r.code !== 0) throw new Error(`remote check exited with ${r.code}`);
      this.setStatus(id, { state: 'online' });
    } catch (e) {
      this.dropTransport(id);
      this.setStatus(id, { state: 'offline', error: (e as Error).message });
    }
    return this.status(id);
  }
}
