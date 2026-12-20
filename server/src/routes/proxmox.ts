import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { HttpError } from '../registry.js';
import { proxmoxManager } from '../proxmox.js';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
const schema = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().url().max(500),
  tokenId: z.string().trim().min(1).max(200).regex(/^[^=!\s]+@[^=!\s]+![^=!\s]+$/, 'Use the Proxmox token ID format user@realm!tokenid'),
  tokenSecret: z.string().max(1024).optional(),
  verifyTls: z.boolean().default(true),
});

export function proxmoxRouter() {
  const r = Router();
  r.get('/', (_req, res) => res.json(proxmoxManager.list()));
  r.post('/', wrap(async (req, res) => {
    try { res.status(201).json(await proxmoxManager.create(schema.parse(req.body))); }
    catch (e) { if (e instanceof z.ZodError) throw e; throw new HttpError(400, (e as Error).message); }
  }));
  r.put('/:id', wrap(async (req, res) => {
    try { res.json(await proxmoxManager.update(req.params.id, schema.parse(req.body))); }
    catch (e) { if (e instanceof z.ZodError) throw e; throw new HttpError(400, (e as Error).message); }
  }));
  r.delete('/:id', (req, res) => {
    if (!proxmoxManager.remove(req.params.id)) throw new HttpError(404, 'Proxmox connection not found');
    res.status(204).end();
  });
  r.post('/:id/test', wrap(async (req, res) => res.json(await proxmoxManager.test(req.params.id))));
  r.get('/:id/guests', wrap(async (req, res) => res.json(await proxmoxManager.guests(req.params.id))));
  r.get('/:id/guests/:node/:type/:vmid/ips', wrap(async (req, res) => {
    const node = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).parse(req.params.node);
    const type = z.enum(['qemu', 'lxc']).parse(req.params.type);
    const vmid = z.coerce.number().int().positive().safe().parse(req.params.vmid);
    res.json(await proxmoxManager.guestIps(req.params.id, node, type, vmid));
  }));
  r.post('/:id/guests/:node/:type/:vmid/:action', wrap(async (req, res) => {
    const type = z.enum(['qemu', 'lxc']).parse(req.params.type);
    const action = z.enum(['start', 'shutdown', 'reboot']).parse(req.params.action);
    const vmid = z.coerce.number().int().positive().parse(req.params.vmid);
    const task = await proxmoxManager.action(req.params.id, req.params.node, type, vmid, action);
    res.json({ task });
  }));
  return r;
}
