import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { PingResult, TestConnectionResult, VmConfig } from '../../shared/types.js';

/** Bounded ICMP ping. Arguments are fixed; only a resolved IP address is ever passed to the binary. */
export async function pingVm(vm: VmConfig): Promise<PingResult> {
  const start = Date.now();
  const base = { target: vm.host, testedAt: new Date().toISOString() };
  if (vm.mock) {
    const offline = !!vm.mock.offline || (vm.mock.offlineAfterMs !== undefined && process.uptime() * 1000 > vm.mock.offlineAfterMs);
    const rtts = [0.4, 0.5, 0.45, 0.6].map((v) => v + Math.random() * 0.8);
    return {
      ...base, ip: '10.0.0.' + (1 + (vm.id.length * 7) % 200), method: 'simulated', durationMs: 3000,
      outcome: offline ? 'host_unreachable' : 'success', message: offline ? 'Simulated host is unreachable (100% packet loss).' : 'Simulated replies received.',
      transmitted: 4, received: offline ? 0 : 4, lossPercent: offline ? 100 : 0,
      ...(offline ? {} : { minMs: round(Math.min(...rtts)), avgMs: round(rtts.reduce((a, b) => a + b) / 4), maxMs: round(Math.max(...rtts)) }),
    };
  }

  let ip = vm.host;
  if (!net.isIP(vm.host)) {
    try {
      ip = (await dns.lookup(vm.host)).address;
    } catch (e) {
      return { ...base, outcome: 'dns_failure', message: `DNS resolution failed for ${vm.host}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`, transmitted: 0, received: 0, lossPercent: 100, durationMs: Date.now() - start, method: 'icmp' };
    }
  }
  const count = 4;
  const res = await new Promise<{ out: string; code: number | string | null; missing: boolean }>((resolve) => {
    execFile('ping', ['-c', String(count), '-W', '2', '-w', '10', ip], { timeout: 15000 }, (err, stdout) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null;
      resolve({ out: stdout, code: e ? (e.code ?? 1) : 0, missing: e?.code === 'ENOENT' });
    });
  });
  if (res.missing) return tcpPing(vm, ip, start, base);
  const tx = /(\d+) packets transmitted, (\d+) (?:packets )?received/.exec(res.out);
  const rtt = /= ([\d.]+)\/([\d.]+)\/([\d.]+)/.exec(res.out);
  const transmitted = tx ? Number(tx[1]) : count;
  const received = tx ? Number(tx[2]) : 0;
  const lossPercent = Math.round(((transmitted - received) / Math.max(transmitted, 1)) * 100);
  const outcome = res.code === 2 && !tx ? 'error' : received === 0 ? 'host_unreachable' : lossPercent > 0 ? 'packet_loss' : 'success';
  const message = {
    success: `All ${transmitted} packets received.`,
    packet_loss: `${lossPercent}% packet loss — the link is unreliable.`,
    host_unreachable: 'No replies received. The host is down, unreachable, or blocking ICMP.',
    error: 'Ping failed to run (network unreachable or insufficient permissions).',
    dns_failure: '',
  }[outcome];
  return {
    ...base, ip, outcome, message, transmitted, received, lossPercent, method: 'icmp', durationMs: Date.now() - start,
    ...(rtt ? { minMs: Number(rtt[1]), avgMs: Number(rtt[2]), maxMs: Number(rtt[3]) } : {}),
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Fallback when the `ping` binary is not installed: 4 timed TCP connects to the SSH port. */
async function tcpPing(vm: VmConfig, ip: string, start: number, base: { target: string; testedAt: string }): Promise<PingResult> {
  const times: number[] = [];
  let refused = 0;
  for (let i = 0; i < 4; i++) {
    const t0 = process.hrtime.bigint();
    const r = await new Promise<'ok' | 'refused' | 'fail'>((resolve) => {
      const s = net.connect({ host: ip, port: vm.port, timeout: 2000 });
      s.on('connect', () => { s.destroy(); resolve('ok'); });
      s.on('timeout', () => { s.destroy(); resolve('fail'); });
      s.on('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ECONNREFUSED' ? 'refused' : 'fail'));
    });
    if (r !== 'fail') { times.push(Number(process.hrtime.bigint() - t0) / 1e6); if (r === 'refused') refused++; }
  }
  const received = times.length;
  const lossPercent = Math.round(((4 - received) / 4) * 100);
  return {
    ...base, ip, method: 'tcp', transmitted: 4, received, lossPercent, durationMs: Date.now() - start,
    outcome: received === 0 ? 'host_unreachable' : lossPercent > 0 ? 'packet_loss' : 'success',
    message: (received === 0 ? 'No TCP response from the host.' : 'Measured with TCP connects') + ` (ICMP ping is not installed on the control center${refused ? `; port ${vm.port} refused but host responded` : ''}).`,
    ...(received ? { minMs: round(Math.min(...times)), avgMs: round(times.reduce((a, b) => a + b) / received), maxMs: round(Math.max(...times)) } : {}),
  };
}

/** HTTP(S) reachability check of a service endpoint. Redirects are reported, not followed. */
export async function testEndpoint(url: string | undefined): Promise<TestConnectionResult> {
  const testedAt = new Date().toISOString();
  if (!url) return { outcome: 'no_url', message: 'No service URL is configured for this service.', tls: { applicable: false }, testedAt };
  let u: URL;
  try {
    u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('unsupported protocol');
  } catch {
    return { outcome: 'error', message: `Invalid service URL: ${url}`, endpoint: url, tls: { applicable: false }, testedAt };
  }
  const isTls = u.protocol === 'https:';
  const attempt = (insecure: boolean) =>
    new Promise<TestConnectionResult>((resolve) => {
      const t0 = process.hrtime.bigint();
      const lib = isTls ? https : http;
      const elapsed = () => Math.round(Number(process.hrtime.bigint() - t0) / 1e4) / 100;
      const req = lib.request(u, { method: 'GET', timeout: 8000, rejectUnauthorized: !insecure, headers: { 'user-agent': 'vm-control-center/healthcheck' } }, (res) => {
        const sock = res.socket as import('node:tls').TLSSocket;
        const cert = isTls ? sock.getPeerCertificate?.() : undefined;
        const code = res.statusCode ?? 0;
        const tls = isTls
          ? { applicable: true, valid: !insecure, protocol: sock.getProtocol?.() ?? undefined, issuer: [cert?.issuer?.CN].flat()[0], validTo: cert?.valid_to, ...(insecure ? { error: 'Certificate could not be verified' } : {}) }
          : { applicable: false };
        const good = code < 400;
        res.resume();
        req.destroy();
        resolve({
          outcome: good ? 'success' : 'http_error', endpoint: url, statusCode: code, statusText: res.statusMessage, responseTimeMs: elapsed(), tls, testedAt,
          message: good ? `Endpoint responded with HTTP ${code}.` : `Endpoint is reachable but returned HTTP ${code} ${res.statusMessage ?? ''}`.trim(),
        });
      });
      req.on('timeout', () => { req.destroy(new Error('ETIMEDOUT')); });
      req.on('error', (e: NodeJS.ErrnoException) => resolve(mapError(e, url, isTls, elapsed(), testedAt)));
      req.end();
    });
  const first = await attempt(false);
  // Certificate problem: retry without verification so the user still learns whether the service answers.
  if (first.outcome === 'tls_failure') {
    const second = await attempt(true);
    if (second.statusCode) return { ...second, message: `${first.message} The service itself responded with HTTP ${second.statusCode}.`, tls: { applicable: true, valid: false, error: first.tls.error } };
  }
  return first;
}

function mapError(e: NodeJS.ErrnoException, endpoint: string, isTls: boolean, ms: number, testedAt: string): TestConnectionResult {
  const code = e.code ?? e.message;
  const tls = { applicable: isTls };
  const mk = (outcome: TestConnectionResult['outcome'], message: string, extra: Partial<TestConnectionResult> = {}): TestConnectionResult =>
    ({ outcome, message, endpoint, responseTimeMs: ms, tls, testedAt, ...extra });
  if (code === 'ECONNREFUSED') return mk('refused', 'Connection refused — nothing is listening on that port (is the service running and the port correct?).');
  if (code === 'ETIMEDOUT' || /ETIMEDOUT|timeout/i.test(e.message)) return mk('timeout', 'Connection timed out after 8s — the host is unreachable or a firewall is dropping packets.');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return mk('dns_failure', `DNS lookup failed for the endpoint hostname (${code}).`);
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return mk('error', `Network unreachable (${code}).`);
  if (/CERT|SSL|TLS|self.signed|certificate|ERR_TLS/i.test(`${code} ${e.message}`)) {
    return mk('tls_failure', `TLS verification failed: ${e.message}.`, { tls: { applicable: true, valid: false, error: e.message } });
  }
  return mk('error', `Connection error: ${e.message}`);
}
