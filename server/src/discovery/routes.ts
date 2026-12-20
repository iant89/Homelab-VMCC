import { Router } from 'express';
import { z } from 'zod';
import { VM_ID_RE } from '../vms.js';
import { ServiceRegistry } from '../registry.js';
import { MAX_DISCOVERY_IMPORT, type ImportPreview, type ImportResult } from '../../../shared/discovery-import.js';
import type { ProbeDecision } from './endpoint-probe.js';
import { overridesSchema } from './inventory.js';
import { DiscoveryJobs, DiscoveryQueueFull } from './jobs.js';

const createSchema = z.object({
  targetId: z.string().refine(id => VM_ID_RE.test(id) || /^proxmox:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id), 'Invalid discovery target ID'),
  providers: z.array(z.string().min(1).max(64)).min(1).max(16)
    .refine(ids => new Set(ids).size === ids.length, 'Duplicate providers'),
}).strict();
const listSchema = z.object({
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100)).optional(),
  offset: z.string().regex(/^\d{1,9}$/).transform(Number).optional(),
}).strict();
const controlSchema = z.object({ action: z.enum(['pause', 'resume', 'cancel']) }).strict();
const jobId = z.string().uuid();
const resourceIdSchema = z.string().regex(/^[1-9]\d{0,15}$/).transform(Number).pipe(z.number().int().safe());

const finished = new Set(['succeeded', 'partial', 'failed', 'cancelled']);
const bulkIds = z.array(z.number().int().safe().positive()).min(1).max(MAX_DISCOVERY_IMPORT)
  .refine(ids => new Set(ids).size === ids.length, 'Duplicate resource IDs');
type Row = NonNullable<ReturnType<DiscoveryJobs['readInventory']>>[number];

function systemdUnit(row: Row) {
  if (row.kind !== 'systemd-service' || row.provider_id !== 'systemd' || !('loadState' in row.detected)) return undefined;
  return { unitName: row.native_key, description: row.name, ...row.detected };
}

export function discoveryRouter(jobs: DiscoveryJobs, targetExists: (id: string) => boolean, wake: () => void,
  targets: () => { mode: 'demo' | 'ssh' | 'proxmox' | 'mixed'; targets: { id: string; name: string; providers?: string[] }[] },
  probe?: (url: string) => Promise<ProbeDecision>, catalog?: Pick<ServiceRegistry, 'importSystemdService'> & { get(id: string): { id: string } | undefined },
  guestSshTarget?: (proxmoxTargetId: string, guestNativeKey: string) => { targetId: string; targetName: string; providers: string[] } | undefined) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/targets', (_req, res) => res.json({ ...targets(), ...(probe ? { endpointTests: true } : {}) }));

  router.get('/jobs', (req, res) => {
    const { limit = 25, offset = 0 } = listSchema.parse(req.query);
    const rows = jobs.list(limit + 1, offset);
    res.json({ jobs: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null });
  });

  router.post('/jobs', (req, res) => {
    const { targetId, providers } = createSchema.parse(req.body);
    if (!targetExists(targetId)) return res.status(404).json({ error: 'Discovery target not found' });
    if (providers.some(id => !jobs.hasProvider(id))) return res.status(400).json({ error: 'Unknown discovery provider' });
    if (providers.some(id => !jobs.providerApplies(id, targetId))) return res.status(403).json({ error: 'Requested provider is not enabled for this target' });
    let id: string;
    try { id = jobs.create(targetId, providers); }
    catch (error) {
      if (error instanceof DiscoveryQueueFull) return res.status(429).json({ error: error.message });
      throw error;
    }
    res.location(`/api/discovery/jobs/${id}`).status(202).json(jobs.read(id));
    wake();
  });

  router.get('/jobs/:id', (req, res) => {
    const job = jobs.read(jobId.parse(req.params.id));
    if (!job) return res.status(404).json({ error: 'Discovery job not found' });
    res.json(job);
  });

  router.get('/jobs/:id/inventory', (req, res) => {
    const inventory = jobs.readInventory(jobId.parse(req.params.id));
    if (!inventory) return res.status(404).json({ error: 'Discovery job not found' });
    res.json({ inventory: inventory.map(row => ({
      ...row,
      managedServiceId: row.kind === 'systemd-service' && row.provider_id === 'systemd'
        ? catalog?.get(ServiceRegistry.idOf(row.target_id, row.native_key))?.id : undefined,
      guestSshTarget: row.kind === 'proxmox-guest' ? guestSshTarget?.(row.target_id, row.native_key) : undefined,
    })), comparison: jobs.readComparison(jobId.parse(req.params.id)) });
  });

  router.post('/jobs/:id/inventory/:resourceId/guest-discovery', (req, res) => {
    z.object({}).strict().parse(req.body);
    const parentJobId = jobId.parse(req.params.id);
    const resourceId = resourceIdSchema.parse(req.params.resourceId);
    const parent = jobs.read(parentJobId);
    if (!parent || !targetExists(parent.job.target_id)) return res.status(404).json({ error: 'Proxmox discovery job not found for an authorized connection' });
    if (!['succeeded', 'partial'].includes(parent.job.state)) return res.status(409).json({ error: 'Wait for Proxmox inventory to finish successfully before starting guest OS discovery' });
    const row = jobs.readInventory(parentJobId)?.find(resource => resource.resource_id === resourceId);
    if (!row || row.kind !== 'proxmox-guest' || row.provider_id !== 'proxmox') return res.status(404).json({ error: 'Proxmox guest not found in this job' });
    const mapping = guestSshTarget?.(row.target_id, row.native_key);
    if (!mapping || !targetExists(mapping.targetId)) return res.status(403).json({ error: 'No explicitly authorized SSH target is mapped to this guest' });
    if (mapping.providers.some(provider => !jobs.hasProvider(provider) || !jobs.providerApplies(provider, mapping.targetId))) {
      return res.status(403).json({ error: 'The mapped SSH target is not currently eligible for discovery' });
    }
    try {
      const childJobId = jobs.createGuestTargetJob(parentJobId, resourceId, mapping.targetId, mapping.providers);
      res.location(`/api/discovery/jobs/${childJobId}`).status(202).json({
        job: jobs.read(childJobId), guest: { resourceId, targetId: mapping.targetId, targetName: mapping.targetName },
      });
      wake();
    } catch (error) {
      if (error instanceof DiscoveryQueueFull) return res.status(429).json({ error: error.message });
      throw error;
    }
  });

  router.post('/jobs/:id/inventory/:resourceId/overrides', (req, res) => {
    const id = jobId.parse(req.params.id);
    const resourceId = resourceIdSchema.parse(req.params.resourceId);
    const overrides = overridesSchema.parse(req.body);
    if (!jobs.setResourceOverrides(id, resourceId, overrides)) {
      return res.status(404).json({ error: 'Resource not found in this discovery job' });
    }
    res.json({ overrides });
  });

  router.post('/jobs/:id/inventory/:resourceId/review-state', (req, res) => {
    const id = jobId.parse(req.params.id);
    const resourceId = resourceIdSchema.parse(req.params.resourceId);
    const { ignored } = z.object({ ignored: z.boolean() }).strict().parse(req.body);
    if (!jobs.setResourceIgnored(id, resourceId, ignored)) {
      return res.status(404).json({ error: 'Resource not found in this discovery job' });
    }
    res.json({ ignored });
  });

  router.post('/jobs/:id/inventory/:resourceId/test-endpoint', async (req, res, next) => {
    try {
      if (!probe) return res.status(403).json({ error: 'Backend endpoint tests are disabled' });
      z.object({}).strict().parse(req.body);
      const id = jobId.parse(req.params.id);
      const resourceId = resourceIdSchema.parse(req.params.resourceId);
      const row = jobs.readInventory(id)?.find(resource => resource.resource_id === resourceId);
      if (!row || !targetExists(row.target_id)) return res.status(404).json({ error: 'Resource not found for an eligible discovery target' });
      if (!row.overrides.endpointUrl) return res.status(409).json({ error: 'Save a service URL before testing it' });
      const result = await probe(row.overrides.endpointUrl);
      if (result.outcome === 'not_approved') return res.status(403).json({ error: 'This exact service URL is not approved for backend testing' });
      if (result.outcome === 'busy') return res.status(429).json({ error: 'Endpoint testing is busy; try again shortly' });
      res.json(result);
    } catch (error) { next(error); }
  });

  function importRow(id: string, row: Row, unit: NonNullable<ReturnType<typeof systemdUnit>>) {
    return catalog!.importSystemdService(row.target_id, unit, { jobId: id, resourceId: row.resource_id }, {
      displayName: row.overrides.displayName ?? undefined, notes: row.overrides.notes ?? undefined,
    }, row.observed_at);
  }

  for (const preflight of [true, false]) {
    router.post(`/jobs/:id/import${preflight ? '/preflight' : ''}`, (req, res) => {
      if (!catalog) return res.status(403).json({ error: 'Discovery import is disabled' });
      const { resourceIds } = preflight
        ? z.object({ resourceIds: bulkIds }).strict().parse(req.body)
        : z.object({ resourceIds: bulkIds, confirm: z.literal(true) }).strict().parse(req.body);
      const id = jobId.parse(req.params.id);
      const detail = jobs.read(id);
      if (!detail || !targetExists(detail.job.target_id)) return res.status(404).json({ error: 'Discovery job not found for an eligible target' });
      if (!finished.has(detail.job.state)) return res.status(409).json({ error: 'Wait for the discovery job to finish before importing' });
      const inventory = new Map(jobs.readInventory(id)?.map(row => [row.resource_id, row]));
      const results = resourceIds.map((resourceId): ImportPreview | ImportResult => {
        const row = inventory.get(resourceId);
        const name = row?.native_key ?? `Resource #${resourceId}`;
        const unit = row && systemdUnit(row);
        if (!row || !unit) return { resourceId, name, outcome: 'ineligible' };
        const serviceId = ServiceRegistry.idOf(row.target_id, row.native_key);
        if (preflight) {
          return catalog.get(serviceId) ? { resourceId, name, outcome: 'already_managed', serviceId }
            : { resourceId, name, outcome: 'ready' };
        }
        try { return { resourceId, name, ...importRow(id, row, unit) }; }
        catch {
          console.error('[discovery] Could not import resource', resourceId);
          return { resourceId, name, outcome: 'failed' };
        }
      });
      res.json({ results });
    });
  }

  router.post('/jobs/:id/inventory/:resourceId/import', (req, res) => {
    if (!catalog) return res.status(403).json({ error: 'Discovery import is disabled' });
    z.object({ confirm: z.literal(true) }).strict().parse(req.body);
    const id = jobId.parse(req.params.id);
    const resourceId = resourceIdSchema.parse(req.params.resourceId);
    const detail = jobs.read(id);
    const row = jobs.readInventory(id)?.find(resource => resource.resource_id === resourceId);
    if (!detail || !row || !targetExists(row.target_id)) return res.status(404).json({ error: 'Resource not found for an eligible discovery target' });
    if (!finished.has(detail.job.state)) {
      return res.status(409).json({ error: 'Wait for the discovery job to finish before importing' });
    }
    const unit = systemdUnit(row);
    if (!unit) return res.status(409).json({ error: 'Only systemd service observations can be imported' });
    const result = importRow(id, row, unit);
    res.status(result.outcome === 'imported' ? 201 : 200).json(result);
  });

  router.post('/jobs/:id/control', (req, res) => {
    const id = jobId.parse(req.params.id);
    const { action } = controlSchema.parse(req.body);
    if (!jobs.read(id)) return res.status(404).json({ error: 'Discovery job not found' });
    const changed = jobs.control(id, action);
    res.json({ changed, ...jobs.read(id) });
    if (action === 'resume') wake();
  });
  return router;
}
