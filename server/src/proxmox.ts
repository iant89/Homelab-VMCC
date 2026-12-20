import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { JsonStore } from './store.js';
import type { ProxmoxConnection, ProxmoxConnectionInput, ProxmoxGuest, ProxmoxGuestIpResult } from '../../shared/proxmox.js';

interface SavedConnection extends Omit<ProxmoxConnection, 'hasTokenSecret'> { tokenSecret: string }
const store = new JsonStore<{ connections: SavedConnection[] }>('proxmox.json', { connections: [] });

const publicView = (c: SavedConnection): ProxmoxConnection => {
  const { tokenSecret, ...rest } = c;
  return { ...rest, hasTokenSecret: !!tokenSecret };
};
const safeUrl = (input: string) => {
  const u = new URL(input);
  if (u.protocol !== 'https:') throw new Error('Proxmox API URL must use HTTPS so API tokens are not sent in plaintext');
  if (u.username || u.password || u.search || u.hash) throw new Error('URL must not contain credentials, query parameters, or a fragment');
  u.pathname = u.pathname.replace(/\/$/, '');
  return u.toString().replace(/\/$/, '');
};

export function clusterResourceGuests(rows: unknown, connectionId: string, connectionName: string): ProxmoxGuest[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((value: any) => {
    if (!value || (value.type !== 'qemu' && value.type !== 'lxc') || typeof value.node !== 'string' ||
        !Number.isSafeInteger(Number(value.vmid)) || Number(value.vmid) < 1) return [];
    const type = value.type as ProxmoxGuest['type'];
    const vmid = Number(value.vmid);
    const name = typeof value.name === 'string' && value.name ? value.name : `${type === 'qemu' ? 'VM' : 'Container'} ${vmid}`;
    return [{
      connectionId, connectionName, node: value.node, vmid, type, name,
      status: typeof value.status === 'string' ? value.status : 'unknown',
      cpus: typeof value.maxcpu === 'number' ? value.maxcpu : typeof value.cpus === 'number' ? value.cpus : undefined,
      maxmem: typeof value.maxmem === 'number' ? value.maxmem : undefined,
      maxdisk: typeof value.maxdisk === 'number' ? value.maxdisk : undefined,
    }];
  }).sort((a, b) => a.vmid - b.vmid);
}

function normalizeGuestIp(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 128) return undefined;
  // PVE can report interface prefixes and IPv6 scope IDs; neither belongs in the SSH host field.
  const address = value.trim().replace(/\/[0-9]{1,3}$/, '').replace(/%[A-Za-z0-9_.-]+$/, '');
  const mapped = /^::ffff:(.+)$/i.exec(address);
  if (mapped) return normalizeGuestIp(mapped[1]);
  const family = isIP(address);
  if (family === 4) {
    const octets = address.split('.').map(Number);
    if (octets[0] === 0 || octets[0] === 127 || (octets[0] === 169 && octets[1] === 254) || octets[0] >= 224) return undefined;
    return address;
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized === '::' || normalized === '::1' || normalized.startsWith('fe8') || normalized.startsWith('fe9') ||
        normalized.startsWith('fea') || normalized.startsWith('feb') || normalized.startsWith('ff')) return undefined;
    return address;
  }
  return undefined;
}

/** Extract only unicast host addresses from the documented QEMU-agent/LXC interface shapes. */
export function proxmoxGuestAddresses(payload: unknown): string[] {
  const container = (value: unknown): Record<string, any> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined;
  const wrapped = container(payload);
  const body = wrapped?.result ?? wrapped?.interfaces ?? payload;
  const interfaces = Array.isArray(body) ? body : Array.isArray(container(body)?.interfaces) ? container(body)!.interfaces : [];
  const addresses = new Set<string>();
  for (const iface of interfaces.slice(0, 128)) {
    const row = container(iface);
    if (!row) continue;
    const candidates: unknown[] = [];
    const ipRows = row['ip-addresses'] ?? row.ip_addresses ?? row.addresses;
    if (Array.isArray(ipRows)) {
      for (const ipRow of ipRows.slice(0, 64)) {
        const ip = container(ipRow);
        candidates.push(ip?.['ip-address'] ?? ip?.ip_address ?? ip?.address ?? ipRow);
      }
    }
    candidates.push(row.inet, row.inet6, row.ip, row.address);
    for (const candidate of candidates) {
      const normalized = normalizeGuestIp(candidate);
      if (normalized) addresses.add(normalized);
      if (addresses.size >= 32) return [...addresses];
    }
  }
  return [...addresses];
}

export class ProxmoxManager {
  list(): ProxmoxConnection[] { return store.data.connections.map(publicView); }
  private get(id: string) {
    const c = store.data.connections.find((x) => x.id === id);
    if (!c) throw new Error('Proxmox connection not found');
    return c;
  }
  async create(input: ProxmoxConnectionInput) {
    const url = safeUrl(input.url);
    if (store.data.connections.some((c) => c.url === url && c.tokenId === input.tokenId)) throw new Error('This Proxmox connection already exists');
    if (!input.tokenSecret) throw new Error('API token secret is required');
    const c: SavedConnection = { id: randomUUID(), name: input.name.trim(), url, tokenId: input.tokenId.trim(), tokenSecret: input.tokenSecret, verifyTls: input.verifyTls };
    store.data.connections.push(c); store.flush();
    return publicView(c);
  }
  async update(id: string, input: ProxmoxConnectionInput) {
    const c = this.get(id);
    c.name = input.name.trim(); c.url = safeUrl(input.url); c.tokenId = input.tokenId.trim(); c.verifyTls = input.verifyTls;
    if (input.tokenSecret) c.tokenSecret = input.tokenSecret;
    store.flush();
    return publicView(c);
  }
  remove(id: string) {
    const i = store.data.connections.findIndex((x) => x.id === id);
    if (i < 0) return false;
    store.data.connections.splice(i, 1); store.flush(); return true;
  }
  async request<T>(c: SavedConnection, apiPath: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
    const url = new URL(`/api2/json${apiPath}`, c.url);
    const lib = url.protocol === 'https:' ? https : http;
    const agent = url.protocol === 'https:' ? new https.Agent({ rejectUnauthorized: c.verifyTls }) : undefined;
    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = lib.request(url, { method, agent, headers: { Authorization: `PVEAPIToken=${c.tokenId}=${c.tokenSecret}`, Accept: 'application/json' }, timeout: 15000 }, (res) => {
        let body = '';
        let bytes = 0;
        res.setEncoding('utf8'); res.on('data', (chunk: string) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > 1024 * 1024) {
            req.destroy(new Error('Proxmox response exceeded its size limit'));
            return;
          }
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('timeout', () => req.destroy(new Error('Proxmox API request timed out')));
      req.on('error', reject);
      if (method === 'POST') { req.setHeader('Content-Type', 'application/x-www-form-urlencoded'); req.end(''); }
      else req.end();
    }).finally(() => agent?.destroy());
    let parsed: any;
    try { parsed = JSON.parse(result.body); } catch { throw new Error(`Proxmox returned invalid JSON (HTTP ${result.status})`); }
    if (result.status < 200 || result.status >= 300) throw new Error(parsed.errors ? JSON.stringify(parsed.errors) : parsed.message || `Proxmox API returned HTTP ${result.status}`);
    return parsed.data as T;
  }
  async test(id: string) {
    const c = this.get(id);
    await this.request(c, '/version');
    return { ok: true, name: c.name };
  }
  async guests(id: string): Promise<ProxmoxGuest[]> {
    const c = this.get(id);
    // The cluster resource endpoint is the canonical cross-node inventory API. Some PVE versions
    // or ACL combinations do not expose it, so retain the per-node endpoints as a compatibility fallback.
    try {
      const resources = await this.request<unknown>(c, '/cluster/resources?type=vm');
      const clustered = clusterResourceGuests(resources, c.id, c.name);
      if (clustered.length) return clustered;
    } catch {
      // Fall back to the per-node API below; never log raw API errors or token-related details.
    }
    const nodes = await this.request<Array<{ node: string }>>(c, '/nodes');
    if (!Array.isArray(nodes)) throw new Error('Proxmox returned an invalid node list');
    const all = await Promise.all(nodes.map(async ({ node }) => {
      const [qemuResult, lxcResult] = await Promise.all([
        this.request<unknown>(c, `/nodes/${encodeURIComponent(node)}/qemu`),
        this.request<unknown>(c, `/nodes/${encodeURIComponent(node)}/lxc`),
      ]);
      const qemu = Array.isArray(qemuResult) ? qemuResult : [];
      const lxc = Array.isArray(lxcResult) ? lxcResult : [];
      return [
        ...qemu.map((g: any) => ({ connectionId: c.id, connectionName: c.name, node, vmid: g.vmid, type: 'qemu' as const, name: g.name || `VM ${g.vmid}`, status: g.status, cpus: g.cpus, maxmem: g.maxmem, maxdisk: g.maxdisk })),
        ...lxc.map((g: any) => ({ connectionId: c.id, connectionName: c.name, node, vmid: g.vmid, type: 'lxc' as const, name: g.name || `Container ${g.vmid}`, status: g.status, cpus: g.cpus, maxmem: g.maxmem, maxdisk: g.maxdisk })),
      ];
    }));
    return all.flat().sort((a, b) => a.vmid - b.vmid);
  }
  async guestIps(id: string, node: string, type: 'qemu' | 'lxc', vmid: number): Promise<ProxmoxGuestIpResult> {
    const c = this.get(id);
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(node) || !Number.isSafeInteger(vmid) || vmid < 1) {
      throw new Error('Invalid Proxmox guest identity');
    }
    const source = type === 'qemu' ? 'qemu-guest-agent' as const : 'lxc-host' as const;
    const apiPath = type === 'qemu'
      ? `/nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/network-get-interfaces`
      : `/nodes/${encodeURIComponent(node)}/lxc/${vmid}/interfaces`;
    try {
      const payload = await this.request<unknown>(c, apiPath);
      const addresses = proxmoxGuestAddresses(payload);
      return addresses.length ? { addresses, source } : { addresses, source, warning: 'no-addresses-reported' };
    } catch {
      // Keep upstream errors generic: API responses can contain infrastructure details.
      return {
        addresses: [], source,
        warning: type === 'qemu' ? 'guest-agent-unavailable' : 'interface-query-unavailable',
      };
    }
  }

  /** Bounded, read-only snapshot for the discovery provider. */
  async discoverySnapshot(id: string): Promise<unknown> {
    const c = this.get(id);
    const nodes = await this.request<Array<{ node: string; status?: string }>>(c, '/nodes');
    if (!Array.isArray(nodes) || nodes.length > 64 || nodes.some(item => !item || typeof item.node !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(item.node))) {
      throw new Error('Proxmox node list is invalid or exceeded its limit');
    }
    if (new Set(nodes.map(item => item.node)).size !== nodes.length) throw new Error('Proxmox returned duplicate nodes');
    const guestsByNode: unknown[][] = Array.from({ length: nodes.length }, () => []);
    const warnings = new Set<string>();
    let next = 0;
    const worker = async () => {
      while (true) {
        const index = next++;
        if (index >= nodes.length) return;
        const node = nodes[index].node;
        const [qemuResult, lxcResult] = await Promise.allSettled([
          this.request<unknown>(c, `/nodes/${encodeURIComponent(node)}/qemu`),
          this.request<unknown>(c, `/nodes/${encodeURIComponent(node)}/lxc`),
        ]);
        const qemu = qemuResult.status === 'fulfilled' && Array.isArray(qemuResult.value) ? qemuResult.value : [];
        const lxc = lxcResult.status === 'fulfilled' && Array.isArray(lxcResult.value) ? lxcResult.value : [];
        if (qemuResult.status === 'rejected' || !Array.isArray(qemuResult.status === 'fulfilled' ? qemuResult.value : undefined) ||
            lxcResult.status === 'rejected' || !Array.isArray(lxcResult.status === 'fulfilled' ? lxcResult.value : undefined)) {
          warnings.add('guest_inventory_incomplete');
        }
        if (qemu.length + lxc.length > 1935) throw new Error('Proxmox guest inventory exceeded its per-node limit');
        const nodeGuests = [
          ...qemu.map((g: any) => ({ node, type: 'qemu', vmid: g.vmid, name: g.name || `VM ${g.vmid}`, status: g.status, cpus: g.cpus, maxmem: g.maxmem, maxdisk: g.maxdisk })),
          ...lxc.map((g: any) => ({ node, type: 'lxc', vmid: g.vmid, name: g.name || `Container ${g.vmid}`, status: g.status, cpus: g.cpus, maxmem: g.maxmem, maxdisk: g.maxdisk })),
        ];
        const existingCount = guestsByNode.reduce((total, current) => total + current.length, 0);
        if (existingCount + nodeGuests.length > 1935) throw new Error('Proxmox inventory exceeded its guest limit');
        guestsByNode[index] = nodeGuests;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, nodes.length) }, worker));
    const guests = guestsByNode.flat();
    if (guests.length > 1935 || guests.length + nodes.length + 1 > 2000) throw new Error('Proxmox inventory exceeded its resource limit');
    return { connectionName: c.name, nodes, guests, ...(warnings.size ? { warnings: [...warnings] } : {}) };
  }
  async action(id: string, node: string, type: 'qemu' | 'lxc', vmid: number, action: 'start' | 'shutdown' | 'reboot') {
    const c = this.get(id);
    return this.request<string>(c, `/nodes/${encodeURIComponent(node)}/${type}/${vmid}/status/${action}`, 'POST');
  }
}
export const proxmoxManager = new ProxmoxManager();
