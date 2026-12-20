import { EventEmitter } from 'node:events';
import type {
  DiscoveredServiceRecord, LifecycleOp, LifecycleResult, ManagedService, ServiceConfigUpdate,
  ServiceDependencies, ServiceDiscoveryOrigin, ServiceMetrics, ServiceSummary, ServiceUserMeta, VmConfig, VmSummary,
} from '../../shared/types.js';
import { settingsStore } from './settings.js';
import { JsonStore } from './store.js';
import * as sd from './systemd.js';
import { buildUrl, resolveServiceUrl } from './urls.js';
import type { VmManager } from './vms.js';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const CATEGORY_RULES: Array<[RegExp, string]> = [
  [/^(docker|containerd|podman|crio|lxd|snapd)/, 'container'],
  [/^(nginx|apache2?|httpd|caddy|traefik|haproxy|lighttpd|php.*fpm|certbot)/, 'web'],
  [/^(postgres|mysql|mariadb|mongo|redis|memcached|influx|sqlite|elasticsearch)/, 'database'],
  [/^(jellyfin|plex|emby|sonarr|radarr|lidarr|bazarr|prowlarr|qbittorrent|transmission|navidrome)/, 'media'],
  [/^(grafana|prometheus|node_exporter|loki|telegraf|zabbix|netdata|alertmanager)/, 'monitoring'],
  [/^(pihole|dnsmasq|unbound|bind9|named|systemd-resolved|networkd|network|wpa_supplicant|tailscaled|wireguard|openvpn|fail2ban|ufw|firewalld|avahi)/, 'network'],
  [/^(ssh|sshd|cron|crond|rsyslog|syslog|systemd|dbus|getty|apparmor|auditd|polkit|udev|chrony|ntp|unattended|apt|snap|multipathd|accounts)/, 'system'],
];
export const categoryOf = (key: string) => CATEGORY_RULES.find(([re]) => re.test(key.toLowerCase()))?.[1] ?? 'other';

const defaultMeta = (): ServiceUserMeta => ({ tags: [], monitoring: { enabled: false, alertOnFailure: false } });

const prettify = (key: string) => key.replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

interface RegistryFile {
  lastDiscoveryAt?: string;
  services: Record<string, DiscoveredServiceRecord>;
}

export class ServiceRegistry extends EventEmitter {
  /** Discovered systemd information. Rewritten by discovery. */
  private discovered = new JsonStore<RegistryFile>('registry.json', { services: {} });
  /** User-defined metadata. Never touched by discovery. */
  private meta = new JsonStore<{ meta: Record<string, ServiceUserMeta> }>('service-meta.json', { meta: {} });
  private inflight = new Map<string, Promise<void>>();
  private busy = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(private vms: VmManager) {
    super();
    vms.on('removed', (vmId: string) => this.purgeVm(vmId));
    vms.on('status', () => this.emit('change'));
    vms.on('changed', () => this.emit('change'));
  }

  // ───────────── views ─────────────

  static idOf = (vmId: string, unit: string) => `${vmId}:${unit}`;

  private view(rec: DiscoveredServiceRecord): ManagedService {
    const vm = this.vms.get(rec.vmId);
    const m = this.meta.data.meta[rec.id] ?? { ...defaultMeta(), ...rec.importDefaults };
    const key = rec.unitName.replace(/\.service$/, '');
    const resolved = vm
      ? resolveServiceUrl({ vm, serviceKey: key, serviceUrl: m.url, templates: settingsStore.data.urlTemplates })
      : { source: 'none' as const };
    return {
      id: rec.id, vmId: rec.vmId, unitName: rec.unitName, discoveryOrigin: rec.discoveryOrigin,
      displayName: m.displayName || prettify(key),
      description: m.description || rec.description,
      activeState: rec.activeState, subState: rec.subState, enabledState: rec.enabledState,
      serviceUrl: resolved.url, discoveredAt: rec.discoveredAt, lastUpdatedAt: rec.lastUpdatedAt,
      tags: m.tags, notes: m.notes,
      loadState: rec.loadState, available: rec.available, lastSeenAt: rec.lastSeenAt, serviceKey: key, category: categoryOf(key),
      systemdDescription: rec.description, hasCustomDisplayName: !!m.displayName,
      urlConfig: resolved.config, urlSource: resolved.source, urlError: resolved.error,
      monitoring: m.monitoring,
      vmName: vm?.name ?? rec.vmId, vmHost: vm?.host ?? '', vmState: vm ? this.vms.status(vm.id).state : 'unknown',
    };
  }

  discoveryProvenance(): { jobIds: ReadonlySet<string>; resourceIds: ReadonlySet<number> } {
    const origins = Object.values(this.discovered.data.services).flatMap(record => record.discoveryOrigin ? [record.discoveryOrigin] : []);
    return {
      jobIds: new Set(origins.map(origin => origin.jobId)),
      resourceIds: new Set(origins.map(origin => origin.resourceId)),
    };
  }

  list(): ManagedService[] {
    return Object.values(this.discovered.data.services)
      .filter((r) => this.vms.get(r.vmId))
      .map((r) => this.view(r));
  }

  get(id: string): ManagedService | undefined {
    const r = this.discovered.data.services[id];
    return r && this.vms.get(r.vmId) ? this.view(r) : undefined;
  }

  require(id: string): { rec: DiscoveredServiceRecord; vm: VmConfig } {
    const rec = this.discovered.data.services[id];
    const vm = rec && this.vms.get(rec.vmId);
    if (!rec || !vm) throw new HttpError(404, 'Service not found');
    return { rec, vm };
  }

  summary(): ServiceSummary {
    const all = this.list();
    const vms = this.vms.list();
    const states = vms.map((v) => this.vms.status(v.id).state);
    return {
      total: all.length,
      running: all.filter((s) => s.activeState === 'active').length,
      stopped: all.filter((s) => s.activeState === 'inactive').length,
      failed: all.filter((s) => s.activeState === 'failed').length,
      enabled: all.filter((s) => s.enabledState === 'enabled').length,
      disabled: all.filter((s) => s.enabledState === 'disabled').length,
      unavailable: all.filter((s) => !s.available).length,
      vmsTotal: vms.length,
      vmsOnline: states.filter((s) => s === 'online').length,
      vmsUnreachable: states.filter((s) => s === 'offline').length,
      lastDiscoveryAt: this.discovered.data.lastDiscoveryAt,
    };
  }

  vmSummaries(): VmSummary[] {
    const all = this.list();
    return this.vms.list().map(({ password: _password, passphrase: _passphrase, ...vm }) => {
      const mine = all.filter((s) => s.vmId === vm.id && s.available);
      const credentialFlags = this.vms.credentialFlags(vm);
      return {
        ...vm, ...credentialFlags, status: this.vms.status(vm.id),
        serviceCount: mine.length, runningCount: mine.filter((s) => s.activeState === 'active').length,
        failedCount: mine.filter((s) => s.activeState === 'failed').length,
      };
    });
  }

  // ───────────── discovery ─────────────

  /** Discover all services on one VM. Concurrent calls for the same VM share one run. */
  discoverVm(vmId: string): Promise<void> {
    const existing = this.inflight.get(vmId);
    if (existing) return existing;
    const run = this.doDiscover(vmId).finally(() => this.inflight.delete(vmId));
    this.inflight.set(vmId, run);
    return run;
  }

  private async doDiscover(vmId: string) {
    const vm = this.vms.get(vmId);
    if (!vm) return;
    let units: sd.DiscoveredUnit[];
    try {
      units = await sd.discoverUnits(this.vms.transport(vm));
    } catch (e) {
      this.vms.dropTransport(vmId);
      this.vms.setStatus(vmId, { state: 'offline', error: (e as Error).message });
      this.emit('change');
      return;
    }
    this.vms.setStatus(vmId, { state: 'online' });
    const now = new Date().toISOString();
    const recs = this.discovered.data.services;
    const seen = new Set<string>();
    for (const u of units) {
      const id = ServiceRegistry.idOf(vmId, u.unitName);
      seen.add(id);
      const prev = recs[id];
      const changed = !prev || prev.activeState !== u.activeState || prev.subState !== u.subState || prev.enabledState !== u.enabledState || !prev.available;
      recs[id] = {
        ...prev,
        id, vmId, unitName: u.unitName, description: u.description, loadState: u.loadState,
        activeState: u.activeState, subState: u.subState, enabledState: u.enabledState,
        available: true, discoveredAt: prev?.discoveredAt ?? now, lastSeenAt: now,
        lastUpdatedAt: changed ? now : prev.lastUpdatedAt,
      };
    }
    // Services that vanished are kept (with their user config) but flagged unavailable.
    for (const rec of Object.values(recs)) {
      if (rec.vmId === vmId && !seen.has(rec.id) && rec.available) {
        rec.available = false;
        rec.lastUpdatedAt = now;
      }
    }
    this.discovered.data.lastDiscoveryAt = now;
    this.discovered.save();
    this.emit('change');
  }

  async discoverAll(): Promise<void> {
    await Promise.all(this.vms.list().map((v) => this.discoverVm(v.id)));
  }

  /** Re-read one unit from systemd and update the registry. */
  async refreshService(id: string): Promise<ManagedService> {
    const { rec, vm } = this.require(id);
    await this.ensureOnline(vm);
    try {
      const st = await sd.showUnit(this.vms.transport(vm), rec.unitName);
      const now = new Date().toISOString();
      const available = st.loadState !== 'not-found';
      const changed = rec.activeState !== st.activeState || rec.subState !== st.subState || rec.enabledState !== st.enabledState || rec.available !== available;
      if (available) Object.assign(rec, { loadState: st.loadState, activeState: st.activeState, subState: st.subState, enabledState: st.enabledState, description: st.description });
      rec.available = available;
      rec.lastSeenAt = available ? now : rec.lastSeenAt;
      if (changed) rec.lastUpdatedAt = now;
      this.discovered.save();
      this.emit('change');
    } catch (e) {
      this.vms.dropTransport(vm.id);
      this.vms.setStatus(vm.id, { state: 'offline', error: (e as Error).message });
      this.emit('change');
      throw new HttpError(502, `Could not reach ${vm.name}: ${(e as Error).message}`);
    }
    return this.get(id)!;
  }

  private async ensureOnline(vm: VmConfig) {
    if (this.vms.status(vm.id).state !== 'online') await this.vms.check(vm.id);
    const st = this.vms.status(vm.id);
    if (st.state !== 'online') throw new HttpError(409, `${vm.name} is unreachable${st.error ? `: ${st.error}` : ''}`);
  }

  // ───────────── operations ─────────────

  /** Run a lifecycle op on the VM hosting the service, then re-read the real systemd state. */
  async operate(id: string, op: LifecycleOp): Promise<LifecycleResult> {
    const { rec, vm } = this.require(id);
    if (!rec.available) throw new HttpError(409, 'This service no longer exists on its VM');
    if (this.busy.has(id)) throw new HttpError(409, 'Another operation is already running on this service');
    this.busy.add(id);
    const t0 = Date.now();
    try {
      await this.ensureOnline(vm);
      let res;
      try {
        res = await sd.runLifecycle(this.vms.transport(vm), op, rec.unitName);
      } catch (e) {
        this.vms.dropTransport(vm.id);
        this.vms.setStatus(vm.id, { state: 'offline', error: (e as Error).message });
        this.emit('change');
        throw new HttpError(502, `Lost connection to ${vm.name}: ${(e as Error).message}`);
      }
      const service = await this.refreshService(id); // never assume success
      return { op, ok: res.code === 0, exitCode: res.code, stdout: res.stdout.trim(), stderr: res.stderr.trim(), durationMs: Date.now() - t0, service };
    } finally {
      this.busy.delete(id);
    }
  }

  async metrics(id: string): Promise<ServiceMetrics> {
    const { rec, vm } = this.require(id);
    await this.ensureOnline(vm);
    return sd.fetchMetrics(this.vms.transport(vm), id, rec.unitName);
  }

  async dependencies(id: string): Promise<ServiceDependencies> {
    const { rec, vm } = this.require(id);
    await this.ensureOnline(vm);
    return sd.fetchDependencies(this.vms.transport(vm), rec.unitName);
  }

  async logs(id: string, lines: number): Promise<string[]> {
    const { rec, vm } = this.require(id);
    await this.ensureOnline(vm);
    return sd.fetchLogs(this.vms.transport(vm), rec.unitName, lines);
  }

  /** Commit the imported record, provenance and defaults together in the registry file. */
  importSystemdService(vmId: string, unit: sd.DiscoveredUnit,
    origin: Omit<ServiceDiscoveryOrigin, 'importedAt'>, defaults: Pick<ServiceUserMeta, 'displayName' | 'notes'>,
    observedAt: number): { outcome: 'imported' | 'already_managed'; serviceId: string } {
    if (!this.vms.get(vmId)) throw new HttpError(404, 'VM not found');
    sd.assertUnit(unit.unitName);
    const serviceId = ServiceRegistry.idOf(vmId, unit.unitName);
    const records = this.discovered.data.services;
    if (records[serviceId]) return { outcome: 'already_managed', serviceId };
    const now = new Date().toISOString();
    records[serviceId] = {
      id: serviceId, vmId, ...unit, available: true,
      discoveredAt: now, lastSeenAt: new Date(observedAt).toISOString(), lastUpdatedAt: now,
      discoveryOrigin: { ...origin, importedAt: now }, importDefaults: defaults,
    };
    try { this.discovered.flush(); }
    catch (error) {
      delete records[serviceId];
      throw error;
    }
    this.emit('change');
    return { outcome: 'imported', serviceId };
  }

  // ───────────── user metadata ─────────────

  updateConfig(id: string, upd: ServiceConfigUpdate): ManagedService {
    const { rec, vm } = this.require(id);
    const m = { ...defaultMeta(), ...(this.meta.data.meta[id] ?? rec.importDefaults) };
    const text = (v: string | null | undefined, max: number) => (v === undefined ? undefined : v === null || !v.trim() ? null : v.trim().slice(0, max));
    const dn = text(upd.displayName, 100);
    if (dn !== undefined) m.displayName = dn ?? undefined;
    const ds = text(upd.description, 500);
    if (ds !== undefined) m.description = ds ?? undefined;
    const nt = text(upd.notes, 5000);
    if (nt !== undefined) m.notes = nt ?? undefined;
    if (upd.tags) {
      m.tags = [...new Set(upd.tags.map((t) => t.trim().slice(0, 32)).filter(Boolean))].slice(0, 20);
    }
    if (upd.monitoring) m.monitoring = { ...m.monitoring, ...upd.monitoring };
    if (upd.url !== undefined) {
      if (upd.url === null) delete m.url;
      else {
        const u = { ...upd.url };
        for (const k of ['urlOverride', 'host', 'path'] as const) if (typeof u[k] === 'string' && !u[k]!.trim()) delete u[k];
        if (u.port === null || (u.port as unknown) === '') delete u.port;
        try {
          if (Object.keys(u).length) buildUrl(u, vm.serviceHost || vm.host);
        } catch (e) {
          throw new HttpError(400, `Invalid service URL: ${(e as Error).message}`);
        }
        if (Object.keys(u).length) m.url = u;
        else delete m.url;
      }
    }
    this.meta.data.meta[id] = m;
    this.meta.save();
    this.emit('change');
    return this.view(rec);
  }

  private purgeVm(vmId: string) {
    for (const id of Object.keys(this.discovered.data.services)) {
      if (this.discovered.data.services[id].vmId === vmId) {
        delete this.discovered.data.services[id];
        delete this.meta.data.meta[id];
      }
    }
    this.discovered.save();
    this.meta.save();
  }

  // ───────────── scheduler ─────────────

  start() {
    void this.discoverAll();
    this.reschedule();
  }

  reschedule() {
    clearInterval(this.timer);
    const sec = Math.max(10, settingsStore.data.refreshIntervalSec);
    this.timer = setInterval(() => void this.discoverAll(), sec * 1000);
    this.timer.unref();
  }

  flush() {
    this.discovered.flush();
    this.meta.flush();
  }
}
