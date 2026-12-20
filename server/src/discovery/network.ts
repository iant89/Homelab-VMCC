import { isIP } from 'node:net';
import { z } from 'zod';
import type { Transport } from '../transport.js';
import { collectDiscoveryOutput } from './collect.js';
import { validateObservations, type Observation } from './inventory.js';
import type { DiscoveryProvider } from './jobs.js';

const interfaceRow = z.object({
  ifname: z.string(), operstate: z.string(),
  addr_info: z.array(z.object({ family: z.string(), local: z.string(), prefixlen: z.number().int() })).max(128).optional(),
});

function normalizeAddress(value: string): string {
  const unbracketed = value.replace(/^\[([^\]]+)\](%[a-zA-Z0-9_.-]+)?$/, '$1$2');
  const [ip, zone, ...rest] = unbracketed.split('%');
  const version = isIP(ip);
  if (!version || rest.length || (zone !== undefined && !/^[a-zA-Z0-9_.-]{1,64}$/.test(zone))) {
    throw new Error('Unsupported local address');
  }
  const address = version === 6 ? new URL(`http://[${ip}]/`).hostname.slice(1, -1) : ip;
  return zone ? `${address}%${zone}` : address;
}

function parseInterfaces(output: string): Observation[] {
  return z.array(interfaceRow).max(512).parse(JSON.parse(output)).map(row => {
    const addresses = new Set<string>();
    for (const addr of row.addr_info ?? []) {
      if (addr.family !== 'inet' && addr.family !== 'inet6') continue;
      const family = addr.family === 'inet' ? 4 : 6;
      if (isIP(addr.local) !== family || addr.prefixlen < 0 || addr.prefixlen > (family === 4 ? 32 : 128)) {
        throw new Error('Invalid interface address');
      }
      addresses.add(`${normalizeAddress(addr.local)}/${addr.prefixlen}`);
    }
    return { kind: 'network-interface', nativeKey: row.ifname, detected: { operState: row.operstate, addresses: [...addresses].sort().join(', ') } };
  });
}

function parseListeners(output: string): Observation[] {
  const rows = new Map<string, Observation>();
  for (const line of output.trim().split('\n')) {
    if (!line.trim()) continue;
    // ss -H -lntu: Netid State Recv-Q Send-Q LocalAddress:Port PeerAddress:Port.
    const [protocol, state, , , local] = line.trim().split(/\s+/);
    if ((protocol !== 'tcp' && protocol !== 'udp') || !state || !local) throw new Error('Invalid local listener row');
    const separator = local.lastIndexOf(':');
    const host = local.slice(0, separator);
    const port = local.slice(separator + 1);
    if (separator <= 0 || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error('Invalid local listener port');
    const address = host === '*' ? '*' : normalizeAddress(host);
    const nativeKey = `${protocol}:${address}:${port}`;
    rows.set(nativeKey, { kind: 'network-listener', nativeKey, detected: { protocol, state, address, port } });
    if (rows.size > 2000) throw new Error('Local listener limit exceeded');
  }
  return [...rows.values()];
}

export function networkProvider(transportFor: (targetId: string) => Pick<Transport, 'exec'>,
  appliesTo: (targetId: string) => boolean): DiscoveryProvider {
  return {
    appliesTo,
    retryInterrupted: true,
    async run(targetId) {
      if (!appliesTo(targetId)) throw new Error('Local network discovery is not enabled for this target');
      const transport = transportFor(targetId);
      const interfaces = parseInterfaces(await collectDiscoveryOutput(transport, ['ip', '-j', 'address', 'show'], 512 * 1024));
      const listeners = parseListeners(await collectDiscoveryOutput(transport, ['ss', '-H', '-lntu'], 512 * 1024));
      return validateObservations([...interfaces, ...listeners]);
    },
  };
}
