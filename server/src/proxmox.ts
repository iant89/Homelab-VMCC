import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { JsonStore } from './store.js';
import type { ProxmoxConnection, ProxmoxConnectionInput, ProxmoxGuest } from '../../shared/proxmox.js';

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
    const nodes = await this.request<Array<{ node: string }>>(c, '/nodes');
    const all = await Promise.all(nodes.map(async ({ node }) => {
      const [qemu, lxc] = await Promise.all([
        this.request<any[]>(c, `/nodes/${encodeURIComponent(node)}/qemu`),
        this.request<any[]>(c, `/nodes/${encodeURIComponent(node)}/lxc`),
      ]);
      return [
        ...qemu.map((g) => ({ connectionId: c.id, connectionName: c.name, node, vmid: g.vmid, type: 'qemu' as const, name: g.name || `VM ${g.vmid}`, status: g.status, cpus: g.cpus, maxmem: g.maxmem, maxdisk: g.maxdisk })),
        ...lxc.map((g) => ({ connectionId: c.id, connectionName: c.name, node, vmid: g.vmid, type: 'lxc' as const, name: g.name || `Container ${g.vmid}`, status: g.status, cpus: g.cpus, maxmem: g.maxmem, maxdisk: g.maxdisk })),
      ];
    }));
    return all.flat().sort((a, b) => a.vmid - b.vmid);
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
