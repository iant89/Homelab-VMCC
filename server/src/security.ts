import type { IncomingMessage } from 'node:http';

const extra = (process.env.VMCC_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Same-origin check to stop other websites from driving the API / terminals through the browser. */
export function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser client (curl, scripts)
  try {
    return new URL(origin).host === req.headers.host || extra.includes(origin);
  } catch {
    return false;
  }
}
