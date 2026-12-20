import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { pingVm } from '../net.js';
import { HttpError, type ServiceRegistry } from '../registry.js';
import type { VmManager } from '../vms.js';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);

const host = z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9_.:-]+$/, 'Invalid hostname').refine((h) => !h.startsWith('-'), 'Invalid hostname');
const vmSchema = z.object({
  id: z.string().optional(),
  credentialId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(60),
  host,
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/, 'Invalid username'),
  authMethod: z.enum(['key', 'password', 'agent']).default('key'),
  privateKeyPath: z.string().max(512).optional(),
  passphrase: z.string().max(512).optional(),
  password: z.string().max(512).optional(),
  useSudo: z.boolean().default(false),
  serviceHost: z.string().trim().max(253).optional(),
  description: z.string().max(300).optional(),
});
const vmCreateSchema = vmSchema.superRefine((vm, ctx) => {
  if (!vm.credentialId && vm.authMethod === 'password' && !vm.password) ctx.addIssue({ code: 'custom', path: ['password'], message: 'Select a vault credential or provide an SSH password' });
  if (!vm.credentialId && vm.authMethod === 'key' && !vm.privateKeyPath) ctx.addIssue({ code: 'custom', path: ['privateKeyPath'], message: 'Select a vault credential or provide a private key path' });
});

export function vmsRouter(vms: VmManager, registry: ServiceRegistry) {
  const r = Router();
  r.get('/', (_req, res) => res.json(registry.vmSummaries()));
  r.get('/:id', (req, res) => {
    const vm = registry.vmSummaries().find((v) => v.id === req.params.id);
    if (!vm) throw new HttpError(404, 'VM not found');
    res.json(vm);
  });
  r.post('/', wrap(async (req, res) => {
    let vm;
    try {
      vm = vms.create(vmCreateSchema.parse(req.body));
    } catch (e) {
      if (e instanceof z.ZodError) throw e;
      throw new HttpError(400, (e as Error).message);
    }
    void registry.discoverVm(vm.id);
    res.status(201).json(registry.vmSummaries().find((v) => v.id === vm.id));
  }));
  r.put('/:id', wrap(async (req, res) => {
    if (!vms.get(req.params.id)) throw new HttpError(404, 'VM not found');
    vms.update(req.params.id, vmSchema.partial().parse(req.body));
    void registry.discoverVm(req.params.id);
    res.json(registry.vmSummaries().find((v) => v.id === req.params.id));
  }));
  r.delete('/:id', (req, res) => {
    if (!vms.remove(req.params.id)) throw new HttpError(404, 'VM not found');
    res.status(204).end();
  });
  r.post('/:id/check', wrap(async (req, res) => {
    if (!vms.get(req.params.id)) throw new HttpError(404, 'VM not found');
    res.json(await vms.check(req.params.id));
  }));
  r.post('/:id/refresh', wrap(async (req, res) => {
    if (!vms.get(req.params.id)) throw new HttpError(404, 'VM not found');
    await registry.discoverVm(req.params.id);
    res.json(registry.vmSummaries().find((v) => v.id === req.params.id));
  }));
  r.post('/:id/ping', wrap(async (req, res) => {
    const vm = vms.get(req.params.id);
    if (!vm) throw new HttpError(404, 'VM not found');
    res.json(await pingVm(vm));
  }));
  return r;
}
