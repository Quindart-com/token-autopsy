import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HarnessId, Task, TaskItem, TaskItemKind, TaskRun } from '../../core/types.ts';
import { assertSupportedT3Schema, inspectT3Schema } from './schema-guard.ts';
import type { T3SchemaStatus } from './schema-guard.ts';

export interface T3ReaderOptions {
  path?: string;
  /** Allow opening an unsupported database to inspect its schema diagnostics. */
  allowUnknownSchema?: boolean;
}

export interface TaskSummary {
  id: string;
  title: string;
  createdAt: string;
}

export interface TaskLineage {
  parentThreadId: string | null;
  children: {
    threadId: string;
    subagentId: string;
    runId: string | null;
    itemId: string | null;
  }[];
}

interface RunRow {
  id: string;
  ordinal: number;
  driver: string;
  model: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

interface ItemRow {
  id: string;
  runId: string | null;
  ordinal: number;
  rawType: string;
  status: string;
  toolName: string | null;
  exitCode: number | null;
  hasOutputError: number;
  startedAt: string | null;
  completedAt: string | null;
}

function harnessFor(driver: string): HarnessId | null {
  switch (driver) {
    case 'claudeAgent': return 'claude-code';
    case 'codex': return 'codex';
    default: return null;
  }
}

function itemKind(rawType: string): TaskItemKind {
  switch (rawType) {
    case 'command_execution':
    case 'dynamic_tool':
    case 'file_change':
    case 'web_search':
    case 'file_search':
      return 'tool_call';
    case 'subagent':
    case 'compaction':
    case 'error':
    case 'user_message':
    case 'assistant_message':
      return rawType;
    default:
      return 'other';
  }
}

function itemFailed({ status, exitCode, hasOutputError }: ItemRow): boolean | null {
  // First matching row wins:
  // failed status                   true
  // nonzero exit code                true
  // non-null output.error            true
  // zero exit code                   false
  // completed status                 false
  // any other status                 null
  if (status === 'failed') return true;
  if (exitCode !== null && exitCode !== 0) return true;
  if (hasOutputError) return true;
  if (exitCode === 0 || status === 'completed') return false;
  return null;
}

/** Reads task structure from a local T3 database. Close the reader after use. */
export class T3Reader {
  private readonly db: DatabaseSync;

  constructor({ path = join(homedir(), '.t3', 'userdata', 'statev2.sqlite'), allowUnknownSchema = false }: T3ReaderOptions = {}) {
    this.db = new DatabaseSync(path, { readOnly: true });
    try {
      if (!allowUnknownSchema) assertSupportedT3Schema(this.schema);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  get schema(): T3SchemaStatus {
    return this.snapshot(() => inspectT3Schema(this.db));
  }

  close(): void {
    this.db.close();
  }

  /** Return lightweight summaries by creation time, newest first. The since bound is inclusive. */
  listTasks({ since, limit }: { since?: string | Date; limit?: number } = {}): TaskSummary[] {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
      throw new RangeError('Task limit must be a non-negative safe integer.');
    }
    const sinceUtc = since === undefined ? null : new Date(since).toISOString();
    return this.read(() => {
      const rows = this.db.prepare(`
        SELECT thread_id AS id, title, created_at AS createdAt
        FROM orchestration_v2_projection_threads
        WHERE ? IS NULL OR created_at >= ?
        ORDER BY created_at DESC, thread_id DESC
        LIMIT ?
      `).all(sinceUtc, sinceUtc, limit ?? -1) as unknown as TaskSummary[];
      return rows.map(row => ({ ...row }));
    });
  }

  getTask(threadId: string): Task | null {
    return this.read(() => {
      const thread = this.db.prepare(`
        SELECT t.thread_id AS id, t.title, p.workspace_root AS projectPath, t.created_at AS createdAt
        FROM orchestration_v2_projection_threads t
        LEFT JOIN projection_projects p ON p.project_id = t.project_id
        WHERE t.thread_id = ?
      `).get(threadId) as Pick<Task, 'id' | 'title' | 'projectPath' | 'createdAt'> | undefined;
      if (!thread) return null;

      const runRows = this.db.prepare(`
        SELECT run_id AS id, ordinal, provider AS driver,
          json_extract(payload_json, '$.modelSelection.model') AS model,
          json_extract(payload_json, '$.startedAt') AS startedAt, completed_at AS completedAt
        FROM orchestration_v2_projection_runs
        WHERE thread_id = ?
        ORDER BY ordinal
      `).all(threadId) as unknown as RunRow[];
      const runs = runRows.map((row): TaskRun => ({
        ...row, harness: harnessFor(row.driver), harnessSessions: [], items: [],
      }));
      const runsById = new Map(runs.map(run => [run.id, run]));

      const attempts = this.db.prepare(`
        SELECT a.run_id AS runId, a.provider AS driver,
          CASE
            WHEN json_type(a.payload_json, '$.nativeThreadId') = 'text'
              THEN json_extract(a.payload_json, '$.nativeThreadId')
            WHEN COALESCE(json_type(a.payload_json, '$.nativeThreadId'), 'null') = 'null'
              AND json_type(p.payload_json, '$.nativeThreadRef.nativeId') = 'text'
              THEN json_extract(p.payload_json, '$.nativeThreadRef.nativeId')
          END AS sessionId
        FROM orchestration_v2_projection_run_attempts a
        LEFT JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id = a.provider_thread_id
        WHERE a.thread_id = ?
        ORDER BY a.run_id, a.attempt_ordinal
      `).iterate(threadId);
      for (const { runId, driver, sessionId } of attempts) {
        if (typeof runId !== 'string' || typeof driver !== 'string' || typeof sessionId !== 'string') continue;
        if (!sessionId.trim() || /^pending(?::|%3a|$)/i.test(sessionId)) continue;
        const harness = harnessFor(driver);
        const run = runsById.get(runId);
        if (harness && run && !run.harnessSessions.some(s => s.harness === harness && s.sessionId === sessionId)) {
          run.harnessSessions.push({ harness, sessionId });
        }
      }

      const unassignedItems: TaskItem[] = [];
      const itemRows = this.db.prepare(`
        SELECT turn_item_id AS id, run_id AS runId, ordinal, type AS rawType, status,
          CASE
            WHEN type = 'command_execution' AND json_type(payload_json, '$.command') = 'text'
              THEN json_extract(payload_json, '$.command')
            WHEN type = 'command_execution' AND json_type(payload_json, '$.input') = 'text'
              THEN json_extract(payload_json, '$.input')
            WHEN json_type(payload_json, '$.toolName') = 'text'
              THEN json_extract(payload_json, '$.toolName')
          END AS toolName,
          CASE WHEN json_type(payload_json, '$.exitCode') IN ('integer', 'real')
            THEN json_extract(payload_json, '$.exitCode') END AS exitCode,
          COALESCE(json_type(payload_json, '$.output.error') <> 'null', 0) AS hasOutputError,
          json_extract(payload_json, '$.startedAt') AS startedAt,
          json_extract(payload_json, '$.completedAt') AS completedAt
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ?
        ORDER BY ordinal, turn_item_id
      `).iterate(threadId) as unknown as Iterable<ItemRow>;
      for (const row of itemRows) {
        const { id, rawType, ordinal, status, startedAt, completedAt } = row;
        const kind = itemKind(rawType);
        const item: TaskItem = {
          id, kind, rawType, ordinal, status, startedAt, completedAt,
          toolName: kind === 'tool_call' ? row.toolName : null,
          failed: itemFailed(row),
        };
        if (row.runId === null) unassignedItems.push(item);
        else runsById.get(row.runId)?.items.push(item);
      }
      return { ...thread, runs, unassignedItems };
    });
  }

  /** Return the parent of a subagent thread and the child links originating in this thread. */
  getTaskLineage(threadId: string): TaskLineage | null {
    return this.read(() => {
      const thread = this.db.prepare(`
        SELECT CASE WHEN json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
          THEN json_extract(payload_json, '$.lineage.parentThreadId') END AS parentThreadId
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ?
      `).get(threadId) as Pick<TaskLineage, 'parentThreadId'> | undefined;
      if (!thread) return null;

      const children = this.db.prepare(`
        SELECT s.child_thread_id AS threadId, s.subagent_id AS subagentId, s.run_id AS runId,
          (SELECT i.turn_item_id
            FROM orchestration_v2_projection_turn_items i
            WHERE i.thread_id = s.thread_id AND i.run_id IS s.run_id AND i.type = 'subagent'
              AND json_extract(i.payload_json, '$.subagentId') = s.subagent_id
            ORDER BY i.ordinal, i.turn_item_id
            LIMIT 1) AS itemId
        FROM orchestration_v2_projection_subagents s
        WHERE s.thread_id = ? AND s.child_thread_id IS NOT NULL
        ORDER BY s.started_at, s.subagent_id
      `).all(threadId) as unknown as TaskLineage['children'];
      return { ...thread, children: children.map(child => ({ ...child })) };
    });
  }

  private read<T>(query: () => T): T {
    return this.snapshot(() => {
      assertSupportedT3Schema(inspectT3Schema(this.db));
      return query();
    });
  }

  private snapshot<T>(query: () => T): T {
    this.db.exec('BEGIN');
    try {
      return query();
    } finally {
      this.db.exec('ROLLBACK');
    }
  }
}
