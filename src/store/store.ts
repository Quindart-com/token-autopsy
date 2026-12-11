import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ParseResult } from '../adapters/harness/result.ts';
import type { HarnessId, ModelCall } from '../core/types.ts';
import { applySchema, inTransaction } from './schema.ts';

export interface SourceFile {
  file: string;
  harness: HarnessId;
  size: number;
  mtimeMs: number;
}

export interface StoredSource extends SourceFile {
  parsedAt: string;
}

export interface StoredSession {
  harness: HarnessId;
  sessionId: string;
  parentSessionId: string | null;
  isSubagent: boolean;
}

export interface StoredCalibration {
  harness: HarnessId;
  harnessVersion: string;
  model: string;
  projectPath: string;
  prefixTokens: number;
  measuredAt: string;
  source: string;
  sessionId: string;
}

interface CallFilter {
  harness?: HarnessId;
  sessionId?: string;
}

interface CallRow {
  harness: HarnessId;
  call_key: string;
  source_file: string;
  source_line: number;
  session_id: string;
  parent_session_id: string | null;
  is_subagent: number;
  model: string | null;
  service_tier: string | null;
  speed: string | null;
  timestamp: string;
  input_uncached: number | null;
  cache_read: number | null;
  cache_write: number | null;
  cache_write_5m: number | null;
  cache_write_1h: number | null;
  output: number | null;
  reasoning: number | null;
  compacted_before: number;
}

interface CallWithToolRow extends CallRow {
  tool_id: string | null;
  name: string | null;
  failed: number | null;
  spawn_prompt_hash: string | null;
  spawned_session_id: string | null;
}

const sourceColumns = 'file, harness, size, mtime_ms AS mtimeMs, parsed_at AS parsedAt';

function defaultStorePath(): string {
  return join(process.env.TOKEN_AUTOPSY_HOME || join(homedir(), '.token-autopsy'), 'store.sqlite');
}

function timestampInUtc(timestamp: string): string | null {
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) return null;
  const seconds = new Date(milliseconds).toISOString().slice(0, -5);
  const fraction = /:\d{2}\.(\d+)/.exec(timestamp)?.[1] ?? '';
  // Keep sub-millisecond digits so the source order reflects the logged times.
  return `${seconds}.${fraction.replace(/0+$/, '').padEnd(3, '0')}`;
}

export class Store {
  readonly #db: DatabaseSync;

  constructor(path = defaultStorePath()) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    try {
      applySchema(this.#db);
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }

  getSource(file: string): StoredSource | null {
    const row = this.#db.prepare(`SELECT ${sourceColumns} FROM sources WHERE file = ?`).get(file);
    return row ? row as unknown as StoredSource : null;
  }

  listSources(): StoredSource[] {
    return this.#db.prepare(`SELECT ${sourceColumns} FROM sources ORDER BY file`).all() as unknown as StoredSource[];
  }

  listSessions(): StoredSession[] {
    const rows = this.#db.prepare(`SELECT harness, session_id AS sessionId, parent_session_id AS parentSessionId,
      is_subagent AS isSubagent FROM sessions ORDER BY harness, session_id`).all() as unknown as
      (Omit<StoredSession, 'isSubagent'> & { isSubagent: number })[];
    return rows.map(row => ({ ...row, isSubagent: row.isSubagent === 1 }));
  }

  insertCalibration(calibration: StoredCalibration): void {
    const { harness, harnessVersion, model, projectPath, prefixTokens, measuredAt, source, sessionId } = calibration;
    this.#db.prepare(`INSERT INTO calibrations
      (harness, harness_version, model, project_path, prefix_tokens, measured_at, source, session_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(harness, harnessVersion, model, projectPath, prefixTokens, measuredAt, source, sessionId);
  }

  listCalibrations(): StoredCalibration[] {
    return this.#db.prepare(`SELECT harness, harness_version AS harnessVersion, model, project_path AS projectPath,
      prefix_tokens AS prefixTokens, measured_at AS measuredAt, source, session_id AS sessionId
      FROM calibrations ORDER BY measured_at, harness, session_id`).all() as unknown as StoredCalibration[];
  }

  /** Returns the number of new canonical call keys, or null if the expected source changed. */
  replaceSource(source: SourceFile, parsed: ParseResult, expected?: StoredSource | null): number | null {
    const calls = new Map<string, ModelCall>();
    let firstTimestamp: string | null = null;
    for (const call of parsed.calls) {
      if (call.harness !== source.harness || call.source.file !== source.file) {
        throw new Error(`Call ${call.callKey} does not belong to source ${source.file}.`);
      }
      const previous = calls.get(call.callKey);
      if (!previous || call.source.line < previous.source.line) calls.set(call.callKey, call);
      const timestamp = timestampInUtc(call.timestamp);
      if (timestamp !== null && (firstTimestamp === null || timestamp < firstTimestamp)) firstTimestamp = timestamp;
    }

    const db = this.#db;
    return inTransaction(db, () => {
      const current = this.getSource(source.file);
      if (current && current.harness !== source.harness) {
        throw new Error(`Source ${source.file} is already registered to ${current.harness}.`);
      }
      if (expected !== undefined && (current?.parsedAt !== expected?.parsedAt ||
        current?.size !== expected?.size || current?.mtimeMs !== expected?.mtimeMs)) return null;

      const oldSessions = db.prepare('SELECT DISTINCT session_id FROM call_occurrences WHERE source_file = ?');
      const affectedSessions = new Set(oldSessions.all(source.file).map((row) => row.session_id as string));
      const findCall = db.prepare('SELECT 1 FROM call_occurrences WHERE harness = ? AND call_key = ? LIMIT 1');
      let callsAdded = 0;
      for (const call of calls.values()) {
        affectedSessions.add(call.sessionId);
        if (!findCall.get(call.harness, call.callKey)) callsAdded++;
      }

      db.prepare(`
        INSERT INTO sources (file, harness, size, mtime_ms, parsed_at, skipped_lines, warnings_json, totals_json, first_timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (file) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms,
          parsed_at = excluded.parsed_at, skipped_lines = excluded.skipped_lines,
          warnings_json = excluded.warnings_json, totals_json = excluded.totals_json,
          first_timestamp = excluded.first_timestamp
      `).run(source.file, source.harness, source.size, source.mtimeMs, new Date().toISOString(), parsed.skippedLines,
        JSON.stringify(parsed.warnings), parsed.totals === undefined ? null : JSON.stringify(parsed.totals),
        firstTimestamp === null ? null : `${firstTimestamp}Z`);
      db.prepare('DELETE FROM call_occurrences WHERE source_file = ?').run(source.file);

      const insertCall = db.prepare(`
        INSERT INTO call_occurrences (harness, call_key, source_file, source_line, session_id,
          parent_session_id, is_subagent, model, service_tier, speed, timestamp, input_uncached, cache_read, cache_write,
          cache_write_5m, cache_write_1h, output, reasoning, compacted_before)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertTool = db.prepare(`
        INSERT INTO tool_calls (harness, call_key, source_file, idx, tool_id, name, failed,
          spawn_prompt_hash, spawned_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const call of calls.values()) {
        const usage = call.usage;
        insertCall.run(call.harness, call.callKey, source.file, call.source.line, call.sessionId,
          call.parentSessionId, Number(call.isSubagent), call.model, call.serviceTier, call.speed, call.timestamp, usage.inputUncached,
          usage.cacheRead, usage.cacheWrite, usage.cacheWrite5m, usage.cacheWrite1h, usage.output,
          usage.reasoning, Number(call.compactedBefore));
        for (const [index, tool] of call.toolCalls.entries()) {
          insertTool.run(call.harness, call.callKey, source.file, index, tool.id, tool.name,
            tool.failed === null ? null : Number(tool.failed), tool.spawnPromptHash, tool.spawnedSessionId);
        }
      }

      this.#refreshSessions(source.harness, affectedSessions);
      return callsAdded;
    });
  }

  #refreshSessions(harness: HarnessId, sessionIds: Set<string>): void {
    const select = this.#db.prepare(`
      SELECT occurrence.parent_session_id, MAX(occurrence.is_subagent) OVER () AS is_subagent
      FROM call_occurrences AS occurrence JOIN sources ON sources.file = occurrence.source_file
      WHERE occurrence.harness = ? AND occurrence.session_id = ?
      ORDER BY occurrence.parent_session_id IS NULL, sources.first_timestamp IS NULL,
        rtrim(sources.first_timestamp, 'Z'), occurrence.source_file, occurrence.source_line
      LIMIT 1
    `);
    const upsert = this.#db.prepare(`
      INSERT INTO sessions (harness, session_id, parent_session_id, is_subagent) VALUES (?, ?, ?, ?)
      ON CONFLICT (harness, session_id) DO UPDATE SET parent_session_id = excluded.parent_session_id,
        is_subagent = excluded.is_subagent
    `);
    const remove = this.#db.prepare('DELETE FROM sessions WHERE harness = ? AND session_id = ?');
    for (const sessionId of sessionIds) {
      const session = select.get(harness, sessionId);
      if (session) upsert.run(harness, sessionId, session.parent_session_id as string | null, session.is_subagent as number);
      else remove.run(harness, sessionId);
    }
  }

  /** Reads canonical calls with tools from the same occurrence, in original tool order. */
  readCalls({ harness, sessionId }: CallFilter = {}): ModelCall[] {
    const filters: string[] = [];
    const params: string[] = [];
    if (harness !== undefined) {
      filters.push('calls.harness = ?');
      params.push(harness);
    }
    if (sessionId !== undefined) {
      filters.push('calls.session_id = ?');
      params.push(sessionId);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const rows = this.#db.prepare(`
      SELECT calls.harness, calls.call_key, calls.source_file, calls.source_line, calls.session_id,
        sessions.parent_session_id, sessions.is_subagent, calls.model, calls.service_tier, calls.speed, calls.timestamp,
        calls.input_uncached, calls.cache_read, calls.cache_write, calls.cache_write_5m,
        calls.cache_write_1h, calls.output, calls.reasoning, calls.compacted_before,
        tool_id, name, failed, spawn_prompt_hash, spawned_session_id
      FROM calls JOIN sessions USING (harness, session_id)
      LEFT JOIN tool_calls USING (harness, call_key, source_file)
      ${where}
      ORDER BY calls.timestamp, calls.harness, calls.call_key, tool_calls.idx
    `).iterate(...params) as unknown as Iterable<CallWithToolRow>;
    const calls: ModelCall[] = [];
    let call: ModelCall | undefined;
    for (const row of rows) {
      if (!call || call.harness !== row.harness || call.callKey !== row.call_key) {
        call = modelCall(row);
        calls.push(call);
      }
      if (row.tool_id !== null && row.name !== null) {
        call.toolCalls.push({ id: row.tool_id, name: row.name, failed: row.failed === null ? null : row.failed === 1,
          spawnPromptHash: row.spawn_prompt_hash, spawnedSessionId: row.spawned_session_id });
      }
    }
    return calls;
  }
}

function modelCall(row: CallRow): ModelCall {
  return {
    harness: row.harness,
    sessionId: row.session_id,
    callKey: row.call_key,
    parentSessionId: row.parent_session_id,
    isSubagent: row.is_subagent === 1,
    model: row.model,
    serviceTier: row.service_tier,
    speed: row.speed,
    timestamp: row.timestamp,
    usage: {
      inputUncached: row.input_uncached,
      cacheRead: row.cache_read,
      cacheWrite: row.cache_write,
      cacheWrite5m: row.cache_write_5m,
      cacheWrite1h: row.cache_write_1h,
      output: row.output,
      reasoning: row.reasoning,
    },
    toolCalls: [],
    compactedBefore: row.compacted_before === 1,
    source: { file: row.source_file, line: row.source_line },
  };
}

export function openStore(path?: string): Store {
  return new Store(path);
}
