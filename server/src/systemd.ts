import type { LifecycleOp, ServiceDependencies, ServiceMetrics, VmConfig } from '../../shared/types.js';
import type { ExecResult, Transport } from './transport.js';

/**
 * Unit names must be a plain `*.service` name. No leading dash (option injection), no whitespace,
 * no shell metacharacters, no backslash escapes. Commands are additionally sent as argv with quoting.
 */
export const UNIT_RE = /^[A-Za-z0-9_][A-Za-z0-9:_.@-]{0,200}\.service$/;
export const isValidUnit = (n: unknown): n is string => typeof n === 'string' && UNIT_RE.test(n);
export function assertUnit(n: unknown): string {
  if (!isValidUnit(n)) throw new Error(`Invalid systemd unit name: ${JSON.stringify(n)}`);
  return n;
}

const SYSTEMCTL = ['env', 'LC_ALL=C', 'TZ=UTC', 'systemctl'];

export interface DiscoveredUnit {
  unitName: string;
  description: string;
  loadState: string;
  activeState: string;
  subState: string;
  enabledState: string;
}

/** Parse `systemctl list-units --plain` rows: UNIT LOAD ACTIVE SUB DESCRIPTION… */
export function parseListUnits(out: string) {
  const rows: Array<{ unit: string; load: string; active: string; sub: string; desc: string }> = [];
  for (const line of out.split('\n')) {
    const m = /^[●*\s]*(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    if (m) rows.push({ unit: m[1], load: m[2], active: m[3], sub: m[4], desc: m[5].trim() });
  }
  return rows;
}

/** Parse `systemctl list-unit-files --plain` rows: UNIT STATE [PRESET]. */
export function parseUnitFiles(out: string) {
  const map = new Map<string, string>();
  for (const line of out.split('\n')) {
    const m = /^(\S+\.service)\s+(\S+)/.exec(line.trim());
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

export function parseShow(out: string): Record<string, string> {
  const kv: Record<string, string> = {};
  for (const line of out.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1);
  }
  return kv;
}

/** Discover every service unit on the VM with two batched calls over one SSH connection. */
export async function discoverUnits(t: Transport): Promise<DiscoveredUnit[]> {
  const [units, files] = await Promise.all([
    t.exec([...SYSTEMCTL, 'list-units', '--type=service', '--all', '--no-legend', '--no-pager', '--plain', '--full'], { timeoutMs: 30000 }),
    t.exec([...SYSTEMCTL, 'list-unit-files', '--type=service', '--no-legend', '--no-pager', '--plain', '--full'], { timeoutMs: 30000 }),
  ]);
  if (units.code !== 0 && !units.stdout) throw new Error(`systemctl list-units failed: ${units.stderr.trim() || `exit ${units.code}`}`);
  return reconcileUnitLists(units.stdout, files.stdout);
}

export function reconcileUnitLists(units: string, files: string): DiscoveredUnit[] {
  const fileStates = parseUnitFiles(files);
  const result = new Map<string, DiscoveredUnit>();
  for (const r of parseListUnits(units)) {
    if (!isValidUnit(r.unit) || r.unit.includes('@.') || r.load === 'not-found') continue;
    result.set(r.unit, {
      unitName: r.unit, description: r.desc || r.unit, loadState: r.load, activeState: r.active, subState: r.sub,
      enabledState: fileStates.get(r.unit) ?? 'unknown',
    });
  }
  // Installed units that are not loaded right now (inactive, never started).
  for (const [unit, state] of fileStates) {
    if (result.has(unit) || !isValidUnit(unit) || unit.includes('@.')) continue;
    if (!['enabled', 'disabled', 'enabled-runtime'].includes(state)) continue;
    result.set(unit, { unitName: unit, description: unit, loadState: 'loaded', activeState: 'inactive', subState: 'dead', enabledState: state });
  }
  return [...result.values()].sort((a, b) => a.unitName.localeCompare(b.unitName));
}

const SHOW_PROPS = ['LoadState', 'ActiveState', 'SubState', 'UnitFileState', 'Description'];

export interface UnitState {
  loadState: string;
  activeState: string;
  subState: string;
  enabledState: string;
  description: string;
}

export async function showUnit(t: Transport, unit: string): Promise<UnitState> {
  assertUnit(unit);
  const r = await t.exec([...SYSTEMCTL, 'show', ...SHOW_PROPS.flatMap((p) => ['-p', p]), '--', unit]);
  if (r.code !== 0) throw new Error(`systemctl show failed: ${r.stderr.trim() || `exit ${r.code}`}`);
  const kv = parseShow(r.stdout);
  return {
    loadState: kv.LoadState || 'unknown', activeState: kv.ActiveState || 'unknown', subState: kv.SubState || 'unknown',
    enabledState: kv.UnitFileState || (kv.LoadState === 'not-found' ? 'unknown' : 'static'), description: kv.Description || unit,
  };
}

export async function runLifecycle(t: Transport, op: LifecycleOp, unit: string): Promise<ExecResult> {
  assertUnit(unit);
  if (!['start', 'stop', 'restart', 'enable', 'disable'].includes(op)) throw new Error(`Unsupported operation: ${op}`);
  return t.exec([...SYSTEMCTL, op, '--', unit], { sudo: true, timeoutMs: 60000 });
}

export function journalArgv(unit: string, lines: number, follow: boolean): string[] {
  assertUnit(unit);
  const n = Math.min(Math.max(Math.trunc(lines) || 100, 1), 1000);
  return ['journalctl', '-u', unit, '-n', String(n), '--no-pager', '-o', 'short-iso', ...(follow ? ['-f'] : [])];
}

export async function fetchLogs(t: Transport, unit: string, lines: number): Promise<string[]> {
  const r = await t.exec(journalArgv(unit, lines, false), { sudo: true, timeoutMs: 30000 });
  if (r.code !== 0 && !r.stdout) throw new Error(r.stderr.trim() || `journalctl exited with ${r.code}`);
  return r.stdout.split('\n').filter((l) => l.length > 0);
}

const NOT_SET = new Set(['', '[not set]', '18446744073709551615']);
const num = (v?: string) => (v !== undefined && !NOT_SET.has(v) && /^\d+$/.test(v) ? Number(v) : undefined);

export function parseSystemdTimestamp(v?: string): number | undefined {
  if (!v || v === 'n/a') return undefined;
  const m = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC/.exec(v);
  return m ? Date.parse(`${m[1]}T${m[2]}Z`) : undefined;
}

const cpuSamples = new Map<string, { ns: number; at: number }>();

export async function fetchMetrics(t: Transport, serviceId: string, unit: string): Promise<ServiceMetrics> {
  assertUnit(unit);
  const props = ['MainPID', 'MemoryCurrent', 'CPUUsageNSec', 'ActiveEnterTimestamp', 'StateChangeTimestamp', 'NRestarts', 'TasksCurrent', 'ActiveState'];
  const r = await t.exec([...SYSTEMCTL, 'show', ...props.flatMap((p) => ['-p', p]), '--', unit]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
  const kv = parseShow(r.stdout);
  const now = Date.now();
  const active = kv.ActiveState === 'active';
  const since = active ? parseSystemdTimestamp(kv.ActiveEnterTimestamp) : undefined;
  const changed = parseSystemdTimestamp(kv.StateChangeTimestamp);
  const pid = num(kv.MainPID);
  let cpuPercent: number | undefined;
  const ns = num(kv.CPUUsageNSec);
  if (ns !== undefined && active) {
    const prev = cpuSamples.get(serviceId);
    if (prev && now > prev.at && ns >= prev.ns) cpuPercent = Math.min(((ns - prev.ns) / 1e6 / (now - prev.at)) * 100, 100 * 256);
    cpuSamples.set(serviceId, { ns, at: now });
  } else cpuSamples.delete(serviceId);
  return {
    collectedAt: new Date(now).toISOString(),
    mainPid: pid || undefined,
    memoryBytes: num(kv.MemoryCurrent),
    cpuPercent: cpuPercent === undefined ? undefined : Math.round(cpuPercent * 10) / 10,
    cpuAvailable: ns !== undefined,
    activeSince: since ? new Date(since).toISOString() : undefined,
    uptimeSeconds: since ? Math.max(0, Math.floor((now - since) / 1000)) : undefined,
    stateChangedAt: changed ? new Date(changed).toISOString() : undefined,
    restartCount: num(kv.NRestarts),
    tasks: num(kv.TasksCurrent),
  };
}

export async function fetchDependencies(t: Transport, unit: string): Promise<ServiceDependencies> {
  assertUnit(unit);
  const props = ['Requires', 'Wants', 'After', 'Before', 'Conflicts', 'RequiredBy', 'WantedBy'];
  const r = await t.exec([...SYSTEMCTL, 'show', ...props.flatMap((p) => ['-p', p]), '--', unit]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
  const kv = parseShow(r.stdout);
  const list = (k: string) => (kv[k] ?? '').split(/\s+/).filter(Boolean).sort();
  return {
    requires: list('Requires'), wants: list('Wants'), after: list('After'), before: list('Before'),
    conflicts: list('Conflicts'), requiredBy: list('RequiredBy'), wantedBy: list('WantedBy'),
  };
}

export const vmNeedsSudo = (vm: VmConfig) => vm.useSudo;
