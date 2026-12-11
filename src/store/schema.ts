import type { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 2;

const schema = `
  CREATE TABLE IF NOT EXISTS sources (
    file TEXT PRIMARY KEY,
    harness TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms REAL NOT NULL,
    parsed_at TEXT NOT NULL,
    skipped_lines INTEGER NOT NULL,
    warnings_json TEXT NOT NULL,
    totals_json TEXT,
    first_timestamp TEXT
  ) STRICT;

  CREATE TABLE IF NOT EXISTS sessions (
    harness TEXT NOT NULL,
    session_id TEXT NOT NULL,
    parent_session_id TEXT,
    is_subagent INTEGER NOT NULL CHECK (is_subagent IN (0, 1)),
    PRIMARY KEY (harness, session_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS call_occurrences (
    harness TEXT NOT NULL,
    call_key TEXT NOT NULL,
    source_file TEXT NOT NULL REFERENCES sources(file),
    source_line INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    parent_session_id TEXT,
    is_subagent INTEGER NOT NULL CHECK (is_subagent IN (0, 1)),
    model TEXT,
    service_tier TEXT,
    speed TEXT,
    timestamp TEXT NOT NULL,
    input_uncached INTEGER,
    cache_read INTEGER,
    cache_write INTEGER,
    cache_write_5m INTEGER,
    cache_write_1h INTEGER,
    output INTEGER,
    reasoning INTEGER,
    compacted_before INTEGER NOT NULL CHECK (compacted_before IN (0, 1)),
    PRIMARY KEY (harness, call_key, source_file),
    FOREIGN KEY (harness, session_id) REFERENCES sessions(harness, session_id)
      DEFERRABLE INITIALLY DEFERRED
  ) STRICT;

  CREATE INDEX IF NOT EXISTS occurrences_by_source ON call_occurrences(source_file);
  CREATE INDEX IF NOT EXISTS occurrences_by_session ON call_occurrences(harness, session_id);

  CREATE TABLE IF NOT EXISTS tool_calls (
    harness TEXT NOT NULL,
    call_key TEXT NOT NULL,
    source_file TEXT NOT NULL,
    idx INTEGER NOT NULL,
    tool_id TEXT NOT NULL,
    name TEXT NOT NULL,
    failed INTEGER CHECK (failed IN (0, 1)),
    spawn_prompt_hash TEXT,
    spawned_session_id TEXT,
    PRIMARY KEY (harness, call_key, source_file, idx),
    FOREIGN KEY (harness, call_key, source_file)
      REFERENCES call_occurrences(harness, call_key, source_file) ON DELETE CASCADE
  ) STRICT;

  CREATE VIEW IF NOT EXISTS calls AS
    SELECT occurrence.*
    FROM call_occurrences AS occurrence
    WHERE occurrence.source_file = (
      SELECT candidate.source_file
      FROM call_occurrences AS candidate JOIN sources ON sources.file = candidate.source_file
      WHERE candidate.harness = occurrence.harness AND candidate.call_key = occurrence.call_key
      ORDER BY sources.first_timestamp IS NULL, rtrim(sources.first_timestamp, 'Z'), candidate.source_file
      LIMIT 1
    );
`;

const calibrationsSchema = `
  CREATE TABLE IF NOT EXISTS calibrations (
    harness TEXT NOT NULL,
    harness_version TEXT NOT NULL,
    model TEXT NOT NULL,
    project_path TEXT NOT NULL,
    prefix_tokens INTEGER NOT NULL CHECK (prefix_tokens BETWEEN 0 AND 9007199254740991),
    measured_at TEXT NOT NULL,
    source TEXT NOT NULL,
    session_id TEXT NOT NULL,
    PRIMARY KEY (harness, session_id)
  ) STRICT;
`;

export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function applySchema(db: DatabaseSync): void {
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
  inTransaction(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT');
    const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value;
    if (version !== undefined && version !== '1' && version !== String(SCHEMA_VERSION)) {
      throw new Error(`Unsupported store schema version ${String(version)}. Supported versions are 1 and ${SCHEMA_VERSION}.`);
    }
    db.exec(schema);
    db.exec(calibrationsSchema);
    db.prepare(`INSERT INTO meta (key, value) VALUES ('schema_version', ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value <> excluded.value`).run(String(SCHEMA_VERSION));
  });
}
