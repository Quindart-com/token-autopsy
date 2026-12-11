import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { T3Reader } from '../adapters/t3/reader.ts';
import { assertSupportedT3Schema, inspectT3Schema } from '../adapters/t3/schema-guard.ts';
import type { TaskHarnessSession } from '../core/types.ts';

export interface UnassignedSession {
  itemId: string;
  session: TaskHarnessSession;
}

export interface TaskReader extends Pick<T3Reader, 'getTask' | 'getTaskLineage'> {
  getUnassignedSessions?(threadId: string): UnassignedSession[];
}

/** Read the native links that the task projection omits on items without a run. */
export class AppTaskReader extends T3Reader implements TaskReader {
  readonly #path: string;

  constructor(path = join(homedir(), '.t3', 'userdata', 'statev2.sqlite')) {
    super({ path });
    this.#path = path;
  }

  getUnassignedSessions(threadId: string): UnassignedSession[] {
    const db = new DatabaseSync(this.#path, { readOnly: true });
    try {
      db.exec('BEGIN');
      assertSupportedT3Schema(inspectT3Schema(db));
      const rows = db.prepare(`
        SELECT i.turn_item_id AS itemId, p.provider AS driver,
          CASE WHEN json_type(p.payload_json, '$.nativeThreadRef.nativeId') = 'text'
            THEN json_extract(p.payload_json, '$.nativeThreadRef.nativeId') END AS sessionId
        FROM orchestration_v2_projection_turn_items i
        JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id = i.provider_thread_id
        WHERE i.thread_id = ? AND i.run_id IS NULL
        ORDER BY i.ordinal, i.turn_item_id
      `).all(threadId);
      const sessions: UnassignedSession[] = [];
      for (const { itemId, driver, sessionId } of rows) {
        const harness = driver === 'codex' ? 'codex' : driver === 'claudeAgent' ? 'claude-code' : null;
        if (harness === null || typeof sessionId !== 'string' || !sessionId.trim() ||
          /^pending(?::|%3a|$)/i.test(sessionId)) continue;
        sessions.push({ itemId: String(itemId), session: { harness, sessionId } });
      }
      return sessions;
    } finally {
      db.close();
    }
  }
}
