import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DiscoveryInventory } from './inventory.js';
import { DiscoveryJobs } from './jobs.js';
import { openDiscoveryDatabase } from './storage.js';

const jobCount = 5000;
const inventoryCount = 2000;
const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-bench-'));
const db = openDiscoveryDatabase(dir);

function measure(label: string, operation: () => unknown) {
  for (let i = 0; i < 5; i++) operation();
  const samples: number[] = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    operation();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return {
    label,
    medianMs: Number(samples[Math.floor(samples.length / 2)].toFixed(2)),
    p95Ms: Number(samples[Math.ceil(samples.length * 0.95) - 1].toFixed(2)),
  };
}

try {
  db.exec('BEGIN');
  const insertJob = db.prepare('INSERT INTO jobs VALUES (?, ?, \'succeeded\', NULL, ?, ?)');
  const insertStage = db.prepare("INSERT INTO stages (job_id, position, provider_id, state, attempts) VALUES (?, 0, 'fixture', 'succeeded', 1)");
  const insertEvent = db.prepare("INSERT INTO job_events (job_id, position, code, created_at) VALUES (?, 0, 'stage_succeeded', ?)");
  for (let i = 0; i < jobCount; i++) {
    const id = `history-${String(i).padStart(5, '0')}`;
    const created = i + 1;
    insertJob.run(id, 'history-target', created, created);
    insertStage.run(id);
    insertEvent.run(id, created);
  }

  const insertInventoryJob = db.prepare("INSERT INTO jobs VALUES (?, 'inventory-target', 'succeeded', NULL, ?, ?)");
  const insertInventoryStage = db.prepare("INSERT INTO stages (job_id, position, provider_id, state, attempts) VALUES (?, 0, 'systemd', 'succeeded', 1)");
  const insertInventoryEvent = db.prepare("INSERT INTO job_events (job_id, position, code, created_at) VALUES (?, 0, 'stage_succeeded', ?)");
  for (const [id, created] of [['inventory-before', jobCount + 1], ['inventory-current', jobCount + 2]] as const) {
    insertInventoryJob.run(id, created, created);
    insertInventoryStage.run(id);
    insertInventoryEvent.run(id, created);
  }
  const insertResource = db.prepare(`INSERT INTO resources (target_id, provider_id, kind, native_key, first_seen_at, last_seen_at)
    VALUES ('inventory-target', 'systemd', 'systemd-service', ?, ?, ?) RETURNING id`);
  const insertObservation = db.prepare(`INSERT INTO observations (resource_id, job_id, position, name, detected_json, observed_at)
    VALUES (?, ?, 0, ?, ?, ?)`);
  const detected = JSON.stringify({ loadState: 'loaded', activeState: 'active', subState: 'running', enabledState: 'enabled' });
  for (let i = 0; i < inventoryCount; i++) {
    const unit = `benchmark-${String(i).padStart(4, '0')}.service`;
    const resourceId = Number(insertResource.get(unit, jobCount + 1, jobCount + 2)?.id);
    insertObservation.run(resourceId, 'inventory-before', unit, detected, jobCount + 1);
    insertObservation.run(resourceId, 'inventory-current', unit, detected, jobCount + 2);
  }
  db.exec('COMMIT');

  const inventory = new DiscoveryInventory(db);
  const jobs = new DiscoveryJobs(db, new Map());
  const results = [
    measure('job-list page (25 rows, offset 4000 in 5002-job database)', () => jobs.list(25, 4000)),
    measure('inventory row load (2000 observations)', () => inventory.forJob('inventory-current')),
    measure('provider history comparison (2000 observations)', () => inventory.compareJob('inventory-current')),
  ];
  console.log(JSON.stringify({ node: process.version, fixtures: { jobs: jobCount + 2, inventoryRows: inventoryCount }, results }, null, 2));
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
