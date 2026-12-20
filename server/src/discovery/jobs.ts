import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DiscoveryInventory, validateObservations, type Observation, type ResourceOverrides } from './inventory.js';

type State = 'queued' | 'running' | 'paused' | 'succeeded' | 'partial' | 'failed' | 'cancelled';
type Job = { id: string; target_id: string; state: State; requested_action: 'pause' | 'cancel' | null };
type Stage = { position: number; provider_id: string; attempts: number; state: string };
export type DiscoveryDiagnosticCode = 'kubernetes_namespaces_unavailable' | 'kubernetes_resources_unavailable';
export type DiscoveryProviderResult = { observations: readonly Observation[]; partial?: boolean; diagnostics?: readonly DiscoveryDiagnosticCode[] };
export type DiscoveryProvider = {
  appliesTo?(targetId: string): boolean;
  retryInterrupted?: boolean;
  run(targetId: string): Promise<void | readonly Observation[]>;
  runWithStatus?(targetId: string): Promise<DiscoveryProviderResult>;
};
const MAX_ATTEMPTS = 2;
const MAX_ACTIVE = 100;
const DEFAULT_HISTORY_JOBS = 100;
const DEFAULT_HISTORY_AGE_MS = 180 * 24 * 60 * 60 * 1000;
type DiscoveryProvenance = { jobIds: ReadonlySet<string>; resourceIds: ReadonlySet<number> };
export type DiscoveryRetentionOptions = { maxCompletedJobs?: number; maxAgeMs?: number };
const diagnosticCodes = new Set<DiscoveryDiagnosticCode>([
  'kubernetes_namespaces_unavailable', 'kubernetes_resources_unavailable',
]);

export class DiscoveryQueueFull extends Error {}

/** One runner per database in a single backend process. Handlers must settle and be read-only. */
export class DiscoveryJobs {
  private draining?: Promise<void>;
  private inventory: DiscoveryInventory;

  constructor(
    private db: DatabaseSync,
    private handlers: ReadonlyMap<string, DiscoveryProvider>,
    private retainedProvenance: () => DiscoveryProvenance = () => ({ jobIds: new Set(), resourceIds: new Set() }),
    private retention: DiscoveryRetentionOptions = {},
  ) {
    this.inventory = new DiscoveryInventory(db);
    this.tx(() => {
      const jobs = db.prepare("SELECT * FROM jobs WHERE state = 'running'").all() as Job[];
      for (const job of jobs) {
        for (const stage of this.stages(job.id).filter(stage => stage.state === 'running')) {
          const retry = this.providerApplies(stage.provider_id, job.target_id) && this.handlers.get(stage.provider_id)?.retryInterrupted && stage.attempts < MAX_ATTEMPTS;
          this.setStage(job.id, stage.position, retry ? 'pending' : 'failed', retry ? 'stage_requeued' : 'stage_interrupted');
        }
        if (!this.boundary(job)) this.setJob(job.id, 'queued');
      }
    });
    this.pruneHistory();
  }

  /** Remove only old/over-limit terminal history; active work and imported provenance are protected. */
  pruneHistory(now = Date.now()): { jobs: number; resources: number } {
    const maxJobs = this.retention.maxCompletedJobs ?? DEFAULT_HISTORY_JOBS;
    const maxAgeMs = this.retention.maxAgeMs ?? DEFAULT_HISTORY_AGE_MS;
    if (!Number.isInteger(maxJobs) || maxJobs < 0 || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
      throw new Error('Invalid discovery retention policy');
    }
    const provenance = this.retainedProvenance();
    const cutoff = now - maxAgeMs;
    return this.tx(() => {
      const completed = this.db.prepare(`SELECT id, created_at FROM jobs
        WHERE state IN ('succeeded','partial','failed','cancelled') ORDER BY created_at DESC, id DESC`).all() as { id: string; created_at: number }[];
      let retained = 0;
      let removedJobs = 0;
      const removeJob = this.db.prepare('DELETE FROM jobs WHERE id = ?');
      for (const job of completed) {
        if (provenance.jobIds.has(job.id)) continue;
        const overLimit = retained >= maxJobs;
        if (Number(job.created_at) < cutoff || overLimit) {
          removedJobs += Number(removeJob.run(job.id).changes);
        } else retained++;
      }
      const resources = this.db.prepare(`SELECT id FROM resources
        WHERE NOT EXISTS (SELECT 1 FROM observations WHERE observations.resource_id = resources.id)
          AND NOT EXISTS (SELECT 1 FROM resource_relationships WHERE source_resource_id = resources.id OR target_resource_id = resources.id)
          AND NOT EXISTS (SELECT 1 FROM observation_endpoint_sources WHERE resource_id = resources.id OR source_resource_id = resources.id)
          AND NOT EXISTS (SELECT 1 FROM guest_target_mappings WHERE guest_resource_id = resources.id)
          AND NOT EXISTS (SELECT 1 FROM resource_overrides WHERE resource_id = resources.id)
          AND NOT EXISTS (SELECT 1 FROM resource_endpoints WHERE resource_id = resources.id)
          AND NOT EXISTS (SELECT 1 FROM resource_review_state WHERE resource_id = resources.id)`).all() as { id: number }[];
      const removeResource = this.db.prepare('DELETE FROM resources WHERE id = ?');
      let removedResources = 0;
      for (const resource of resources) {
        if (!provenance.resourceIds.has(Number(resource.id))) removedResources += Number(removeResource.run(resource.id).changes);
      }
      return { jobs: removedJobs, resources: removedResources };
    });
  }

  create(targetId: string, providers: readonly string[]): string {
    if (!targetId || targetId.length > 128 || !providers.length || providers.length > 16 ||
        new Set(providers).size !== providers.length || providers.some(id => !this.providerApplies(id, targetId))) {
      throw new Error('Invalid discovery target or provider selection');
    }
    this.pruneHistory();
    return this.tx(() => this.insertJob(targetId, providers));
  }

  createGuestTargetJob(parentJobId: string, guestResourceId: number, targetId: string, providers: readonly string[]): string {
    if (!targetId || targetId.length > 128 || !providers.length || providers.length > 16 ||
        new Set(providers).size !== providers.length || providers.some(id => !this.providerApplies(id, targetId))) {
      throw new Error('Invalid discovery target or provider selection');
    }
    return this.tx(() => {
      const parent = this.job(parentJobId);
      if (!parent || !['succeeded', 'partial'].includes(parent.state)) throw new Error('Parent Proxmox job is not ready');
      const guest = this.db.prepare(`SELECT 1 FROM observations o JOIN resources r ON r.id = o.resource_id
        WHERE o.job_id = ? AND r.id = ? AND r.provider_id = 'proxmox' AND r.kind = 'proxmox-guest'`).get(parentJobId, guestResourceId);
      if (!guest) throw new Error('Proxmox guest is not part of the parent job');
      const childJobId = this.insertJob(targetId, providers);
      this.db.prepare(`INSERT INTO guest_target_mappings (child_job_id, parent_job_id, guest_resource_id, ssh_target_id, created_at)
        VALUES (?, ?, ?, ?, ?)`).run(childJobId, parentJobId, guestResourceId, targetId, Date.now());
      return childJobId;
    });
  }

  list(limit: number, offset: number) {
    return this.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(limit, offset);
  }

  providerApplies(id: string, targetId: string): boolean {
    const handler = this.handlers.get(id);
    return !!handler && (handler.appliesTo?.(targetId) ?? true);
  }

  hasProvider(id: string): boolean {
    return this.handlers.has(id);
  }

  setResourceOverrides(jobId: string, resourceId: number, overrides: ResourceOverrides) {
    return this.tx(() => this.inventory.setOverrides(jobId, resourceId, overrides));
  }

  setResourceIgnored(jobId: string, resourceId: number, ignored: boolean) {
    return this.tx(() => this.inventory.setIgnored(jobId, resourceId, ignored));
  }

  readInventory(id: string) {
    return this.job(id) ? this.inventory.forJob(id) : undefined;
  }

  readComparison(id: string) {
    return this.job(id) ? this.inventory.compareJob(id) : undefined;
  }

  read(id: string) {
    const job = this.job(id);
    if (!job) return undefined;
    return { job, stages: this.stages(id), events: this.db.prepare('SELECT * FROM job_events WHERE job_id = ? ORDER BY id').all(id) };
  }

  control(id: string, action: 'pause' | 'resume' | 'cancel'): boolean {
    return this.tx(() => {
      const job = this.job(id);
      if (!job || !['queued', 'running', 'paused'].includes(job.state)) return false;
      if (action === 'resume') {
        if (job.state !== 'paused') return false;
        this.setJob(id, 'queued');
      } else if (job.state === 'running') {
        if (job.requested_action === action || job.requested_action === 'cancel') return false;
        this.db.prepare('UPDATE jobs SET requested_action = ?, updated_at = ? WHERE id = ?').run(action, Date.now(), id);
        this.event(id, `${action}_requested`);
      } else if (action === 'cancel') {
        this.cancel(id);
      } else if (job.state === 'queued') {
        this.setJob(id, 'paused');
      } else return false;
      return true;
    });
  }

  /** Drain committed work without depending on a request or a browser connection. */
  drain(): Promise<void> {
    return this.draining ??= Promise.resolve().then(() => this.run());
  }

  private async run() {
    try {
      while (true) {
        const next = this.tx(() => {
          const job = this.db.prepare("SELECT * FROM jobs WHERE state IN ('queued','running') ORDER BY state = 'running' DESC, created_at, id LIMIT 1").get() as Job | undefined;
          if (!job) return undefined;
          if (this.boundary(job)) return {};
          if (job.state === 'queued') this.setJob(job.id, 'running');
          const stage = this.stages(job.id).find(stage => stage.state === 'pending')!;
          this.db.prepare("UPDATE stages SET state = 'running', attempts = attempts + 1 WHERE job_id = ? AND position = ?").run(job.id, stage.position);
          this.event(job.id, 'stage_started', stage.position);
          return { job, stage };
        });
        if (!next) return;
        if (!next.job || !next.stage) continue;
        const { job, stage } = next;
        const handler = this.handlers.get(stage.provider_id);
        let code = 'stage_succeeded';
        let partial = false;
        let observations: Observation[] = [];
        let diagnostics: DiscoveryDiagnosticCode[] = [];
        if (!handler || !this.providerApplies(stage.provider_id, job.target_id)) code = 'provider_unavailable';
        else {
          try {
            if (handler.runWithStatus) {
              const result = await handler.runWithStatus(job.target_id);
              observations = validateObservations(result.observations);
              partial = result.partial === true;
              diagnostics = [...new Set((result.diagnostics ?? []).filter(item => diagnosticCodes.has(item)))];
            } else {
              const result = await handler.run(job.target_id);
              if (result !== undefined) observations = validateObservations(result);
            }
          } catch { code = 'stage_failed'; }
        }
        this.tx(() => {
          if (observations.length) this.inventory.record({
            jobId: job.id, position: stage.position, targetId: job.target_id, providerId: stage.provider_id,
          }, observations);
          this.setStage(job.id, stage.position, code === 'stage_succeeded' ? 'succeeded' : 'failed', code);
          if (code === 'stage_succeeded' && partial) this.event(job.id, 'provider_partial', stage.position);
          for (const diagnostic of diagnostics) this.event(job.id, diagnostic, stage.position);
          this.boundary(this.job(job.id)!);
        });
        this.pruneHistory();
      }
    } finally {
      this.draining = undefined;
    }
  }

  private boundary(job: Job): boolean {
    if (job.requested_action === 'cancel') this.cancel(job.id);
    else {
      const stages = this.stages(job.id);
      if (!stages.some(stage => stage.state === 'pending')) {
        const failed = stages.some(stage => stage.state === 'failed');
        this.setJob(job.id, !failed ? 'succeeded' : stages.some(stage => stage.state === 'succeeded') ? 'partial' : 'failed');
      } else if (job.requested_action === 'pause') this.setJob(job.id, 'paused');
      else return false;
    }
    return true;
  }

  private cancel(id: string) {
    for (const stage of this.stages(id).filter(stage => stage.state === 'pending')) {
      this.setStage(id, stage.position, 'cancelled', 'stage_cancelled');
    }
    this.setJob(id, 'cancelled');
  }

  private insertJob(targetId: string, providers: readonly string[]): string {
    const count = this.db.prepare("SELECT count(*) AS total FROM jobs WHERE state IN ('queued','running','paused')").get()?.total;
    if (Number(count) >= MAX_ACTIVE) throw new DiscoveryQueueFull('Discovery queue is full');
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare("INSERT INTO jobs VALUES (?, ?, 'queued', NULL, ?, ?)").run(id, targetId, now, now);
    const insert = this.db.prepare("INSERT INTO stages (job_id, position, provider_id, state) VALUES (?, ?, ?, 'pending')");
    providers.forEach((provider, position) => insert.run(id, position, provider));
    this.event(id, 'queued');
    return id;
  }

  private job(id: string) {
    return this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Job | undefined;
  }

  private stages(id: string) {
    return this.db.prepare('SELECT * FROM stages WHERE job_id = ? ORDER BY position').all(id) as Stage[];
  }

  private setJob(id: string, state: State) {
    this.db.prepare('UPDATE jobs SET state = ?, requested_action = NULL, updated_at = ? WHERE id = ?').run(state, Date.now(), id);
    this.event(id, state);
  }

  private setStage(id: string, position: number, state: string, code: string) {
    this.db.prepare('UPDATE stages SET state = ? WHERE job_id = ? AND position = ?').run(state, id, position);
    this.db.prepare('UPDATE jobs SET updated_at = ? WHERE id = ?').run(Date.now(), id);
    this.event(id, code, position);
  }

  private event(id: string, code: string, position: number | null = null) {
    this.db.prepare('INSERT INTO job_events (job_id, position, code, created_at) VALUES (?, ?, ?, ?)').run(id, position, code, Date.now());
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
