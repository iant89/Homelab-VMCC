import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { LOG_LINE_OPTIONS, type LifecycleOp } from '../../../shared/types.js';
import { sseHeaders } from '../hub.js';
import { pingVm, testEndpoint } from '../net.js';
import { HttpError, type ServiceRegistry } from '../registry.js';
import { journalArgv } from '../systemd.js';
import type { VmManager } from '../vms.js';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);

const urlSchema = z.object({
  urlOverride: z.string().max(2048).optional(),
  protocol: z.enum(['http', 'https']).optional(),
  host: z.string().max(255).optional(),
  port: z.number().int().min(1).max(65535).nullish().transform((v) => v ?? undefined),
  path: z.string().max(512).optional(),
});
const configSchema = z.object({
  displayName: z.string().max(100).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  tags: z.array(z.string().max(32)).max(20).optional(),
  monitoring: z.object({ enabled: z.boolean().optional(), alertOnFailure: z.boolean().optional() }).optional(),
  url: urlSchema.nullable().optional(),
}).strict();

const linesSchema = z.coerce.number().int().refine((n) => (LOG_LINE_OPTIONS as readonly number[]).includes(n), 'lines must be 50, 100, 250 or 500');

export function servicesRouter(registry: ServiceRegistry, vms: VmManager) {
  const r = Router();

  r.get('/', (_req, res) => res.json({ services: registry.list(), summary: registry.summary() }));
  r.get('/summary', (_req, res) => res.json(registry.summary()));

  r.post('/discover', wrap(async (req, res) => {
    const { vmId } = z.object({ vmId: z.string().optional() }).parse(req.body ?? {});
    if (vmId) {
      if (!vms.get(vmId)) throw new HttpError(404, 'VM not found');
      await registry.discoverVm(vmId);
    } else await registry.discoverAll();
    res.json({ services: registry.list(), summary: registry.summary() });
  }));
  r.post('/refresh-all', wrap(async (_req, res) => {
    await registry.discoverAll();
    res.json({ services: registry.list(), summary: registry.summary() });
  }));

  r.get('/:id', (req, res) => {
    const s = registry.get(req.params.id);
    if (!s) throw new HttpError(404, 'Service not found');
    res.json(s);
  });

  r.get('/:id/logs', wrap(async (req, res) => {
    const lines = linesSchema.parse(req.query.lines ?? 100);
    res.json({ lines: await registry.logs(req.params.id, lines), requested: lines, fetchedAt: new Date().toISOString() });
  }));

  /** Live `journalctl -f` over server-sent events. */
  r.get('/:id/logs/stream', wrap(async (req, res) => {
    const lines = linesSchema.parse(req.query.lines ?? 100);
    const { rec, vm } = registry.require(req.params.id);
    if (vms.status(vm.id).state !== 'online') throw new HttpError(409, `${vm.name} is unreachable`);
    sseHeaders(res);
    let buf = '';
    const send = (line: string) => res.write(`data: ${JSON.stringify(line)}\n\n`);
    let handle: { close(): void; done: Promise<void> } | undefined;
    let closed = false;
    req.on('close', () => { closed = true; handle?.close(); });
    try {
      handle = await vms.transport(vm).stream(journalArgv(rec.unitName, lines, true), (chunk) => {
        buf += chunk;
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        for (const p of parts) if (p) send(p);
      }, { sudo: true });
      if (closed) return handle.close();
      void handle.done.then(() => { if (!closed) { res.write('event: end\ndata: {}\n\n'); res.end(); } });
    } catch (e) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: (e as Error).message })}\n\n`);
      res.end();
    }
  }));

  r.get('/:id/metrics', wrap(async (req, res) => res.json(await registry.metrics(req.params.id))));
  r.get('/:id/dependencies', wrap(async (req, res) => res.json(await registry.dependencies(req.params.id))));

  r.put('/:id/config', wrap(async (req, res) => {
    res.json(registry.updateConfig(req.params.id, configSchema.parse(req.body) as never));
  }));

  for (const op of ['start', 'stop', 'restart', 'enable', 'disable'] as LifecycleOp[]) {
    r.post(`/:id/${op}`, wrap(async (req, res) => res.json(await registry.operate(req.params.id, op))));
  }

  r.post('/:id/refresh', wrap(async (req, res) => res.json(await registry.refreshService(req.params.id))));

  /** Pings the VM hosting the service (from the control center). Works even when SSH is down. */
  r.post('/:id/ping', wrap(async (req, res) => {
    const { vm } = registry.require(req.params.id);
    res.json(await pingVm(vm));
  }));

  /** HTTP(S) check of the configured service endpoint. */
  r.post('/:id/test-connection', wrap(async (req, res) => {
    registry.require(req.params.id);
    res.json(await testEndpoint(registry.get(req.params.id)?.serviceUrl));
  }));

  return r;
}
