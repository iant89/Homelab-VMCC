import { z } from 'zod';
import type { Transport } from '../transport.js';
import { collectDiscoveryOutput } from './collect.js';
import { validateObservations } from './inventory.js';
import type { DiscoveryProvider } from './jobs.js';

// Format only the approved fields instead of asking Docker for a full inspect or its default JSON output.
const format = '{"id":{{json .ID}},"containerName":{{json .Names}},"image":{{json .Image}},"state":{{json .State}},"ports":{{json .Ports}}}';
const row = z.object({ id: z.string(), containerName: z.string(), image: z.string(), state: z.string(), ports: z.string() }).strict();

export function dockerProvider(
  transportFor: (targetId: string) => Pick<Transport, 'exec'>,
  appliesTo: (targetId: string) => boolean,
): DiscoveryProvider {
  return {
    appliesTo,
    retryInterrupted: true,
    async run(targetId) {
      if (!appliesTo(targetId)) throw new Error('Docker discovery is not enabled for this target');
      const output = await collectDiscoveryOutput(transportFor(targetId), [
        'env', '-u', 'DOCKER_HOST', '-u', 'DOCKER_CONTEXT', 'docker', '--host', 'unix:///var/run/docker.sock',
        'container', 'ls', '--all', '--no-trunc', '--format', format,
      ], 512 * 1024);
      const lines = output.trim() ? output.trim().split('\n') : [];
      if (lines.length > 2000) throw new Error('Docker discovery exceeded its resource limit');
      return validateObservations(lines.map(line => {
        const { id, ...detected } = row.parse(JSON.parse(line));
        return { kind: 'docker-container', nativeKey: id, detected };
      }));
    },
  };
}
