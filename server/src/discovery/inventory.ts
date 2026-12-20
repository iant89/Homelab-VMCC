import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { discoveryBrowserUrl } from '../../../shared/discovery-url.js';

// Keep the first provider contract narrow: no arbitrary command output, URLs,
// or credentials. Each resource kind explicitly defines its detected fields.
const atom = z.string().regex(/^[A-Za-z0-9_.@:-]{1,64}$/);
const maxEndpointSources = 50;
export type ApprovedEndpoint = { url: string; resourceIds: number[] };
export type ResourceRelationship = {
  relatedResourceId: number;
  relationship: 'hosts' | 'contains' | 'guest-ssh-target';
  direction: 'outgoing' | 'incoming';
  evidence: 'same-registered-target' | 'proxmox-parent-key' | 'explicit-operator-target';
};
export type GuestDiscoveryJob = { jobId: string; targetId: string; state: string; createdAt: number };
export type ProviderComparison = {
  providerId: string;
  comparable: boolean;
  reason?: 'stage-incomplete' | 'partial-results';
  previousJobId: string | null;
  changes: { resourceId: number; status: 'first-seen' | 'added' | 'changed' | 'unchanged'; changedFields: string[] }[];
  notSeen: { resourceId: number; kind: string; nativeKey: string; name: string }[];
};
export const processName = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.:@+\/-]{0,63}$/);
const observation = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('platform'),
    nativeKey: z.literal('host'),
    detected: z.object({ os: z.literal('linux'), architecture: atom }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('systemd-service'),
    nativeKey: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9:_.@-]{0,200}\.service$/),
    detected: z.object({ loadState: atom, activeState: atom, subState: atom, enabledState: atom }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('docker-container'),
    nativeKey: z.string().regex(/^[a-f0-9]{64}$/),
    detected: z.object({
      containerName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/),
      image: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@/\[\]-]{0,511}$/),
      state: atom,
      ports: z.string().max(4096).regex(/^[A-Za-z0-9 .,:/\[\]>-]*$/),
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('podman-container'),
    nativeKey: z.string().regex(/^[a-f0-9]{64}$/),
    detected: z.object({
      containerName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/),
      image: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@/\[\]-]{0,511}$/),
      state: atom,
      ports: z.string().max(4096).regex(/^[A-Za-z0-9 .,:/\[\]>-]*$/),
      scope: z.enum(['rootless', 'rootful']),
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('kubernetes-namespace'),
    nativeKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,127}:[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/),
    detected: z.object({
      context: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,127}$/),
      name: z.string().regex(/^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/),
      status: z.enum(['active', 'terminating', 'unknown']),
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('kubernetes-resource'),
    nativeKey: z.string().max(512).regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,127}:(deployment|statefulset|daemonset|service|pod):[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?:[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?$/),
    detected: z.object({
      context: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,127}$/),
      resourceType: z.enum(['deployment', 'statefulset', 'daemonset', 'service', 'pod']),
      namespace: z.string().regex(/^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/),
      name: z.string().regex(/^[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?$/),
      phase: z.enum(['pending', 'running', 'succeeded', 'failed', 'unknown']).optional(),
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('network-interface'),
    nativeKey: z.string().regex(/^[A-Za-z0-9_.@:-]{1,64}$/),
    detected: z.object({ operState: atom, addresses: z.string().max(8192).regex(/^[0-9a-f.:/, ]*$/) }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('network-listener'),
    nativeKey: z.string().regex(/^[A-Za-z0-9_.*%:-]{1,128}$/),
    detected: z.object({
      protocol: z.enum(['tcp', 'udp']), state: atom,
      address: z.string().regex(/^[A-Za-z0-9_.*%:-]{1,112}$/),
      port: z.string().regex(/^[1-9][0-9]{0,4}$/).refine(port => Number(port) <= 65535),
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('process-group'),
    nativeKey: processName,
    detected: z.object({ taskName: processName, instances: z.string().regex(/^[1-9][0-9]{0,4}$/) }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('proxmox-cluster'),
    nativeKey: z.literal('cluster'),
    detected: z.object({ connectionName: z.string().trim().min(1).max(80) }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('proxmox-node'),
    nativeKey: z.string().regex(/^node:[A-Za-z0-9_.-]{1,64}$/),
    parentNativeKey: z.literal('cluster'),
    detected: z.object({ nodeName: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/), status: z.enum(['online', 'offline', 'unknown']) }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('proxmox-guest'),
    nativeKey: z.string().regex(/^(qemu|lxc):[1-9][0-9]{0,9}$/),
    parentNativeKey: z.string().regex(/^node:[A-Za-z0-9_.-]{1,64}$/),
    detected: z.object({
      guestType: z.enum(['qemu', 'lxc']), vmid: z.string().regex(/^[1-9][0-9]{0,9}$/),
      nodeName: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/), name: z.string().trim().min(1).max(128),
      status: z.enum(['running', 'stopped', 'unknown']),
      cpus: z.string().regex(/^[1-9][0-9]{0,2}$/).optional(),
      maxMemoryBytes: z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),
      maxDiskBytes: z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('http-endpoint'),
    sourceResourceIds: z.array(z.number().int().safe().positive()).max(maxEndpointSources).optional(),
    nativeKey: z.string().max(2048).refine(value => discoveryBrowserUrl(value) === value),
    detected: z.object({
      outcome: z.enum(['responded', 'redirect', 'timeout', 'unreachable', 'busy']),
      status: z.string().regex(/^(?:[1-9][0-9]{2}|unknown)$/),
      serverHint: z.enum(['nginx', 'apache', 'caddy', 'lighttpd', 'microsoft-iis', 'envoy', 'unknown']),
      confidence: z.enum(['low', 'none']),
    }).strict(),
  }).strict(),
]);
export type Observation = z.infer<typeof observation>;

export function validateObservations(input: unknown): Observation[] {
  const rows = z.array(observation).max(2000).parse(input);
  const keys = new Set(rows.map(row => JSON.stringify([row.kind, row.nativeKey])));
  if (keys.size !== rows.length) throw new Error('Duplicate resource identity in provider output');
  const rowKeys = new Set(rows.map(row => `${row.kind}:${row.nativeKey}`));
  for (const row of rows) {
    if (row.kind === 'proxmox-node' && !rowKeys.has(`proxmox-cluster:${row.parentNativeKey}`)) {
      throw new Error('Proxmox node has no cluster parent in provider output');
    }
    if (row.kind === 'proxmox-guest' && !rowKeys.has(`proxmox-node:${row.parentNativeKey}`)) {
      throw new Error('Proxmox guest has no node parent in provider output');
    }
  }
  return rows;
}

export const overridesSchema = z.object({
  displayName: z.string().trim().max(100).transform(value => value || null).nullable(),
  notes: z.string().trim().max(2000).transform(value => value || null).nullable(),
  endpointUrl: z.string().trim().max(2048).transform((value, ctx) => {
    if (!value) return null;
    const url = discoveryBrowserUrl(value);
    if (url === null) {
      ctx.addIssue({ code: 'custom', message: 'Enter an absolute HTTP or HTTPS URL without credentials and with a valid port' });
      return z.NEVER;
    }
    return url;
  }).nullable().optional(),
}).strict();
export type ResourceOverrides = z.output<typeof overridesSchema>;

type StageReference = { jobId: string; position: number; targetId: string; providerId: string };

export class DiscoveryInventory {
  constructor(private db: DatabaseSync) {}

  /** Called inside the runner's stage completion transaction. */
  record(stage: StageReference, rows: readonly Observation[]): void {
    const now = Date.now();
    const resource = this.db.prepare(`INSERT INTO resources
      (target_id, provider_id, kind, native_key, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (target_id, provider_id, kind, native_key)
      DO UPDATE SET last_seen_at = excluded.last_seen_at RETURNING id`);
    const insert = this.db.prepare(`INSERT INTO observations
      (resource_id, job_id, position, name, detected_json, observed_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (resource_id, job_id, position) DO NOTHING`);
    const link = this.db.prepare(`INSERT INTO observation_endpoint_sources (resource_id, job_id, position, source_resource_id)
      SELECT ?, ?, ?, id FROM resources WHERE id = ? AND target_id = ? AND kind <> 'http-endpoint'`);
    const resourceIds = new Map<string, number>();
    for (const row of rows) {
      const id = Number(resource.get(stage.targetId, stage.providerId, row.kind, row.nativeKey, now, now)?.id);
      resourceIds.set(`${row.kind}:${row.nativeKey}`, id);
      const name = row.kind === 'docker-container' || row.kind === 'podman-container' ? row.detected.containerName
        : row.kind === 'kubernetes-namespace' ? row.detected.name
          : row.kind === 'kubernetes-resource' ? `${row.detected.namespace}/${row.detected.resourceType}/${row.detected.name}`
            : row.kind === 'proxmox-cluster' ? row.detected.connectionName
          : row.kind === 'proxmox-node' ? row.detected.nodeName
            : row.kind === 'proxmox-guest' ? row.detected.name : row.nativeKey;
      const saved = insert.run(id, stage.jobId, stage.position, name, JSON.stringify(row.detected), now);
      if (saved.changes && row.kind === 'http-endpoint' && row.sourceResourceIds?.length) {
        if (stage.providerId !== 'http') throw new Error('Endpoint source links require HTTP provider provenance');
        for (const source of new Set(row.sourceResourceIds)) {
          if (!link.run(id, stage.jobId, stage.position, source, stage.targetId).changes) throw new Error('Invalid endpoint source resource');
        }
      }
    }
    const contains = this.db.prepare(`INSERT INTO resource_relationships
      (job_id, source_resource_id, relationship, target_resource_id, evidence)
      VALUES (?, ?, 'contains', ?, 'proxmox-parent-key') ON CONFLICT DO NOTHING`);
    for (const row of rows) {
      if (row.kind !== 'proxmox-node' && row.kind !== 'proxmox-guest') continue;
      const parentKind = row.kind === 'proxmox-node' ? 'proxmox-cluster' : 'proxmox-node';
      const parentId = resourceIds.get(`${parentKind}:${row.parentNativeKey}`);
      const childId = resourceIds.get(`${row.kind}:${row.nativeKey}`);
      if (!parentId || !childId) throw new Error('Invalid Proxmox resource relationship');
      contains.run(stage.jobId, parentId, childId);
    }
    const guestPlatformId = stage.providerId === 'platform' ? resourceIds.get('platform:host') : undefined;
    if (guestPlatformId) {
      const mappings = this.db.prepare(`SELECT guest_resource_id FROM guest_target_mappings
        WHERE child_job_id = ? AND ssh_target_id = ?`).all(stage.jobId, stage.targetId);
      const guestLink = this.db.prepare(`INSERT INTO resource_relationships
        (job_id, source_resource_id, relationship, target_resource_id, evidence)
        VALUES (?, ?, 'guest-ssh-target', ?, 'explicit-operator-target') ON CONFLICT DO NOTHING`);
      for (const mapping of mappings) guestLink.run(stage.jobId, Number(mapping.guest_resource_id), guestPlatformId);
    }
    this.reconcileHostRelationships(stage.jobId, stage.targetId);
  }

  /** Compare only complete successful provider snapshots; partial results never imply disappearance. */
  compareJob(jobId: string): ProviderComparison[] {
    const job = this.db.prepare('SELECT target_id FROM jobs WHERE id = ?').get(jobId);
    if (!job) return [];
    const stages = this.db.prepare(`SELECT s.position, s.provider_id, s.state,
        EXISTS (SELECT 1 FROM job_events e WHERE e.job_id = s.job_id AND e.position = s.position AND e.code = 'stage_succeeded') AS completed,
        EXISTS (SELECT 1 FROM job_events e WHERE e.job_id = s.job_id AND e.position = s.position AND e.code = 'provider_partial') AS partial
      FROM stages s WHERE s.job_id = ? ORDER BY s.position`).all(jobId);
    return stages.map(stage => {
      const providerId = String(stage.provider_id);
      const base: ProviderComparison = {
        providerId, comparable: false, previousJobId: null, changes: [], notSeen: [],
      };
      if (stage.state !== 'succeeded' || !Number(stage.completed)) return { ...base, reason: 'stage-incomplete' as const };
      if (Number(stage.partial)) return { ...base, reason: 'partial-results' as const };

      const previous = this.db.prepare(`SELECT j.id AS job_id, e.id AS event_id, s.position
        FROM job_events e JOIN stages s ON s.job_id = e.job_id AND s.position = e.position
        JOIN jobs j ON j.id = s.job_id
        WHERE j.target_id = ? AND s.provider_id = ? AND e.code = 'stage_succeeded' AND e.id < (
          SELECT MIN(current_event.id) FROM job_events current_event
          WHERE current_event.job_id = ? AND current_event.position = ? AND current_event.code = 'stage_succeeded'
        ) AND NOT EXISTS (
          SELECT 1 FROM job_events partial_event WHERE partial_event.job_id = j.id
            AND partial_event.position = s.position AND partial_event.code = 'provider_partial'
        ) ORDER BY e.id DESC LIMIT 1`).get(String(job.target_id), providerId, jobId, Number(stage.position));
      const currentRows = this.db.prepare(`SELECT r.id, r.kind, r.native_key, o.name, o.detected_json
        FROM observations o JOIN resources r ON r.id = o.resource_id
        WHERE o.job_id = ? AND o.position = ? ORDER BY r.kind, r.native_key`).all(jobId, Number(stage.position));
      const previousRows = previous ? this.db.prepare(`SELECT r.id, r.kind, r.native_key, o.name, o.detected_json
        FROM observations o JOIN resources r ON r.id = o.resource_id
        WHERE o.job_id = ? AND o.position = ? ORDER BY r.kind, r.native_key`).all(String(previous.job_id), Number(previous.position)) : [];
      const previousByKey = new Map(previousRows.map(row => [`${row.kind}:${row.native_key}`, row]));
      const currentKeys = new Set<string>();
      const changes = currentRows.map(row => {
        const key = `${row.kind}:${row.native_key}`;
        currentKeys.add(key);
        const before = previousByKey.get(key);
        if (!before) return { resourceId: Number(row.id), status: previous ? 'added' as const : 'first-seen' as const, changedFields: [] };
        const oldDetected = JSON.parse(String(before.detected_json)) as Record<string, unknown>;
        const newDetected = JSON.parse(String(row.detected_json)) as Record<string, unknown>;
        const changedFields = [...new Set([...Object.keys(oldDetected), ...Object.keys(newDetected)])]
          .filter(field => JSON.stringify(oldDetected[field]) !== JSON.stringify(newDetected[field])).sort();
        return { resourceId: Number(row.id), status: changedFields.length ? 'changed' as const : 'unchanged' as const, changedFields };
      });
      const notSeen = previousRows.filter(row => !currentKeys.has(`${row.kind}:${row.native_key}`)).map(row => ({
        resourceId: Number(row.id), kind: String(row.kind), nativeKey: String(row.native_key), name: String(row.name),
      }));
      return { providerId, comparable: true, previousJobId: previous ? String(previous.job_id) : null, changes, notSeen };
    });
  }

  /** Link target-scoped observations only when the same job contains its platform identity. */
  private reconcileHostRelationships(jobId: string, targetId: string): void {
    const platform = this.db.prepare(`SELECT r.id FROM observations o JOIN resources r ON r.id = o.resource_id
      WHERE o.job_id = ? AND r.target_id = ? AND r.provider_id = 'platform' AND r.kind = 'platform' LIMIT 1`)
      .get(jobId, targetId);
    if (!platform) return;
    const sourceId = Number(platform.id);
    this.db.prepare(`INSERT INTO resource_relationships
      (job_id, source_resource_id, relationship, target_resource_id, evidence)
      SELECT ?, ?, 'hosts', r.id, 'same-registered-target'
      FROM observations o JOIN resources r ON r.id = o.resource_id
      WHERE o.job_id = ? AND r.target_id = ? AND r.id <> ? AND r.kind <> 'http-endpoint'
      ON CONFLICT DO NOTHING`).run(jobId, sourceId, jobId, targetId, sourceId);
  }

  approvedEndpoints(targetId: string, allowed: ReadonlySet<string>): ApprovedEndpoint[] {
    const urls = [...allowed];
    if (!urls.length) return [];
    const endpoints = this.db.prepare(`SELECT DISTINCT e.url FROM resource_endpoints e
      JOIN resources r ON r.id = e.resource_id
      WHERE r.target_id = ? AND r.kind <> 'http-endpoint' AND e.url IN (${urls.map(() => '?').join(',')})
      ORDER BY e.url LIMIT 9`).all(targetId, ...urls);
    const sources = this.db.prepare(`SELECT r.id FROM resource_endpoints e JOIN resources r ON r.id = e.resource_id
      WHERE e.url = ? AND r.target_id = ? AND r.kind <> 'http-endpoint' ORDER BY r.id LIMIT ?`);
    return endpoints.map(row => {
      const url = String(row.url);
      const resourceIds = sources.all(url, targetId, maxEndpointSources + 1).map(source => Number(source.id));
      if (resourceIds.length > maxEndpointSources) throw new Error('Endpoint source limit exceeded');
      return { url, resourceIds };
    });
  }

  setIgnored(jobId: string, resourceId: number, ignored: boolean): boolean {
    if (!this.db.prepare('SELECT 1 FROM observations WHERE job_id = ? AND resource_id = ?').get(jobId, resourceId)) return false;
    if (ignored) {
      this.db.prepare(`INSERT INTO resource_review_state (resource_id, ignored_at) VALUES (?, ?)
        ON CONFLICT (resource_id) DO NOTHING`).run(resourceId, Date.now());
    } else {
      this.db.prepare('DELETE FROM resource_review_state WHERE resource_id = ?').run(resourceId);
    }
    return true;
  }

  setOverrides(jobId: string, resourceId: number, overrides: ResourceOverrides): boolean {
    if (!this.db.prepare('SELECT 1 FROM observations WHERE job_id = ? AND resource_id = ?').get(jobId, resourceId)) return false;
    if (overrides.displayName === null && overrides.notes === null) {
      this.db.prepare('DELETE FROM resource_overrides WHERE resource_id = ?').run(resourceId);
    } else {
      this.db.prepare(`INSERT INTO resource_overrides (resource_id, display_name, notes) VALUES (?, ?, ?)
        ON CONFLICT (resource_id) DO UPDATE SET display_name = excluded.display_name, notes = excluded.notes`)
        .run(resourceId, overrides.displayName, overrides.notes);
    }
    if (overrides.endpointUrl === null) {
      this.db.prepare('DELETE FROM resource_endpoints WHERE resource_id = ?').run(resourceId);
    } else if (overrides.endpointUrl !== undefined) {
      this.db.prepare(`INSERT INTO resource_endpoints (resource_id, url) VALUES (?, ?)
        ON CONFLICT (resource_id) DO UPDATE SET url = excluded.url`).run(resourceId, overrides.endpointUrl);
    }
    return true;
  }

  forJob(jobId: string) {
    const sources = new Map<string, { resourceId: number; kind: string; nativeKey: string }[]>();
    const links = this.db.prepare(`SELECT l.resource_id, l.position, r.id, r.kind, r.native_key
      FROM observation_endpoint_sources l JOIN resources r ON r.id = l.source_resource_id
      WHERE l.job_id = ? ORDER BY l.position, l.resource_id, r.id`).all(jobId);
    for (const row of links) {
      const key = `${row.position}:${row.resource_id}`;
      let items = sources.get(key);
      if (!items) { items = []; sources.set(key, items); }
      items.push({ resourceId: Number(row.id), kind: String(row.kind), nativeKey: String(row.native_key) });
    }
    const guestDiscoveryJobs = new Map<number, GuestDiscoveryJob[]>();
    const guestJobs = this.db.prepare(`SELECT m.guest_resource_id, m.ssh_target_id, m.child_job_id, j.state, j.created_at
      FROM guest_target_mappings m JOIN jobs j ON j.id = m.child_job_id WHERE m.parent_job_id = ? ORDER BY m.created_at`).all(jobId);
    for (const item of guestJobs) {
      const resourceId = Number(item.guest_resource_id);
      let items = guestDiscoveryJobs.get(resourceId);
      if (!items) { items = []; guestDiscoveryJobs.set(resourceId, items); }
      items.push({ jobId: String(item.child_job_id), targetId: String(item.ssh_target_id), state: String(item.state), createdAt: Number(item.created_at) });
    }
    const relationships = new Map<number, ResourceRelationship[]>();
    const edges = this.db.prepare(`SELECT source_resource_id, target_resource_id, relationship, evidence
      FROM resource_relationships WHERE job_id = ? ORDER BY source_resource_id, target_resource_id`).all(jobId);
    const addRelationship = (id: number, item: ResourceRelationship) => {
      let items = relationships.get(id);
      if (!items) { items = []; relationships.set(id, items); }
      items.push(item);
    };
    for (const edge of edges) {
      const source = Number(edge.source_resource_id);
      const target = Number(edge.target_resource_id);
      const relationship = String(edge.relationship) as ResourceRelationship['relationship'];
      const evidence = String(edge.evidence) as ResourceRelationship['evidence'];
      addRelationship(source, { relatedResourceId: target, relationship, direction: 'outgoing', evidence });
      addRelationship(target, { relatedResourceId: source, relationship, direction: 'incoming', evidence });
    }
    return this.db.prepare(`SELECT r.id AS resource_id, r.target_id, r.provider_id, r.kind,
        r.native_key, o.position, o.name, o.detected_json, o.observed_at, v.display_name, v.notes, e.url, review.ignored_at
      FROM observations o JOIN resources r ON r.id = o.resource_id
      LEFT JOIN resource_overrides v ON v.resource_id = r.id
      LEFT JOIN resource_endpoints e ON e.resource_id = r.id
      LEFT JOIN resource_review_state review ON review.resource_id = r.id
      WHERE o.job_id = ? ORDER BY o.position, r.kind, r.native_key`).all(jobId)
      .map(row => ({
        resource_id: Number(row.resource_id), target_id: String(row.target_id), provider_id: String(row.provider_id),
        kind: String(row.kind), native_key: String(row.native_key), position: Number(row.position),
        name: String(row.name), observed_at: Number(row.observed_at),
        ignored: typeof row.ignored_at === 'number', ignoredAt: typeof row.ignored_at === 'number' ? Number(row.ignored_at) : null,
        overrides: {
          displayName: typeof row.display_name === 'string' ? row.display_name : null,
          notes: typeof row.notes === 'string' ? row.notes : null,
          endpointUrl: typeof row.url === 'string' ? discoveryBrowserUrl(row.url) : null,
        },
        endpointSources: sources.get(`${row.position}:${row.resource_id}`) ?? [],
        relationships: relationships.get(Number(row.resource_id)) ?? [],
        guestDiscoveryJobs: guestDiscoveryJobs.get(Number(row.resource_id)) ?? [],
        detected: JSON.parse(String(row.detected_json)) as Observation['detected'],
      }));
  }
}
