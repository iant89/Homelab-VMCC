import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { Client, type ConnectConfig } from 'ssh2';
import type { VmConfig } from '../../shared/types.js';
import { JsonStore } from './store.js';
import { buildCommand, type ExecOptions, type ExecResult, type ShellHandle, type StreamHandle, type Transport } from './transport.js';

/** Trust-on-first-use host key store: first key is pinned, later mismatches are rejected. */
const knownHosts = new JsonStore<Record<string, string>>('known-hosts.json', {});

export function forgetHostKey(host: string, port: number) {
  delete knownHosts.data[`${host}:${port}`];
  knownHosts.flush();
}

const MAX_CONCURRENT_CHANNELS = 6;

class Semaphore {
  private waiters: Array<() => void> = [];
  private active = 0;
  constructor(private limit: number) {}
  async acquire(timeoutMs: number) {
    if (this.active < this.limit) { this.active++; return; }
    await new Promise<void>((resolve, reject) => {
      const grant = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(grant);
        if (index !== -1) this.waiters.splice(index, 1);
        reject(new Error('SSH channel queue timed out'));
      }, timeoutMs);
      this.waiters.push(grant);
    });
  }
  release() {
    const next = this.waiters.shift();
    if (next) next(); // Transfer the active slot directly to the queued caller.
    else this.active--;
  }

}

/** One long-lived, multiplexed SSH connection per VM, shared by discovery, actions, logs and terminals. */
export class SshTransport implements Transport {
  private client?: Client;
  private connecting?: Promise<Client>;
  private sem = new Semaphore(MAX_CONCURRENT_CHANNELS);
  private disposed = false;

  constructor(private vm: VmConfig) {}

  private buildConfig(): ConnectConfig {
    const vm = this.vm;
    const cfg: ConnectConfig = {
      host: vm.host,
      port: vm.port,
      username: vm.username,
      readyTimeout: 8000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      hostVerifier: (key: Buffer) => {
        const fp = crypto.createHash('sha256').update(key).digest('base64');
        const id = `${vm.host}:${vm.port}`;
        const known = knownHosts.data[id];
        if (!known) {
          knownHosts.data[id] = fp;
          knownHosts.save();
          return true;
        }
        return known === fp;
      },
    };
    if (vm.authMethod === 'key') {
      if (!vm.privateKeyPath) throw new Error('No private key path configured');
      const p = vm.privateKeyPath.replace(/^~(?=$|\/)/, os.homedir());
      cfg.privateKey = fs.readFileSync(p);
      if (vm.passphrase) cfg.passphrase = vm.passphrase;
    } else if (vm.authMethod === 'password') {
      cfg.password = vm.password;
    } else {
      if (!process.env.SSH_AUTH_SOCK) throw new Error('SSH_AUTH_SOCK is not set; cannot use agent authentication');
      cfg.agent = process.env.SSH_AUTH_SOCK;
    }
    return cfg;
  }

  private connect(): Promise<Client> {
    if (this.client) return Promise.resolve(this.client);
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<Client>((resolve, reject) => {
      let cfg: ConnectConfig;
      try {
        cfg = this.buildConfig();
      } catch (e) {
        this.connecting = undefined;
        return reject(e);
      }
      const c = new Client();
      let settled = false;
      c.on('ready', () => {
        settled = true;
        this.client = c;
        this.connecting = undefined;
        resolve(c);
      });
      const fail = (err: Error) => {
        if (!settled) {
          settled = true;
          this.connecting = undefined;
          const msg = /host key|verif/i.test(err.message) ? `Host key verification failed for ${this.vm.host} (key changed?)` : err.message;
          reject(new Error(msg));
        }
        if (this.client === c) this.client = undefined;
      };
      c.on('error', fail);
      c.on('close', () => fail(new Error('connection closed')));
      c.on('end', () => {
        if (this.client === c) this.client = undefined;
      });
      c.connect(cfg);
    });
    return this.connecting;
  }

  async exec(argv: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    if (this.disposed) throw new Error('SSH transport is disposed');
    const cmd = buildCommand(argv, opts.sudo && this.vm.useSudo);
    const timeoutMs = opts.timeoutMs ?? 20000;
    const deadline = performance.now() + timeoutMs;
    const remaining = () => {
      const ms = deadline - performance.now();
      if (ms <= 0) throw new Error('SSH command deadline exceeded');
      return ms;
    };
    // A timed-out caller stops waiting without disposing the shared connection.
    const client = await new Promise<Client>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SSH connection deadline exceeded')), timeoutMs);
      this.connect().then(resolve, reject).finally(() => clearTimeout(timer));
    });
    await this.sem.acquire(remaining());
    try {
      if (this.disposed) throw new Error('SSH transport is disposed');
      const budget = remaining();
      return await new Promise<ExecResult>((resolve, reject) => {
        let stopped = false;
        const timer = setTimeout(() => {
          stopped = true;
          reject(new Error(`Command timed out after ${opts.timeoutMs ?? 20000}ms`));
          chan?.close();
        }, budget);
        let chan: import('ssh2').ClientChannel | undefined;
        client.exec(cmd, (err, stream) => {
          if (err) {
            clearTimeout(timer);
            return reject(err);
          }
          if (stopped) { stream.close(); return; }
          chan = stream;
          let stdout = '';
          let stderr = '';
          let outputBytes = 0;
          const append = (d: Buffer, isError: boolean) => {
            if (stopped) return;
            outputBytes += d.length;
            if (opts.maxOutputBytes !== undefined && outputBytes > opts.maxOutputBytes) {
              stopped = true;
              clearTimeout(timer);
              reject(new Error('Command output exceeded its limit'));
              stream.close();
              return;
            }
            if (isError) stderr += d.toString('utf8');
            else stdout += d.toString('utf8');
          };
          stream.on('data', (d: Buffer) => append(d, false));
          stream.stderr.on('data', (d: Buffer) => append(d, true));
          stream.on('close', (code: number | null) => {
            clearTimeout(timer);
            resolve({ stdout, stderr, code });
          });
        });
      });
    } finally {
      this.sem.release();
    }
  }

  async stream(argv: string[], onData: (chunk: string) => void, opts: ExecOptions = {}): Promise<StreamHandle> {
    const cmd = buildCommand(argv, opts.sudo && this.vm.useSudo);
    const client = await this.connect();
    return new Promise<StreamHandle>((resolve, reject) => {
      client.exec(cmd, (err, stream) => {
        if (err) return reject(err);
        stream.on('data', (d: Buffer) => onData(d.toString('utf8')));
        stream.stderr.on('data', (d: Buffer) => onData(d.toString('utf8')));
        const done = new Promise<void>((r) => stream.on('close', () => r()));
        resolve({ close: () => { try { stream.signal('TERM'); } catch { /* ignore */ } stream.close(); }, done });
      });
    });
  }

  async shell(size: { cols: number; rows: number }): Promise<ShellHandle> {
    const client = await this.connect();
    return new Promise<ShellHandle>((resolve, reject) => {
      client.shell({ term: 'xterm-256color', cols: size.cols, rows: size.rows }, (err, stream) => {
        if (err) return reject(err);
        resolve({
          write: (d) => stream.write(d),
          resize: (cols, rows) => stream.setWindow(rows, cols, 0, 0),
          close: () => stream.close(),
          onData: (cb) => stream.on('data', cb),
          onClose: (cb) => stream.on('close', cb),
        });
      });
    });
  }

  dispose() {
    this.disposed = true;
    this.client?.end();
    this.client = undefined;
  }

  get isDisposed() {
    return this.disposed;
  }
}
