import type { VmConfig } from '../../shared/types.js';
import type { ExecResult, ShellHandle, StreamHandle, Transport } from './transport.js';

/** A simulated systemd host used by demo VMs. Understands the same argv the real code sends. */

interface MockUnit {
  desc: string;
  active: 'active' | 'inactive' | 'failed';
  enabled: string;
  pid: number;
  mem: number;
  since: number;
  changed: number;
  restarts: number;
  requires: string[];
  wants: string[];
  after: string[];
  before: string[];
  conflicts: string[];
  cpuNs: number;
  cpuAt: number;
}

const U = (desc: string, active: MockUnit['active'], enabled = 'enabled', extra: Partial<MockUnit> = {}): MockUnit => ({
  desc, active, enabled, pid: active === 'active' ? 1000 + Math.floor(Math.random() * 30000) : 0,
  mem: Math.floor((20 + Math.random() * 600) * 1048576), since: Date.now() - Math.floor(Math.random() * 7 * 86400e3),
  changed: Date.now() - Math.floor(Math.random() * 86400e3), restarts: 0,
  requires: [], wants: [], after: ['network.target', 'system.slice'], before: ['multi-user.target', 'shutdown.target'],
  conflicts: ['shutdown.target'], cpuNs: Math.floor(Math.random() * 5e11), cpuAt: Date.now(), ...extra,
});

const BASE = () => ({
  'ssh.service': U('OpenBSD Secure Shell server', 'active', 'enabled', { after: ['network.target', 'auditd.service'] }),
  'cron.service': U('Regular background program processing daemon', 'active'),
  'systemd-resolved.service': U('Network Name Resolution', 'active'),
  'rsyslog.service': U('System Logging Service', 'active'),
  'unattended-upgrades.service': U('Unattended Upgrades Shutdown', 'inactive', 'enabled'),
  'apparmor.service': U('Load AppArmor profiles', 'active', 'enabled'),
  'getty@.service': U('Getty on %I', 'inactive', 'enabled'),
});

const PROFILES: Record<string, () => Record<string, MockUnit>> = {
  media: () => ({
    ...BASE(),
    'jellyfin.service': U('Jellyfin Media Server', 'active', 'enabled', { requires: ['network-online.target'], wants: ['nss-lookup.target'] }),
    'sonarr.service': U('Sonarr Daemon', 'active'),
    'radarr.service': U('Radarr Daemon', 'active'),
    'qbittorrent-nox.service': U('qBittorrent-nox service', 'failed', 'enabled'),
    'plexmediaserver.service': U('Plex Media Server', 'inactive', 'disabled'),
  }),
  infra: () => ({
    ...BASE(),
    'docker.service': U('Docker Application Container Engine', 'active', 'enabled', { requires: ['docker.socket', 'containerd.service'], after: ['network-online.target', 'docker.socket', 'containerd.service'] }),
    'containerd.service': U('containerd container runtime', 'active'),
    'pihole-FTL.service': U('Pi-hole FTL', 'active'),
    'grafana-server.service': U('Grafana instance', 'inactive', 'enabled'),
    'prometheus.service': U('Monitoring system and time series database', 'active'),
    'node_exporter.service': U('Prometheus Node Exporter', 'active'),
  }),
  web: () => ({
    ...BASE(),
    'nginx.service': U('A high performance web server and a reverse proxy server', 'active', 'enabled', { after: ['network-online.target', 'remote-fs.target'] }),
    'fail2ban.service': U('Fail2Ban Service', 'active'),
    'certbot.service': U('Certbot', 'inactive', 'disabled'),
    'php8.2-fpm.service': U('The PHP 8.2 FastCGI Process Manager', 'active'),
  }),
  db: () => ({
    ...BASE(),
    'postgresql.service': U('PostgreSQL RDBMS', 'active'),
    'redis-server.service': U('Advanced key-value store', 'active'),
    'mariadb.service': U('MariaDB 10.11 database server', 'inactive', 'disabled'),
  }),
};

const START = Date.now();
const states = new Map<string, Map<string, MockUnit>>();
function unitsFor(vm: VmConfig) {
  let m = states.get(vm.id);
  if (!m) {
    m = new Map(Object.entries((PROFILES[vm.mock?.profile ?? 'web'] ?? PROFILES.web)()));
    states.set(vm.id, m);
  }
  return m;
}

/** Test/demo helper: make a unit disappear from, or appear on, a mock VM. */
export function mockRemoveUnit(vmId: string, unit: string) {
  states.get(vmId)?.delete(unit);
}
export function mockAddUnit(vmId: string, unit: string, desc: string) {
  states.get(vmId)?.set(unit, U(desc, 'active'));
}

const fmtTs = (ms: number) => (ms ? new Date(ms).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, (_m, d, dd, mon, y, t) => {
  const mm = String(new Date(ms).getUTCMonth() + 1).padStart(2, '0');
  return `${d} ${y}-${mm}-${dd.padStart(2, '0')} ${t} UTC`;
}) : '');

const subOf = (u: MockUnit) => (u.active === 'active' ? 'running' : u.active === 'failed' ? 'failed' : 'dead');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = (stdout = ''): ExecResult => ({ stdout, stderr: '', code: 0 });

export class MockTransport implements Transport {
  private timers = new Set<NodeJS.Timeout>();
  constructor(private vm: VmConfig) {}

  private tickCpu(u: MockUnit) {
    const now = Date.now();
    u.cpuNs += Math.floor((now - u.cpuAt) * 1e6 * (0.005 + Math.random() * 0.25));
    u.cpuAt = now;
    return u.cpuNs;
  }

  private assertOnline() {
    const m = this.vm.mock;
    if (m?.offline || (m?.offlineAfterMs !== undefined && Date.now() - START > m.offlineAfterMs)) throw new Error('connect ETIMEDOUT (simulated offline VM)');
  }

  async exec(argvIn: string[]): Promise<ExecResult> {
    this.assertOnline();
    await sleep(40 + Math.random() * 80);
    // Strip `env K=V ...` prefix.
    let argv = [...argvIn];
    if (argv[0] === 'env') {
      argv.shift();
      while (argv[0]?.includes('=')) argv.shift();
    }
    const units = unitsFor(this.vm);
    const [cmd, sub, ...rest] = argv;
    if (cmd === 'true') return ok();
    if (cmd === 'uname' && sub === '-sm' && !rest.length) return ok('Linux x86_64\n');
    if (cmd === 'journalctl') return ok(this.journal(argv, 'exec').join('\n') + '\n');
    if (cmd !== 'systemctl') return { stdout: '', stderr: `mock: unsupported command ${cmd}`, code: 127 };

    if (sub === 'list-units') {
      const out = [...units].filter(([n]) => !n.includes('@.')).map(([n, u]) => `${n} loaded ${u.active} ${subOf(u)} ${u.desc}`);
      return ok(out.join('\n') + '\n');
    }
    if (sub === 'list-unit-files') {
      return ok([...units].map(([n, u]) => `${n} ${u.enabled} enabled`).join('\n') + '\n');
    }
    if (sub === 'show') {
      const props: string[] = [];
      let unit = '';
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '-p') props.push(rest[++i]);
        else if (rest[i] !== '--') unit = rest[i];
      }
      const u = units.get(unit);
      const kv: Record<string, string> = u ? {
        Id: unit, LoadState: 'loaded', ActiveState: u.active, SubState: subOf(u), UnitFileState: u.enabled, Description: u.desc,
        MainPID: String(u.pid), MemoryCurrent: u.active === 'active' ? String(u.mem) : '[not set]',
        CPUUsageNSec: u.active === 'active' ? String(this.tickCpu(u)) : '[not set]',
        ActiveEnterTimestamp: u.active === 'active' ? fmtTs(u.since) : '', StateChangeTimestamp: fmtTs(u.changed),
        NRestarts: String(u.restarts), TasksCurrent: u.active === 'active' ? String(1 + (u.pid % 20)) : '[not set]',
        Requires: u.requires.join(' '), Wants: u.wants.join(' '), After: u.after.join(' '), Before: u.before.join(' '),
        Conflicts: u.conflicts.join(' '), RequiredBy: '', WantedBy: 'multi-user.target',
      } : { Id: unit, LoadState: 'not-found', ActiveState: 'inactive', SubState: 'dead', UnitFileState: '', Description: unit };
      const keys = props.length ? props : Object.keys(kv);
      return ok(keys.map((k) => `${k}=${kv[k] ?? ''}`).join('\n') + '\n');
    }
    const unit = rest[rest.length - 1];
    const u = units.get(unit);
    if (!u) return { stdout: '', stderr: `Failed to ${sub} ${unit}: Unit ${unit} not found.`, code: 5 };
    switch (sub) {
      case 'start': case 'restart':
        await sleep(400);
        if (sub === 'start' && u.active === 'failed' && /qbittorrent/.test(unit)) {
          return { stdout: '', stderr: `Job for ${unit} failed because the control process exited with error code.`, code: 1 };
        }
        if (sub === 'restart') u.restarts++;
        Object.assign(u, { active: 'active', pid: 1000 + Math.floor(Math.random() * 30000), since: Date.now(), changed: Date.now() });
        return ok();
      case 'stop':
        await sleep(300);
        Object.assign(u, { active: 'inactive', pid: 0, changed: Date.now() });
        return ok();
      case 'enable': u.enabled = 'enabled'; return { stdout: '', stderr: `Created symlink /etc/systemd/system/multi-user.target.wants/${unit}.\n`, code: 0 };
      case 'disable': u.enabled = 'disabled'; return { stdout: '', stderr: `Removed /etc/systemd/system/multi-user.target.wants/${unit}.\n`, code: 0 };
    }
    return { stdout: '', stderr: `mock: unsupported systemctl ${sub}`, code: 1 };
  }

  private journal(argv: string[], _mode: string): string[] {
    const unit = argv[argv.indexOf('-u') + 1] ?? 'unit';
    const n = Number(argv[argv.indexOf('-n') + 1]) || 50;
    const u = unitsFor(this.vm).get(unit);
    const host = this.vm.name.toLowerCase();
    const base = unit.replace('.service', '');
    const out: string[] = [];
    const now = Date.now();
    for (let i = n - 1; i >= 0; i--) {
      const ts = new Date(now - i * 37_000).toISOString().replace('Z', '+0000');
      const msg = i % 17 === 0 && u?.active === 'failed' ? 'ERROR: process exited with status 1' : i % 11 === 0 ? 'WARN: slow response from upstream (312ms)' : `heartbeat ok seq=${n - i}`;
      out.push(`${ts} ${host} ${base}[${u?.pid || 1}]: ${msg}`);
    }
    return out;
  }

  async stream(argv: string[], onData: (chunk: string) => void): Promise<StreamHandle> {
    this.assertOnline();
    const initial = this.journal(argv, 'follow');
    onData(initial.join('\n') + '\n');
    let seq = 0;
    const unit = argv[argv.indexOf('-u') + 1] ?? 'unit';
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => (resolveDone = r));
    const t = setInterval(() => {
      const ts = new Date().toISOString().replace('Z', '+0000');
      onData(`${ts} ${this.vm.name.toLowerCase()} ${unit.replace('.service', '')}[1]: live event #${++seq}\n`);
    }, 1200);
    this.timers.add(t);
    return { close: () => { clearInterval(t); this.timers.delete(t); resolveDone(); }, done };
  }

  async shell(): Promise<ShellHandle> {
    this.assertOnline();
    let dataCb: (d: Buffer) => void = () => {};
    let closeCb: () => void = () => {};
    let line = '';
    const prompt = `\x1b[32m${this.vm.username}@${this.vm.name.toLowerCase()}\x1b[0m:\x1b[34m~\x1b[0m$ `;
    setTimeout(() => dataCb(Buffer.from(`Simulated shell on ${this.vm.name} (demo VM)\r\n${prompt}`)), 50);
    return {
      write: (d) => {
        for (const ch of d.toString()) {
          if (ch === '\r') {
            const cmd = line.trim();
            line = '';
            let out = '';
            if (cmd === 'exit') { dataCb(Buffer.from('\r\nlogout\r\n')); closeCb(); return; }
            if (cmd) out = cmd.startsWith('echo ') ? cmd.slice(5) : cmd === 'uname -a' ? `Linux ${this.vm.name.toLowerCase()} 6.1.0 #1 SMP x86_64 GNU/Linux` : `bash: ${cmd.split(' ')[0]}: demo shell supports only echo, uname -a, exit`;
            dataCb(Buffer.from(`\r\n${out ? out + '\r\n' : ''}${prompt}`));
          } else if (ch === '\x7f') {
            if (line) { line = line.slice(0, -1); dataCb(Buffer.from('\b \b')); }
          } else if (ch >= ' ') { line += ch; dataCb(Buffer.from(ch)); }
        }
      },
      resize: () => {},
      close: () => closeCb(),
      onData: (cb) => (dataCb = cb),
      onClose: (cb) => (closeCb = cb),
    };
  }

  dispose() {
    for (const t of this.timers) clearInterval(t);
    this.timers.clear();
  }
}
