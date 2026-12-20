import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { HttpError } from '../registry.js';
import type { VmManager } from '../vms.js';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

const credentialSchema = z.object({
  name: z.string().trim().min(1).max(80),
  username: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/, 'Invalid username'),
  authMethod: z.enum(['key', 'password', 'agent']),
  privateKeyPath: z.string().trim().min(1).max(512).optional(),
  password: z.string().min(1).max(512).optional(),
  passphrase: z.string().max(512).optional(),
}).superRefine((credential, ctx) => {
  if (credential.authMethod === 'password' && !credential.password) ctx.addIssue({ code: 'custom', path: ['password'], message: 'Password authentication requires a password' });
  if (credential.authMethod === 'key' && !credential.privateKeyPath) ctx.addIssue({ code: 'custom', path: ['privateKeyPath'], message: 'Key authentication requires a private key path' });
  if (credential.authMethod !== 'password' && credential.password) ctx.addIssue({ code: 'custom', path: ['password'], message: 'Password is only used with password authentication' });
  if (credential.authMethod !== 'key' && credential.passphrase) ctx.addIssue({ code: 'custom', path: ['passphrase'], message: 'Passphrases are only used with key authentication' });
});

export function credentialsRouter(vms: VmManager) {
  const router = Router();
  router.get('/', (_req, res) => res.json(vms.listCredentials()));
  router.post('/', wrap(async (req, res) => {
    try { res.status(201).json(vms.createCredential(credentialSchema.parse(req.body))); }
    catch (error) {
      if (error instanceof z.ZodError) throw error;
      throw new HttpError(400, (error as Error).message);
    }
  }));
  router.delete('/:id', (req, res) => {
    try {
      if (!vms.removeCredential(req.params.id)) throw new HttpError(404, 'Credential not found');
      res.status(204).end();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(409, (error as Error).message);
    }
  });
  return router;
}
