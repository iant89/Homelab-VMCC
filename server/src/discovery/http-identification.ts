import type { ProbeDecision } from './endpoint-probe.js';
import { validateObservations, type ApprovedEndpoint, type Observation } from './inventory.js';
import type { DiscoveryProvider } from './jobs.js';

export function httpIdentificationProvider(
  configuredEndpoints: (targetId: string) => readonly ApprovedEndpoint[],
  probe: (url: string, includeHint: boolean) => Promise<ProbeDecision>,
  appliesTo: (targetId: string) => boolean,
): DiscoveryProvider {
  return {
    appliesTo,
    async run(targetId) {
      if (!appliesTo(targetId)) throw new Error('HTTP identification is not enabled for this target');
      const endpoints = new Map(configuredEndpoints(targetId).map(item => [item.url, item.resourceIds]));
      if (endpoints.size > 8) throw new Error('HTTP identification allows at most eight approved endpoints per target');
      const rows: Observation[] = [];
      for (const [url, sourceResourceIds] of endpoints) {
        const result = await probe(url, true);
        if (result.outcome === 'not_approved') continue;
        const hint = 'serverHint' in result ? result.serverHint : undefined;
        rows.push({ kind: 'http-endpoint', nativeKey: url, sourceResourceIds, detected: {
          outcome: result.outcome,
          status: 'statusCode' in result && result.statusCode ? String(result.statusCode) : 'unknown',
          serverHint: hint ?? 'unknown', confidence: hint ? 'low' : 'none',
        } });
      }
      return validateObservations(rows);
    },
  };
}
