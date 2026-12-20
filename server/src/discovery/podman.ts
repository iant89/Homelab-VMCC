import { z } from 'zod';
import type { Transport } from '../transport.js';
import { collectDiscoveryOutput } from './collect.js';
import { validateObservations } from './inventory.js';
import type { DiscoveryProvider } from './jobs.js';

const row = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  containerName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/),
  image: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@/\[\]-]{0,511}$/),
  state: z.string().regex(/^[A-Za-z0-9_.@:-]{1,64}$/),
  ports: z.string().max(4096).regex(/^[A-Za-z0-9 .,:/\[\]>-]*$/),
}).strict();
const format = '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Ports}}';
const localPodman = ['env', '-u', 'CONTAINER_HOST', '-u', 'CONTAINER_CONNECTION', 'LC_ALL=C', 'podman'];

export function podmanProvider(
  transportFor: (targetId: string) => Pick<Transport, 'exec'>,
  appliesTo: (targetId: string) => boolean,
): DiscoveryProvider {
  return {
    appliesTo,
    retryInterrupted: true,
    async run(targetId) {
      if (!appliesTo(targetId)) throw new Error('Podman discovery is not enabled for this target');
      const transport = transportFor(targetId);
      const rootlessOutput = await collectDiscoveryOutput(transport,
        [...localPodman, 'info', '--format', '{{.Host.Security.Rootless}}'], 64);
      const rootless = rootlessOutput.trim();
      if (rootless !== 'true' && rootless !== 'false') throw new Error('Podman did not report a supported local security scope');
      const output = await collectDiscoveryOutput(transport, [
        ...localPodman, 'ps', '--all', '--no-trunc', '--format', format,
      ], 512 * 1024);
      const lines = output.trim() ? output.trim().split('\n') : [];
      if (lines.length > 2000) throw new Error('Podman discovery exceeded its resource limit');
      return validateObservations(lines.map(line => {
        const fields = line.split('\t');
        if (fields.length !== 5) throw new Error('Podman returned a malformed container row');
        const [id, containerName, image, state, ports] = fields;
        const { id: _id, ...detected } = row.parse({ id, containerName, image, state, ports });
        return {
          kind: 'podman-container',
          nativeKey: id,
          detected: { ...detected, scope: rootless === 'true' ? 'rootless' : 'rootful' },
        };
      }));
    },
  };
}
