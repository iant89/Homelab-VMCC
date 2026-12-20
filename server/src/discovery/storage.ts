import { closeSync, mkdirSync, openSync, rmSync } from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from '../store';

const applicationId = 0x564d4344; // VMCD
const migrations = [
  `CREATE TABLE jobs (
    id TEXT PRIMARY KEY NOT NULL,
    target_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','running','paused','succeeded','partial','failed','cancelled')),
    requested_action TEXT CHECK (requested_action IN ('pause','cancel')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX jobs_queue ON jobs(state, created_at, id);
  CREATE TABLE stages (
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    provider_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','running','succeeded','failed','skipped','cancelled')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    PRIMARY KEY (job_id, position),
    UNIQUE (job_id, provider_id)
  ) STRICT;
  CREATE TABLE job_events (
    id INTEGER PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER,
    code TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (job_id, position) REFERENCES stages(job_id, position) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX events_by_job ON job_events(job_id, id);`,
  `CREATE TABLE resources (
    id INTEGER PRIMARY KEY,
    target_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    native_key TEXT NOT NULL,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    UNIQUE (target_id, provider_id, kind, native_key)
  ) STRICT;
  CREATE TABLE observations (
    resource_id INTEGER NOT NULL REFERENCES resources(id),
    job_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    detected_json TEXT NOT NULL CHECK (json_valid(detected_json)),
    observed_at INTEGER NOT NULL,
    PRIMARY KEY (resource_id, job_id, position),
    FOREIGN KEY (job_id, position) REFERENCES stages(job_id, position) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX observations_by_stage ON observations(job_id, position);`,
  `CREATE TABLE resource_overrides (
    resource_id INTEGER PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,
    display_name TEXT CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 100),
    notes TEXT CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 2000),
    CHECK (display_name IS NOT NULL OR notes IS NOT NULL)
  ) STRICT;`,
  `CREATE TABLE resource_endpoints (
    resource_id INTEGER PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,
    url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 2048)
  ) STRICT;`,
  `CREATE TABLE observation_endpoint_sources (
    resource_id INTEGER NOT NULL,
    job_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    source_resource_id INTEGER NOT NULL REFERENCES resources(id),
    CHECK (resource_id <> source_resource_id),
    PRIMARY KEY (resource_id, job_id, position, source_resource_id),
    FOREIGN KEY (resource_id, job_id, position) REFERENCES observations(resource_id, job_id, position) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX endpoint_sources_by_job ON observation_endpoint_sources(job_id, position, resource_id);`,
  `CREATE TABLE resource_relationships (
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    source_resource_id INTEGER NOT NULL REFERENCES resources(id),
    relationship TEXT NOT NULL CHECK (relationship IN ('hosts')),
    target_resource_id INTEGER NOT NULL REFERENCES resources(id),
    evidence TEXT NOT NULL CHECK (evidence IN ('same-registered-target')),
    CHECK (source_resource_id <> target_resource_id),
    PRIMARY KEY (job_id, source_resource_id, relationship, target_resource_id)
  ) STRICT;
  CREATE INDEX relationships_by_job ON resource_relationships(job_id, source_resource_id, relationship);`,
  `ALTER TABLE resource_relationships RENAME TO resource_relationships_v6;
  CREATE TABLE resource_relationships (
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    source_resource_id INTEGER NOT NULL REFERENCES resources(id),
    relationship TEXT NOT NULL CHECK (relationship IN ('hosts','contains','guest-ssh-target')),
    target_resource_id INTEGER NOT NULL REFERENCES resources(id),
    evidence TEXT NOT NULL CHECK (evidence IN ('same-registered-target','proxmox-parent-key','explicit-operator-target')),
    CHECK (source_resource_id <> target_resource_id),
    PRIMARY KEY (job_id, source_resource_id, relationship, target_resource_id)
  ) STRICT;
  INSERT INTO resource_relationships SELECT * FROM resource_relationships_v6;
  DROP TABLE resource_relationships_v6;
  CREATE INDEX relationships_by_job ON resource_relationships(job_id, source_resource_id, relationship);
  CREATE TABLE guest_target_mappings (
    child_job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    parent_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    guest_resource_id INTEGER NOT NULL REFERENCES resources(id),
    ssh_target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX guest_target_mappings_by_parent ON guest_target_mappings(parent_job_id, guest_resource_id);`,
  `CREATE TABLE resource_review_state (
    resource_id INTEGER PRIMARY KEY NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    ignored_at INTEGER NOT NULL
  ) STRICT;`,
  `CREATE INDEX jobs_history ON jobs(created_at DESC, id DESC);`,
];

function pragma(db: DatabaseSync, name: 'application_id' | 'user_version'): number {
  return Number(db.prepare(`PRAGMA ${name}`).get()?.[name]);
}

function migrate(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = pragma(db, 'user_version');
    const id = pragma(db, 'application_id');
    const empty = !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get();
    if ((id !== applicationId && !(id === 0 && version === 0 && empty)) ||
        version < 0 || version > migrations.length) {
      throw new Error('Unrecognized discovery database or unsupported schema version');
    }
    for (let i = version; i < migrations.length; i++) {
      db.exec(migrations[i]);
      db.exec(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${i + 1}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDiscoveryDatabase(dataDir = DATA_DIR): DatabaseSync {
  const dir = path.join(dataDir, 'discovery');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'discovery.sqlite');
  // Restrict permissions before SQLite creates any journal alongside the file.
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** SQLite takes a consistent snapshot, including committed changes not yet checkpointed. */
export async function backupDiscoveryDatabase(db: DatabaseSync, destination: string): Promise<void> {
  closeSync(openSync(destination, 'wx', 0o600));
  try {
    await backup(db, destination);
  } catch (error) {
    rmSync(destination, { force: true });
    throw error;
  }
}

/** Offline restore into a fresh data directory; never overwrite an existing database. */
export async function restoreDiscoveryDatabase(source: string, dataDir: string): Promise<void> {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    const version = pragma(db, 'user_version');
    if (pragma(db, 'application_id') !== applicationId || version < 1 || version > migrations.length ||
        db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('Invalid or unsupported discovery backup');
    }
    const dir = path.join(dataDir, 'discovery');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await backupDiscoveryDatabase(db, path.join(dir, 'discovery.sqlite'));
  } finally {
    db.close();
  }
}
