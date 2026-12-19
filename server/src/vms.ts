import { EventEmitter } from 'node:events';
import type { VmConfig, VmInput, VmStatus } from '../../shared/types.js';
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
    const vm: VmConfig = { port: 22, authMethod: 'key', useSudo: false, ...input, id };
    this.store.data.vms.push(vm);
    this.store.flush();
    this.emit('changed');
    return vm;
  }

  update(id: string, patch: Partial<VmInput>): VmConfig {
    const vm = this.get(id);
    if (!vm) throw new Error('VM not found');
    const { id: _ignore, ...rest } = patch;
    for (const k of ['password', 'passphrase'] as const) if (rest[k] === '') delete rest[k]; // empty = keep existing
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
      t = vm.mock ? new MockTransport(vm) : new SshTransport(vm);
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
