import type { Transport } from '../transport.js';
import { collectDiscoveryOutput } from './collect.js';
import { processName, validateObservations } from './inventory.js';
import type { DiscoveryProvider } from './jobs.js';

const maxProcesses = 16_384;

export function processProvider(transportFor: (targetId: string) => Pick<Transport, 'exec'>,
  appliesTo: (targetId: string) => boolean): DiscoveryProvider {
  return {
    appliesTo,
    retryInterrupted: true,
    async run(targetId) {
      if (!appliesTo(targetId)) throw new Error('Process inventory is not enabled for this target');
      // comm is the task name, not args or the executable's full path. Do not request args or read /proc environ.
      const output = await collectDiscoveryOutput(transportFor(targetId), ['env', 'LC_ALL=C', 'ps', '-e', '-o', 'comm='], 256 * 1024);
      const lines = output.split('\n').filter(line => line.trim());
      if (lines.length > maxProcesses) throw new Error('Process inventory exceeded its row limit');
      const counts = new Map<string, number>();
      for (const line of lines) {
        const name = line.trim();
        if (!processName.safeParse(name).success) continue;
        counts.set(name, (counts.get(name) ?? 0) + 1);
        if (counts.size > 2000) throw new Error('Process inventory exceeded its resource limit');
      }
      if (lines.length && !counts.size) throw new Error('Process inventory returned no supported task names');
      return validateObservations([...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({
        kind: 'process-group', nativeKey: name, detected: { taskName: name, instances: String(count) },
      })));
    },
  };
}
