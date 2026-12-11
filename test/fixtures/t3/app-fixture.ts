import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { temporaryDirectory } from '../../store/fixtures.ts';

const ddl = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const at = '2026-12-01T00:00:00.000Z';

export function writeRows(file: string, rows: object[]) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}

export function claudeCall(sessionId: string, id: string, cwd: string, version = '2.1.5', timestamp = at) {
  return {
    type: 'assistant', sessionId, version, cwd, timestamp,
    message: {
      id, model: 'claude-sonnet-4-6',
      usage: {
        input_tokens: 12_000, cache_read_input_tokens: 5, cache_creation_input_tokens: 0, output_tokens: 10,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
      },
      content: [],
    },
  };
}

export function appFixture(t: TestContext) {
  const cwd = temporaryDirectory(t);
  const t3Path = join(cwd, 'statev2.sqlite');
  const storePath = join(cwd, 'store.sqlite');
  const claudeRoot = join(cwd, 'claude');
  const codexRoot = join(cwd, 'codex');
  const db = new DatabaseSync(t3Path);
  try {
    db.exec(ddl);
    db.exec(`
      INSERT INTO effect_sql_migrations (migration_id, name) VALUES (133, 'StripStoredToolOutputImageBytes');
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, title, project_id, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES
        ('main', 'Synthetic <report>', 'project', 'claudeAgent', 'auto', 'default', '${at}', '${at}', '{}'),
        ('child', 'Child', 'project', 'codex', 'auto', 'default', '2026-11-30T00:00:00.000Z', '${at}', '{}'),
        ('empty', 'No runs', 'project', 'codex', 'auto', 'default', '2026-11-29T00:00:00.000Z', '${at}', '{}');
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES
        ('main-run', 'main', 1, 'claudeAgent', 'completed', '${at}', '{}'),
        ('unlinked-run', 'main', 2, 'unknown', 'completed', '${at}', '{}'),
        ('child-run', 'child', 1, 'codex', 'completed', '${at}', '{}');
      INSERT INTO orchestration_v2_projection_run_attempts
        (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider, provider_thread_id, status, payload_json)
      VALUES
        ('attempt-main', 'main', 'main-run', 1, 'node', 'claudeAgent', 'p1', 'completed', '{"nativeThreadId":"session"}'),
        ('attempt-missing', 'main', 'main-run', 2, 'node', 'claudeAgent', 'p2', 'completed', '{"nativeThreadId":"missing-log"}'),
        ('attempt-child', 'child', 'child-run', 1, 'node', 'codex', 'p3', 'completed', '{"nativeThreadId":"delegated"}');
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
      VALUES
        ('child-link', 'main', 'main-run', 'node', 'codex', 'child', 'provider_native', 'completed', '${at}', '{}'),
        ('cycle-link', 'child', 'child-run', 'node', 'codex', 'main', 'provider_native', 'completed', '${at}', '{}'),
        ('missing-link', 'child', 'child-run', 'node', 'codex', 'absent-child', 'provider_native', 'completed', '${at}', '{}');
      INSERT INTO orchestration_v2_projection_provider_threads
        (provider_thread_id, thread_id, provider, status, updated_at, payload_json)
      VALUES ('unassigned-p', 'child', 'claudeAgent', 'active', '${at}', '{"nativeThreadRef":{"nativeId":"unassigned"}}');
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, provider_thread_id, ordinal, type, status, updated_at, payload_json)
      VALUES ('unassigned-item', 'child', 'unassigned-p', 1, 'assistant_message', 'completed', '${at}', '{}');
    `);
    db.prepare(`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES ('project', 'Fixture', ?, '[]', ?, ?)`).run(cwd, at, at);
  } finally {
    db.close();
  }

  writeRows(join(claudeRoot, 'project', 'session.jsonl'), [
    claudeCall('session', 'main-call', cwd),
    claudeCall('session', 'second-call', cwd, '2.1.6', '2026-12-01T00:00:01.000Z'),
  ]);
  // Seed two nested Claude sessions and a cycle in the delegated Codex session tree.
  writeRows(join(claudeRoot, 'project', 'session', 'subagents', 'agent-one.jsonl'), [claudeCall('session', 'agent-call', cwd)]);
  writeRows(join(claudeRoot, 'project', 'agent-one', 'subagents', 'agent-two.jsonl'), [claudeCall('agent-one', 'nested-call', cwd)]);
  writeRows(join(claudeRoot, 'project', 'unassigned.jsonl'), [claudeCall('unassigned', 'unassigned-call', cwd)]);
  writeRows(join(codexRoot, 'rollout-delegated.jsonl'), [
    { type: 'session_meta', payload: { id: 'delegated', parent_thread_id: 'native-agent' } },
    { type: 'turn_context', payload: { model: 'fixture-model' } },
    { type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: {
      last_token_usage: { input_tokens: 250, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 5 },
    } } },
  ]);
  writeRows(join(codexRoot, 'rollout-native-agent.jsonl'), [
    { type: 'session_meta', payload: { id: 'native-agent', parent_thread_id: 'delegated' } },
    { type: 'turn_context', payload: { model: 'fixture-model' } },
    { type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: {
      last_token_usage: { input_tokens: 250, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 5 },
    } } },
  ]);
  return { cwd, t3Path, storePath, claudeRoot, codexRoot };
}
