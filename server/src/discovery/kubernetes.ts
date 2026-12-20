import { z } from 'zod';
import type { Transport } from '../transport.js';
import { collectDiscoveryOutput } from './collect.js';
import type { DiscoveryDiagnosticCode, DiscoveryProvider, DiscoveryProviderResult } from './jobs.js';
import type { Observation } from './inventory.js';

const namespaceName = z.string().regex(/^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/);
const objectName = z.string().regex(/^[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?$/);
const contextName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,127}$/);
const namespaceStatus = z.enum(['active', 'terminating', 'unknown']);
const phase = z.enum(['pending', 'running', 'succeeded', 'failed', 'unknown']);
const resourceTypeSchema = z.enum(['deployment', 'statefulset', 'daemonset', 'service', 'pod']);
const localKubectl = ['env', '-u', 'KUBECONFIG', '-u', 'KUBERNETES_MASTER', 'LC_ALL=C', 'kubectl'];
const namespaceTemplate = 'jsonpath={range .items[*]}{.metadata.name}{"\\t"}{.status.phase}{"\\n"}{end}';
const resourcesTemplate = 'jsonpath={range .items[*]}{.kind}{"\\t"}{.metadata.namespace}{"\\t"}{.metadata.name}{"\\t"}{.status.phase}{"\\n"}{end}';

function lines(output: string): string[] {
  const text = output.replace(/^\n+|\n+$/g, '');
  return text ? text.split('\n') : [];
}

function parseNamespaces(output: string, context: string): Observation[] {
  const records = lines(output);
  if (records.length > 2000) throw new Error('Kubernetes discovery exceeded its resource limit');
  return records.map(line => {
    const fields = line.split('\t');
    if (fields.length !== 2) throw new Error('Kubernetes returned a malformed namespace row');
    const [rawName, rawStatus] = fields;
    const name = namespaceName.parse(rawName);
    const status = namespaceStatus.parse(rawStatus.toLowerCase() || 'unknown');
    return {
      kind: 'kubernetes-namespace',
      nativeKey: `${context}:${name}`,
      detected: { context, name, status },
    };
  });
}

function parseResources(output: string, context: string): Observation[] {
  const records = lines(output);
  if (records.length > 2000) throw new Error('Kubernetes discovery exceeded its resource limit');
  return records.map(line => {
    const fields = line.split('\t');
    if (fields.length !== 4) throw new Error('Kubernetes returned a malformed resource row');
    const [rawKind, rawNamespace, rawName, rawPhase] = fields;
    const resourceType = resourceTypeSchema.parse(rawKind.toLowerCase());
    const namespace = namespaceName.parse(rawNamespace);
    const name = objectName.parse(rawName);
    const detected: {
      context: string;
      resourceType: z.infer<typeof resourceTypeSchema>;
      namespace: string;
      name: string;
      phase?: z.infer<typeof phase>;
    } = { context, resourceType, namespace, name };
    if (resourceType === 'pod') detected.phase = phase.parse(rawPhase.toLowerCase() || 'unknown');
    return {
      kind: 'kubernetes-resource',
      nativeKey: `${context}:${resourceType}:${namespace}:${name}`,
      detected,
    };
  });
}

export function kubernetesProvider(
  transportFor: (targetId: string) => Pick<Transport, 'exec'>,
  contextFor: (targetId: string) => string | undefined,
  sshTargetAllowed: (targetId: string) => boolean,
): DiscoveryProvider {
  const contextForAllowedTarget = (targetId: string) => sshTargetAllowed(targetId) ? contextFor(targetId) : undefined;
  const collect = async (targetId: string): Promise<DiscoveryProviderResult> => {
    const context = contextForAllowedTarget(targetId);
    if (!context || !contextName.safeParse(context).success) throw new Error('Kubernetes discovery is not enabled for this target');
    const transport = transportFor(targetId);
    const base = [...localKubectl, '--context', context, '--request-timeout=8s', '--chunk-size=100', 'get'];
    let observations: Observation[] = [];
    const diagnostics: DiscoveryDiagnosticCode[] = [];
    try {
      const output = await collectDiscoveryOutput(transport, [...base, 'namespaces', `-o=${namespaceTemplate}`], 128 * 1024);
      observations.push(...parseNamespaces(output, context));
    } catch {
      diagnostics.push('kubernetes_namespaces_unavailable');
    }
    try {
      const output = await collectDiscoveryOutput(transport,
        [...base, 'deployments,statefulsets,daemonsets,services,pods', '--all-namespaces', `-o=${resourcesTemplate}`], 512 * 1024);
      observations.push(...parseResources(output, context));
    } catch {
      diagnostics.push('kubernetes_resources_unavailable');
    }
    if (diagnostics.length === 2) throw new Error('Kubernetes discovery could not list any resources');
    if (observations.length > 2000) throw new Error('Kubernetes discovery exceeded its resource limit');
    return { observations, partial: diagnostics.length > 0, diagnostics };
  };
  return {
    appliesTo: targetId => Boolean(contextForAllowedTarget(targetId)),
    retryInterrupted: true,
    async run(targetId) { return (await collect(targetId)).observations; },
    runWithStatus: collect,
  };
}
