import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DiscoveryJobs } from './jobs.js';
import { kubernetesProvider } from './kubernetes.js';
import { openDiscoveryDatabase } from './storage.js';

const namespaces = 'default\tActive\nkube-system\tActive';
const resources = [
  'Deployment\tdefault\tweb\t',
  'Service\tdefault\tweb\t',
  'Pod\tdefault\tweb-0\tRunning',
].join('\n');

test('Kubernetes inventory uses a fixed explicit context and emits only selected metadata', async () => {
  const calls: { argv: string[]; opts: unknown }[] = [];
  const provider = kubernetesProvider(() => ({ async exec(argv, opts) {
    calls.push({ argv, opts });
    return { stdout: argv.includes('namespaces') ? namespaces : resources, stderr: '', code: 0 };
  } }), id => id === 'linux' ? 'k3s-prod' : undefined, id => id === 'linux');
  await assert.rejects(provider.runWithStatus!('unapproved'), /not enabled/);
  assert.equal(provider.appliesTo?.('linux'), true);
  assert.equal(provider.appliesTo?.('unapproved'), false);
  const result = await provider.runWithStatus!('linux');
  assert.equal(result.partial, false);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.observations, [
    { kind: 'kubernetes-namespace', nativeKey: 'k3s-prod:default', detected: { context: 'k3s-prod', name: 'default', status: 'active' } },
    { kind: 'kubernetes-namespace', nativeKey: 'k3s-prod:kube-system', detected: { context: 'k3s-prod', name: 'kube-system', status: 'active' } },
    { kind: 'kubernetes-resource', nativeKey: 'k3s-prod:deployment:default:web', detected: { context: 'k3s-prod', resourceType: 'deployment', namespace: 'default', name: 'web' } },
    { kind: 'kubernetes-resource', nativeKey: 'k3s-prod:service:default:web', detected: { context: 'k3s-prod', resourceType: 'service', namespace: 'default', name: 'web' } },
    { kind: 'kubernetes-resource', nativeKey: 'k3s-prod:pod:default:web-0', detected: { context: 'k3s-prod', resourceType: 'pod', namespace: 'default', name: 'web-0', phase: 'running' } },
  ]);
  assert.deepEqual(calls[0].argv.slice(0, 10), ['env', '-u', 'KUBECONFIG', '-u', 'KUBERNETES_MASTER', 'LC_ALL=C', 'kubectl', '--context', 'k3s-prod', '--request-timeout=8s']);
  assert.ok(calls[0].argv.includes('namespaces'));
  assert.ok(calls[1].argv.includes('--all-namespaces'));
  assert.ok(calls.every(call => JSON.stringify(call.argv).includes('jsonpath=')));
  assert.ok(calls.every(call => !JSON.stringify(call.argv).match(/secret|token|password|environment|mount/i)));
  assert.deepEqual(calls.map(call => call.opts), [
    { timeoutMs: 10_000, maxOutputBytes: 128 * 1024, sudo: false },
    { timeoutMs: 10_000, maxOutputBytes: 512 * 1024, sudo: false },
  ]);
});

test('Kubernetes partial API failures keep available rows and return bounded generic diagnostics', async () => {
  let failNamespaces = false;
  const provider = kubernetesProvider(() => ({ async exec(argv) {
    if (argv.includes('namespaces')) {
      if (failNamespaces) return { stdout: '', stderr: 'sensitive server detail', code: 1 };
      return { stdout: namespaces, stderr: '', code: 0 };
    }
    return { stdout: resources, stderr: '', code: 0 };
  } }), () => 'cluster-a', () => true);
  failNamespaces = true;
  const result = await provider.runWithStatus!('target');
  assert.equal(result.partial, true);
  assert.deepEqual(result.diagnostics, ['kubernetes_namespaces_unavailable']);
  assert.equal(result.observations.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /sensitive server detail/);

  const unavailable = kubernetesProvider(() => ({ async exec() {
    return { stdout: '', stderr: 'credential detail', code: 1 };
  } }), () => 'cluster-a', () => true);
  await assert.rejects(unavailable.runWithStatus!('target'), /could not list any resources/);
});

test('Kubernetes parser rejects unexpected kinds and context is never shell-interpolated', async () => {
  let output = 'default\tActive';
  const provider = kubernetesProvider(() => ({ async exec(argv) {
    if (argv.includes('namespaces')) return { stdout: output, stderr: '', code: 0 };
    return { stdout: '', stderr: '', code: 0 };
  } }), () => 'bad;context', () => true);
  await assert.rejects(provider.runWithStatus!('target'), /not enabled/);
  output = 'default\tActive';
  const safeContext = kubernetesProvider(() => ({ async exec(argv) {
    assert.ok(argv.includes('safe.context/blue'));
    return { stdout: argv.includes('namespaces') ? namespaces : '', stderr: '', code: 0 };
  } }), () => 'safe.context/blue', () => true);
  assert.equal((await safeContext.runWithStatus!('target')).observations.length, 2);

  const unexpectedKind = kubernetesProvider(() => ({ async exec(argv) {
    return { stdout: argv.includes('namespaces') ? namespaces : 'Secret\tdefault\tprivate\t', stderr: '', code: 0 };
  } }), () => 'cluster-a', () => true);
  const safePartial = await unexpectedKind.runWithStatus!('target');
  assert.equal(safePartial.partial, true);
  assert.deepEqual(safePartial.diagnostics, ['kubernetes_resources_unavailable']);
  assert.equal(safePartial.observations.length, 2);
});

test('Kubernetes diagnostics persist as generic job events and partial snapshots are not comparison baselines', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-kubernetes-'));
  const db = openDiscoveryDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const provider = kubernetesProvider(() => ({ async exec(argv) {
    if (argv.includes('namespaces')) return { stdout: '', stderr: 'token=must-not-persist', code: 1 };
    return { stdout: resources, stderr: '', code: 0 };
  } }), () => 'k3s-prod', () => true);
  const jobs = new DiscoveryJobs(db, new Map([['kubernetes', provider]]));
  const id = jobs.create('target', ['kubernetes']);
  await jobs.drain();
  assert.deepEqual(jobs.read(id)?.events.map(event => String(event.code)).filter(code => code.includes('kubernetes_')),
    ['kubernetes_namespaces_unavailable']);
  assert.ok(!JSON.stringify(jobs.read(id)).includes('token=must-not-persist'));
  assert.equal(jobs.readInventory(id)?.length, 3);
  assert.equal(jobs.readComparison(id)?.[0].reason, 'partial-results');
});
