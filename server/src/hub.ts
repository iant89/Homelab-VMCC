import type { Response } from 'express';

export function sseHeaders(res: Response) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
}

/** Server-sent-events fan-out for realtime registry updates. */
class Hub {
  private clients = new Set<Response>();
  add(res: Response) {
    sseHeaders(res);
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
  }
  publish(event: string, data: unknown) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) c.write(msg);
  }
  heartbeat() {
    for (const c of this.clients) c.write(': ping\n\n');
  }
}
export const hub = new Hub();
setInterval(() => hub.heartbeat(), 25000).unref();
