import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { backupDiscoveryDatabase, openDiscoveryDatabase, restoreDiscoveryDatabase } from './storage';

test('migration, reopen and offline backup/restore preserve jobs and stages', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const snapshot = path.join(dir, 'snapshot.sqlite');
  const db = openDiscoveryDatabase(dir);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 9);
    const historyPlan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM jobs ORDER BY created_at DESC, id DESC LIMIT 25 OFFSET 0')
      .all().map(row => String(row.detail)).join(' ');
    assert.match(historyPlan, /jobs_history/);
    assert.throws(() => db.exec("INSERT INTO stages VALUES ('missing',0,'fixture','pending',0)"), /foreign key/i);
    db.exec(`INSERT INTO jobs VALUES ('job','target','queued',NULL,1,1); INSERT INTO stages VALUES ('job',0,'fixture','pending',0);
      INSERT INTO resources VALUES (1,'target','systemd','systemd-service','example.service',1,1);
      INSERT INTO resource_review_state VALUES (1,1)`);
    await backupDiscoveryDatabase(db, snapshot);
    await assert.rejects(backupDiscoveryDatabase(db, snapshot), { code: 'EEXIST' });
  } finally {
    db.close();
  }
  if (process.platform !== 'win32') {
    assert.equal(statSync(snapshot).mode & 0o777, 0o600);
    assert.equal(statSync(path.join(dir, 'discovery', 'discovery.sqlite')).mode & 0o777, 0o600);
  }
  const restoredDir = path.join(dir, 'restore');
  await restoreDiscoveryDatabase(snapshot, restoredDir);
  await assert.rejects(restoreDiscoveryDatabase(snapshot, restoredDir), { code: 'EEXIST' });
  for (const dataDir of [dir, restoredDir]) {
    const reopened = openDiscoveryDatabase(dataDir);
    try {
      assert.equal(reopened.prepare('SELECT state FROM jobs').get()?.state, 'queued');
      assert.equal(reopened.prepare('SELECT provider_id FROM stages').get()?.provider_id, 'fixture');
      assert.equal(reopened.prepare('SELECT ignored_at FROM resource_review_state WHERE resource_id = 1').get()?.ignored_at, 1);
    } finally {
      reopened.close();
    }
  }
});

test('schema v6 upgrades relationship constraints without losing saved host links', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-v6-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDiscoveryDatabase(dir);
  db.exec(`DROP INDEX jobs_history; DROP TABLE resource_review_state;
    INSERT INTO jobs VALUES ('job-v6','target','succeeded',NULL,1,2);
    INSERT INTO resources VALUES (1,'target','platform','platform','host',1,2);
    INSERT INTO resources VALUES (2,'target','systemd','systemd-service','example.service',1,2);
    INSERT INTO resource_relationships VALUES ('job-v6',1,'hosts',2,'same-registered-target');
    DROP TABLE guest_target_mappings;
    DROP INDEX relationships_by_job;
    ALTER TABLE resource_relationships RENAME TO resource_relationships_v7;
    CREATE TABLE resource_relationships (
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      source_resource_id INTEGER NOT NULL REFERENCES resources(id),
      relationship TEXT NOT NULL CHECK (relationship IN ('hosts')),
      target_resource_id INTEGER NOT NULL REFERENCES resources(id),
      evidence TEXT NOT NULL CHECK (evidence IN ('same-registered-target')),
      CHECK (source_resource_id <> target_resource_id),
      PRIMARY KEY (job_id, source_resource_id, relationship, target_resource_id)
    ) STRICT;
    INSERT INTO resource_relationships SELECT * FROM resource_relationships_v7;
    DROP TABLE resource_relationships_v7;
    CREATE INDEX relationships_by_job ON resource_relationships(job_id, source_resource_id, relationship);
    PRAGMA user_version = 6;`);
  db.close();
  const upgraded = openDiscoveryDatabase(dir);
  try {
    assert.equal(upgraded.prepare('SELECT count(*) AS total FROM resource_relationships').get()?.total, 1);
    upgraded.prepare(`INSERT INTO resource_relationships VALUES ('job-v6',2,'contains',1,'proxmox-parent-key')`).run();
  } finally {
    upgraded.close();
  }
});

test('opening a newer schema fails without attempting a downgrade', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDiscoveryDatabase(dir);
  db.exec('PRAGMA user_version = 999');
  db.close();
  assert.throws(() => openDiscoveryDatabase(dir), /unsupported schema version/);
});

test('schema v1 upgrades without losing existing job history', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vmcc-discovery-v1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDiscoveryDatabase(dir);
  db.exec(`DROP INDEX jobs_history; DROP TABLE resource_review_state; DROP TABLE guest_target_mappings; DROP TABLE resource_relationships; DROP TABLE observation_endpoint_sources; DROP TABLE resource_endpoints; DROP TABLE resource_overrides; DROP TABLE observations; DROP TABLE resources; PRAGMA user_version = 1;
    INSERT INTO jobs VALUES ('existing','target','succeeded',NULL,1,2);
    INSERT INTO stages VALUES ('existing',0,'fixture','succeeded',1);
    INSERT INTO job_events (job_id,position,code,created_at) VALUES ('existing',0,'stage_succeeded',2);`);
  db.close();
  const upgraded = openDiscoveryDatabase(dir);
  try {
    assert.equal(upgraded.prepare('PRAGMA user_version').get()?.user_version, 9);
    assert.equal(upgraded.prepare('SELECT code FROM job_events').get()?.code, 'stage_succeeded');
    assert.equal(upgraded.prepare('SELECT count(*) AS total FROM observations').get()?.total, 0);
  } finally {
    upgraded.close();
  }
});
