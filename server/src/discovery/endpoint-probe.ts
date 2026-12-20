import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import { discoveryBrowserUrl } from '../../../shared/discovery-url.js';

export type ServerHint = 'nginx' | 'apache' | 'caddy' | 'lighttpd' | 'microsoft-iis' | 'envoy';

function serverHint(header: string | undefined): ServerHint | undefined {
  const label = header?.trim().split(/[\s/(]/, 1)[0]?.toLowerCase();
  switch (label) {
    case 'nginx': case 'apache': case 'caddy': case 'lighttpd': case 'microsoft-iis': case 'envoy': return label;
  }
}

export type ProbeResult = { outcome: 'responded' | 'redirect' | 'timeout' | 'unreachable'; statusCode?: number; serverHint?: ServerHint };
export type ProbeDecision = ProbeResult | { outcome: 'not_approved' | 'busy' };

/** Automated probes intentionally support only explicitly approved private IPv4 URLs. */
function supportedUrl(value: string): string | null {
  const canonical = discoveryBrowserUrl(value);
  if (!canonical) return null;
  const url = new URL(canonical);
  if (!isIPv4(url.hostname) || canonical.includes('?') || canonical.includes('#')) return null;
  const [first, second] = url.hostname.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
    ? canonical : null;
}

export function approvedProbeUrls(raw: string | undefined, warn: (message: string) => void = console.warn): ReadonlySet<string> {
  if (!raw?.trim()) return new Set();
  const urls = raw.split(',').map(value => supportedUrl(value));
  if (urls.length > 100 || urls.some(url => url === null)) {
    warn('[discovery] Endpoint tests disabled: VMCC_DISCOVERY_TEST_URLS must list up to 100 exact HTTP(S) URLs on private IPv4 addresses, without credentials, query strings, or fragments.');
    return new Set();
  }
  return new Set(urls as string[]);
}

/** No body, DNS, redirects, proxy, TLS bypass, or retries for authorized probes. */
export function probeHead(url: URL, timeoutMs = 4000, includeHint = false): Promise<ProbeResult> {
  return new Promise(resolve => {
    const signal = AbortSignal.timeout(timeoutMs);
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, { method: 'HEAD', agent: false, rejectUnauthorized: true, signal, maxHeaderSize: 8192 }, response => {
      const statusCode = response.statusCode;
      const hint = includeHint && typeof response.headers.server === 'string' ? serverHint(response.headers.server) : undefined;
      resolve({ ...(hint ? { serverHint: hint } : {}), outcome: [300, 301, 302, 303, 307, 308].includes(statusCode ?? 0) ? 'redirect' : 'responded', statusCode });
      response.destroy();
    });
    request.on('error', () => resolve({ outcome: signal.aborted ? 'timeout' : 'unreachable' }));
    request.end();
  });
}

export function createEndpointProbe(allowed: ReadonlySet<string>, probe = probeHead) {
  const active = new Set<string>();
  return async (savedUrl: string, includeHint = false): Promise<ProbeDecision> => {
    const url = supportedUrl(savedUrl);
    if (!url || !allowed.has(url)) return { outcome: 'not_approved' };
    if (active.size >= 4 || active.has(url)) return { outcome: 'busy' };
    active.add(url);
    try { return await probe(new URL(url), 4000, includeHint); }
    finally { active.delete(url); }
  };
}
