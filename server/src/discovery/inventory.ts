import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { discoveryBrowserUrl } from '../../../shared/discovery-url.js';

// Keep the first provider contract narrow: no arbitrary command output, URLs,
// or credentials. Each resource kind explicitly defines its detected fields.
const atom = z.string().regex(/^[A-Za-z0-9_.@:-]{1,64}$/);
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
]);
export type Observation = z.infer<typeof observation>;

export function validateObservations(input: unknown): Observation[] {
  const rows = z.array(observation).max(2000).parse(input);
  const keys = new Set(rows.map(row => JSON.stringify([row.kind, row.nativeKey])));
  if (keys.size !== rows.length) throw new Error('Duplicate resource identity in provider output');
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
    for (const row of rows) {
      const id = Number(resource.get(stage.targetId, stage.providerId, row.kind, row.nativeKey, now, now)?.id);
      insert.run(id, stage.jobId, stage.position, row.kind === 'docker-container' ? row.detected.containerName : row.nativeKey, JSON.stringify(row.detected), now);
    }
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
    return this.db.prepare(`SELECT r.id AS resource_id, r.target_id, r.provider_id, r.kind,
        r.native_key, o.position, o.name, o.detected_json, o.observed_at, v.display_name, v.notes, e.url
      FROM observations o JOIN resources r ON r.id = o.resource_id
      LEFT JOIN resource_overrides v ON v.resource_id = r.id
      LEFT JOIN resource_endpoints e ON e.resource_id = r.id
      WHERE o.job_id = ? ORDER BY o.position, r.kind, r.native_key`).all(jobId)
      .map(row => ({
        resource_id: Number(row.resource_id), target_id: String(row.target_id), provider_id: String(row.provider_id),
        kind: String(row.kind), native_key: String(row.native_key), position: Number(row.position),
        name: String(row.name), observed_at: Number(row.observed_at),
        overrides: {
          displayName: typeof row.display_name === 'string' ? row.display_name : null,
          notes: typeof row.notes === 'string' ? row.notes : null,
          endpointUrl: typeof row.url === 'string' ? discoveryBrowserUrl(row.url) : null,
        },
        detected: JSON.parse(String(row.detected_json)) as Observation['detected'],
      }));
  }
}
