import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AppSettings, Snapshot } from '../../shared/types.js';
import { discoveryAllowlist, discoveryTargetAllowed, kubernetesDiscoveryContexts, proxmoxDiscoveryAllowlist, proxmoxGuestSshMappings } from './discovery/targets.js';
import { hub } from './hub.js';
import { HttpError, ServiceRegistry } from './registry.js';
import { servicesRouter } from './routes/services.js';
import { vmsRouter } from './routes/vms.js';
import { credentialsRouter } from './routes/credentials.js';
import { proxmoxRouter } from './routes/proxmox.js';
import { proxmoxManager } from './proxmox.js';
import { originAllowed } from './security.js';
import { settingsStore } from './settings.js';
import { attachTerminals } from './terminal.js';
import { DATA_DIR } from './store.js';
import { buildUrl } from './urls.js';
import { VmManager } from './vms.js';

const vms = new VmManager();
const registry = new ServiceRegistry(vms);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use((req, res, next) => {
  if (req.method !== 'GET' && !originAllowed(req)) return res.status(403).json({ error: 'Cross-origin request rejected' });
  next();
});
app.get('/healthz', (_req, res) => res.status(200).json({ status: 'ok' }));

const snapshot = (): Snapshot => ({ services: registry.list(), vms: registry.vmSummaries(), summary: registry.summary() });

// Realtime updates (debounced).
let pending: NodeJS.Timeout | undefined;
registry.on('change', () => {
  pending ??= setTimeout(() => { pending = undefined; hub.publish('snapshot', snapshot()); }, 100);
});
app.get('/api/events', (req, res) => {
  hub.add(res);
  res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
});
app.get('/api/snapshot', (_req, res) => res.json(snapshot()));

app.use('/api/vms', vmsRouter(vms, registry));
app.use('/api/credentials', credentialsRouter(vms));
app.use('/api/services', servicesRouter(registry, vms));
app.use('/api/proxmox', proxmoxRouter());

// Discovery is disabled by default; SSH VMs and Proxmox connections have independent operator allowlists.
let wakeDiscovery: (() => void) | undefined;
const discoveryDemo = process.env.VMCC_DISCOVERY_DEMO === '1' && process.env.VMCC_DEMO === '1';
const discoverySshIds = discoveryAllowlist(process.env.VMCC_DISCOVERY_SSH_TARGETS);
const configuredProxmoxIds = proxmoxDiscoveryAllowlist(process.env.VMCC_DEMO ? undefined : process.env.VMCC_DISCOVERY_PROXMOX_CONNECTIONS);
const savedProxmoxIds = new Set(proxmoxManager.list().map(connection => connection.id));
const discoveryProxmoxIds = new Set([...configuredProxmoxIds].filter(id => savedProxmoxIds.has(id)));
const sshTargetExists = (id: string) => discoveryTargetAllowed(id, vms.get(id), discoveryDemo, discoverySshIds);
const configuredKubernetesContexts = kubernetesDiscoveryContexts(process.env.VMCC_DEMO ? undefined : process.env.VMCC_DISCOVERY_KUBERNETES_CONTEXTS);
const discoveryKubernetesContexts = new Map(configuredKubernetesContexts
  .filter(mapping => sshTargetExists(mapping.targetId))
  .map(mapping => [mapping.targetId, mapping.context]));
const guestSshMappings = new Map<string, { targetId: string; targetName: string; providers: string[] }>();
for (const mapping of proxmoxGuestSshMappings(process.env.VMCC_DEMO ? undefined : process.env.VMCC_DISCOVERY_PROXMOX_GUEST_SSH_TARGETS)) {
  const vm = vms.get(mapping.targetId);
  if (discoveryProxmoxIds.has(mapping.connectionId) && vm && sshTargetExists(mapping.targetId)) {
    guestSshMappings.set(`${mapping.connectionId}:${mapping.guestType}:${mapping.vmid}`, {
      targetId: mapping.targetId, targetName: vm.name, providers: ['platform', 'systemd'],
    });
  }
}
const proxmoxConnectionId = (targetId: string) => targetId.startsWith('proxmox:') ? targetId.slice('proxmox:'.length) : '';
const proxmoxTargetExists = (targetId: string) => {
  const id = proxmoxConnectionId(targetId);
  return !!id && discoveryProxmoxIds.has(id) && proxmoxManager.list().some(connection => connection.id === id);
};
const targetExists = (id: string) => sshTargetExists(id) || (!process.env.VMCC_DEMO && proxmoxTargetExists(id));
const guestSshTarget = (targetId: string, guestNativeKey: string) => {
  const connectionId = proxmoxConnectionId(targetId);
  return connectionId && proxmoxTargetExists(targetId) ? guestSshMappings.get(`${connectionId}:${guestNativeKey}`) : undefined;
};
if (discoveryDemo || (!process.env.VMCC_DEMO && (discoverySshIds.size || discoveryProxmoxIds.size))) {
  const { openDiscoveryDatabase } = await import('./discovery/storage.js');
  const { DiscoveryJobs } = await import('./discovery/jobs.js');
  const { discoveryRouter } = await import('./discovery/routes.js');
  const db = openDiscoveryDatabase(discoveryDemo ? path.join(DATA_DIR, 'demo') : DATA_DIR);
  const { linuxProviders } = await import('./discovery/linux.js');
  const transportFor = (id: string) => {
    const vm = vms.get(id);
    if (!vm || !sshTargetExists(id)) throw new Error('Discovery target unavailable');
    return vms.transport(vm);
  };
  const providers = linuxProviders(transportFor, sshTargetExists);
  const dockerIds = discoveryAllowlist(discoveryDemo ? undefined : process.env.VMCC_DISCOVERY_DOCKER_TARGETS,
    () => console.warn('[discovery] Docker discovery disabled: VMCC_DISCOVERY_DOCKER_TARGETS must contain registered VM IDs separated by commas.'));
  if (dockerIds.size) {
    const { dockerProvider } = await import('./discovery/docker.js');
    providers.set('docker', dockerProvider(transportFor, id => dockerIds.has(id) && sshTargetExists(id)));
  }
  const podmanIds = discoveryAllowlist(discoveryDemo ? undefined : process.env.VMCC_DISCOVERY_PODMAN_TARGETS,
    () => console.warn('[discovery] Podman discovery disabled: VMCC_DISCOVERY_PODMAN_TARGETS must contain registered VM IDs separated by commas.'));
  if (podmanIds.size) {
    const { podmanProvider } = await import('./discovery/podman.js');
    providers.set('podman', podmanProvider(transportFor, id => podmanIds.has(id) && sshTargetExists(id)));
  }
  if (discoveryKubernetesContexts.size) {
    const { kubernetesProvider } = await import('./discovery/kubernetes.js');
    providers.set('kubernetes', kubernetesProvider(transportFor, id => discoveryKubernetesContexts.get(id), sshTargetExists));
  }
  const networkIds = discoveryAllowlist(discoveryDemo ? undefined : process.env.VMCC_DISCOVERY_NETWORK_TARGETS,
    () => console.warn('[discovery] Local network discovery disabled: VMCC_DISCOVERY_NETWORK_TARGETS must contain registered VM IDs separated by commas.'));
  if (networkIds.size) {
    const { networkProvider } = await import('./discovery/network.js');
    providers.set('network', networkProvider(transportFor, id => networkIds.has(id) && sshTargetExists(id)));
  }
  const processIds = discoveryAllowlist(discoveryDemo ? undefined : process.env.VMCC_DISCOVERY_PROCESS_TARGETS,
    () => console.warn('[discovery] Process inventory disabled: VMCC_DISCOVERY_PROCESS_TARGETS must contain registered VM IDs separated by commas.'));
  if (processIds.size) {
    const { processProvider } = await import('./discovery/process.js');
    providers.set('process', processProvider(transportFor, id => processIds.has(id) && sshTargetExists(id)));
  }
  if (discoveryDemo) providers.set('fixture', {
    retryInterrupted: true,
    run: async (id: string) => {
      if (!targetExists(id)) throw new Error('Demo target unavailable');
    },
  });
  if (discoveryProxmoxIds.size) {
    const { proxmoxDiscoveryProvider } = await import('./discovery/proxmox.js');
    providers.set('proxmox', proxmoxDiscoveryProvider(discoveryProxmoxIds, id => proxmoxManager.discoverySnapshot(id)));
  }
  const { approvedProbeUrls, createEndpointProbe } = await import('./discovery/endpoint-probe.js');
  const probeUrls = approvedProbeUrls(discoveryDemo ? undefined : process.env.VMCC_DISCOVERY_TEST_URLS);
  const probe = probeUrls.size ? createEndpointProbe(probeUrls) : undefined;
  const httpIds = discoveryAllowlist(discoveryDemo ? undefined : process.env.VMCC_DISCOVERY_HTTP_TARGETS,
    () => console.warn('[discovery] HTTP identification disabled: VMCC_DISCOVERY_HTTP_TARGETS must contain registered VM IDs separated by commas.'));
  if (probe && httpIds.size) {
    const { DiscoveryInventory } = await import('./discovery/inventory.js');
    const { httpIdentificationProvider } = await import('./discovery/http-identification.js');
    const inventory = new DiscoveryInventory(db);
    providers.set('http', httpIdentificationProvider(id => inventory.approvedEndpoints(id, probeUrls), probe,
      id => httpIds.has(id) && sshTargetExists(id)));
  }
  const jobs = new DiscoveryJobs(db, providers, () => registry.discoveryProvenance());
  wakeDiscovery = () => { void jobs.drain().catch(() => console.error('[discovery] worker failed')); };
  app.use('/api/discovery', discoveryRouter(jobs, targetExists, wakeDiscovery, () => {
    const sshTargets = vms.list().filter(vm => sshTargetExists(vm.id)).map(({ id, name }) => ({
      id, name, providers: ['platform', 'systemd', 'docker', 'podman', 'kubernetes', 'network', 'process', 'http'].filter(provider => jobs.providerApplies(provider, id)),
    }));
    const pveTargets = proxmoxManager.list().filter(connection => discoveryProxmoxIds.has(connection.id)).map(connection => ({
      id: `proxmox:${connection.id}`, name: `${connection.name} (Proxmox)`, providers: ['proxmox'],
    }));
    const mode = discoveryDemo ? 'demo' : sshTargets.length && pveTargets.length ? 'mixed' : pveTargets.length ? 'proxmox' : 'ssh';
    return { mode, targets: [...sshTargets, ...pveTargets] };
  }, probe, registry, guestSshTarget));
}


const settingsSchema = z.object({
  refreshIntervalSec: z.number().int().min(10).max(86400),
  urlTemplates: z.array(z.object({
    id: z.string().min(1).max(64),
    serviceKey: z.string().min(1).max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9:_.@-]*$/, 'Invalid service key'),
    vmId: z.string().optional(),
    config: z.object({
      urlOverride: z.string().max(2048).optional(), protocol: z.enum(['http', 'https']).optional(),
      host: z.string().max(255).optional(), port: z.number().int().min(1).max(65535).optional(), path: z.string().max(512).optional(),
    }),
  })).max(500),
});
app.get('/api/settings', (_req, res) => res.json(settingsStore.data));
app.put('/api/settings', (req, res) => {
  const next = settingsSchema.parse(req.body) as AppSettings;
  for (const t of next.urlTemplates) {
    try { buildUrl(t.config, 'example.invalid'); } catch (e) { throw new HttpError(400, `URL template for "${t.serviceKey}": ${(e as Error).message}`); }
  }
  settingsStore.data = next;
  settingsStore.flush();
  registry.reschedule();
  registry.emit('change');
  res.json(settingsStore.data);
});

// Static frontend (production build).
const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^(?!\/(api|ws)\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
} else {
  // Keep container health checks successful even when the frontend build was omitted.
  app.get('/', (_req, res) => res.status(200).type('text/plain').send('VM Control Center API is running; frontend build is unavailable.'));
}

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '), details: err.issues });
  console.error('[error]', err);
  res.status(500).json({ error: (err as Error).message ?? 'Internal error' });
});

const server = http.createServer(app);
attachTerminals(server, vms);

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? '0.0.0.0';
server.listen(port, host, () => {
  console.log(`[storage] Persistent application data directory: ${DATA_DIR}`);
  console.log(`VM Control Center API listening on http://${host}:${port}${process.env.VMCC_DEMO ? ' (demo mode)' : ''}`);
  registry.start();
  wakeDiscovery?.();
});

const shutdown = () => { registry.flush(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
