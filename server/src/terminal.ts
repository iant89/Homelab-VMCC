import type { IncomingMessage, Server } from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import { WebSocketServer, type WebSocket } from 'ws';
import { originAllowed } from './security.js';
import type { ShellHandle } from './transport.js';
import type { VmManager } from './vms.js';

/** Interactive xterm.js sessions: browser WebSocket <-> SSH shell on the chosen VM. */
export function attachTerminals(server: Server, vms: VmManager) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/ws/terminal') return socket.destroy();
    if (!originAllowed(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => void handle(ws, url));
  });

  async function handle(ws: WebSocket, url: URL) {
    const send = (m: object) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
    const vm = vms.get(url.searchParams.get('vmId') ?? '');
    if (!vm) {
      send({ type: 'error', message: 'Unknown VM' });
      return ws.close();
    }
    const clamp = (v: string | null, d: number) => Math.min(Math.max(Number(v) || d, 10), 500);
    let shell: ShellHandle;
    try {
      shell = await vms.transport(vm).shell({ cols: clamp(url.searchParams.get('cols'), 80), rows: clamp(url.searchParams.get('rows'), 24) });
    } catch (e) {
      vms.dropTransport(vm.id);
      vms.setStatus(vm.id, { state: 'offline', error: (e as Error).message });
      send({ type: 'error', message: `Could not open a shell on ${vm.name}: ${(e as Error).message}` });
      return ws.close();
    }
    const dec = new StringDecoder('utf8');
    shell.onData((d) => send({ type: 'data', data: dec.write(d) }));
    shell.onClose(() => { send({ type: 'exit' }); ws.close(); });
    send({ type: 'ready' });
    ws.on('message', (raw) => {
      try {
        const m = JSON.parse(raw.toString());
        if (m.type === 'input' && typeof m.data === 'string') shell.write(m.data);
        else if (m.type === 'resize') shell.resize(clamp(String(m.cols), 80), clamp(String(m.rows), 24));
      } catch { /* ignore malformed frames */ }
    });
    ws.on('close', () => shell.close());
    ws.on('error', () => shell.close());
  }
}
