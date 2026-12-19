import { Router } from 'express';
import { z } from 'zod';
import { VM_ID_RE } from '../vms.js';
import { DiscoveryJobs, DiscoveryQueueFull } from './jobs.js';

const createSchema = z.object({
  targetId: z.string().regex(VM_ID_RE),
  providers: z.array(z.string().min(1).max(64)).min(1).max(16)
    .refine(ids => new Set(ids).size === ids.length, 'Duplicate providers'),
}).strict();
const listSchema = z.object({
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100)).optional(),
  offset: z.string().regex(/^\d{1,9}$/).transform(Number).optional(),
}).strict();
const controlSchema = z.object({ action: z.enum(['pause', 'resume', 'cancel']) }).strict();
const jobId = z.string().uuid();

export function discoveryRouter(jobs: DiscoveryJobs, targetExists: (id: string) => boolean, wake: () => void,
  targets: () => { mode: 'demo' | 'ssh'; targets: { id: string; name: string }[] }) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/targets', (_req, res) => res.json(targets()));

  router.get('/jobs', (req, res) => {
    const { limit = 25, offset = 0 } = listSchema.parse(req.query);
    const rows = jobs.list(limit + 1, offset);
    res.json({ jobs: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null });
  });

  router.post('/jobs', (req, res) => {
    const { targetId, providers } = createSchema.parse(req.body);
    if (!targetExists(targetId)) return res.status(404).json({ error: 'Discovery target not found' });
    if (providers.some(id => !jobs.hasProvider(id))) return res.status(400).json({ error: 'Unknown discovery provider' });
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
    res.json({ inventory });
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
