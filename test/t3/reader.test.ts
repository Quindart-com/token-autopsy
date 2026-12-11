import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { T3Reader } from '../../src/adapters/t3/reader.ts';
import { SUPPORTED_FINGERPRINTS } from '../../src/adapters/t3/schema-guard.ts';

const ddl = readFileSync(new URL('../fixtures/t3/schema.sql', import.meta.url), 'utf8');
const fixturePrefix = fileURLToPath(new URL('../fixtures/t3/.sqlite-', import.meta.url));
const projection = 'orchestration_v2_projection_';
const olderAt = '2025-05-01T00:00:00.000Z';
const parentAt = '2025-05-02T00:00:00.000Z';
const childAt = '2025-05-03T00:00:00.000Z';

const failureCases = [
  ['failed-despite-zero', 'failed', { exitCode: 0 }, true],
  ['nonzero-exit', 'completed', { exitCode: 2 }, true],
  ['cancelled-nonzero', 'cancelled', { exitCode: -1 }, true],
  ['output-error-despite-zero', 'completed', { exitCode: 0, output: { error: 'fixture error' } }, true],
  ['in-progress-output-error', 'running', { output: { error: {} } }, true],
  ['zero-exit', 'completed', { exitCode: 0 }, false],
  ['cancelled-zero-exit', 'cancelled', { exitCode: 0 }, false],
  ['completed-no-error', 'completed', {}, false],
  ['completed-null-error', 'completed', { output: { error: null } }, false],
  ['cancelled-no-exit', 'cancelled', {}, null],
  ['running-no-exit', 'running', {}, null],
] as const;

function populate(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO effect_sql_migrations (migration_id, name)
    VALUES (132, 'FixtureEarlierMigration'), (133, 'StripStoredToolOutputImageBytes');
    INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('fixture-project', 'Fixture project', '/fixture/project', '[]', '${olderAt}', '${olderAt}');
  `);
  const thread = db.prepare(`
    INSERT INTO ${projection}threads
      (thread_id, title, project_id, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (?, ?, ?, 'codex', 'auto', 'default', ?, ?, ?)
  `);
  thread.run('thread-older', 'Older thread', 'missing-project', olderAt, olderAt, '{}');
  thread.run('thread-parent', 'Parent thread', 'fixture-project', parentAt, parentAt, '{}');
  thread.run('thread-child', 'Child thread', 'fixture-project', childAt, childAt, JSON.stringify({
    lineage: { parentThreadId: 'thread-parent', relationshipToParent: 'subagent' },
  }));

  const run = db.prepare(`
    INSERT INTO ${projection}runs
      (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
    VALUES (?, 'thread-parent', ?, ?, 'completed', ?, ?, ?)
  `);
  run.run('run-pending', 3, 'codex', parentAt, null, '{}');
  run.run('run-unknown', 2, 'OtherDriver+fixture', parentAt, null, '{}');
  run.run('run-mixed', 1, 'claudeAgent', parentAt, childAt, JSON.stringify({
    modelSelection: { model: 'fixture-model' }, startedAt: parentAt,
  }));

  const providerThread = db.prepare(`
    INSERT INTO ${projection}provider_threads
      (provider_thread_id, thread_id, provider, provider_session_id, status, updated_at, payload_json, driver)
    VALUES (?, 'thread-parent', ?, 'not-a-native-id', 'active', ?, ?, ?)
  `);
  const insertProviderThread = (id: string, driver: string, nativeId?: string) => providerThread.run(
    id, driver, parentAt, JSON.stringify({ nativeThreadRef: { nativeId, driver } }), driver,
  );
  insertProviderThread('codex:pending%3Aprovider-row', 'codex', 'provider-native-id');
  insertProviderThread('claudeAgent:pending%3Aprovider-row', 'claudeAgent', 'fixture-shared-id');
  insertProviderThread('codex:pending%3Anot-resolved', 'codex', 'pending:unresolved');
  insertProviderThread('codex:pending%3Ano-native-ref', 'codex');
  insertProviderThread('unknown-provider-row', 'OtherDriver+fixture', 'unknown-native-id');

  const attempt = db.prepare(`
    INSERT INTO ${projection}run_attempts
      (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider, provider_thread_id, status, payload_json)
    VALUES (?, 'thread-parent', ?, ?, 'fixture-root', ?, ?, ?, ?)
  `);
  attempt.run('attempt-one', 'run-mixed', 1, 'codex', 'codex:pending%3Aprovider-row', 'superseded',
    JSON.stringify({ nativeThreadId: 'fixture-shared-id' }));
  attempt.run('attempt-two', 'run-mixed', 2, 'claudeAgent', 'claudeAgent:pending%3Aprovider-row', 'completed', '{}');
  attempt.run('attempt-three', 'run-mixed', 3, 'claudeAgent', 'claudeAgent:pending%3Aprovider-row', 'completed',
    JSON.stringify({ nativeThreadId: 'fixture-shared-id' }));
  attempt.run('attempt-four', 'run-mixed', 4, 'claudeAgent', 'missing-provider-row', 'completed',
    JSON.stringify({ nativeThreadId: 'fixture-attempt-only-id' }));
  attempt.run('attempt-pending', 'run-pending', 1, 'codex', 'codex:pending%3Anot-resolved', 'running', '{}');
  attempt.run('attempt-no-native', 'run-pending', 2, 'codex', 'codex:pending%3Ano-native-ref', 'running', '{}');
  attempt.run('attempt-pending-override', 'run-pending', 3, 'codex', 'codex:pending%3Aprovider-row', 'running',
    JSON.stringify({ nativeThreadId: 'pending%3Aexplicit-attempt' }));
  attempt.run('attempt-invalid-id', 'run-pending', 4, 'codex', 'codex:pending%3Aprovider-row', 'running',
    JSON.stringify({ nativeThreadId: { id: 'fixture-object' } }));
  attempt.run('attempt-unknown', 'run-unknown', 1, 'OtherDriver+fixture', 'unknown-provider-row', 'completed', '{}');

  db.prepare(`
    INSERT INTO ${projection}subagents
      (subagent_id, thread_id, run_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
    VALUES ('fixture-subagent', 'thread-parent', 'run-mixed', 'fixture-root', 'claudeAgent', 'thread-child',
      'provider_native', 'completed', ?, '{}')
  `).run(childAt);

  const insertItem = db.prepare(`
    INSERT INTO ${projection}turn_items
      (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const [ordinal, [id, status, payload]] of failureCases.entries()) {
    insertItem.run(id, 'thread-parent', 'run-mixed', ordinal + 10, 'command_execution', status, childAt,
      JSON.stringify({ input: 'fixture-command', ...payload }));
  }
  const items = [
    ['fixture-subagent-item', 8, 'subagent', { subagentId: 'fixture-subagent' }],
    ['fixture-raw', 7, 'unknown_FixtureType', {}],
    ['fixture-error', 6, 'error', {}],
    ['fixture-compaction', 5, 'compaction', {}],
    ['fixture-file-search', 4, 'file_search', {}],
    ['fixture-web-search', 3, 'web_search', {}],
    ['fixture-file-change', 2, 'file_change', {}],
    ['fixture-dynamic-tool', 1, 'dynamic_tool', { toolName: 'fixture-tool' }],
    ['fixture-user', 0, 'user_message', { startedAt: parentAt, completedAt: childAt }],
  ] as const;
  for (const [id, ordinal, type, payload] of items) {
    insertItem.run(id, 'thread-parent', 'run-mixed', ordinal, type, 'completed', childAt, JSON.stringify(payload));
  }
  insertItem.run('fixture-parent-unassigned', 'thread-parent', null, 21, 'assistant_message', 'completed', childAt, '{}');
  insertItem.run('fixture-child-message', 'thread-child', null, 3, 'assistant_message', 'completed', childAt, '{}');
  insertItem.run('fixture-child-command', 'thread-child', null, 2, 'command_execution', 'running', childAt,
    JSON.stringify({ command: 'fixture-direct-command' }));
}

function withFixture(check: (path: string) => void, changeSchema = ''): void {
  const directory = mkdtempSync(fixturePrefix);
  const path = join(directory, 'statev2.sqlite');
  try {
    const db = new DatabaseSync(path);
    try {
      db.exec(ddl);
      populate(db);
      db.exec(changeSchema);
    } finally {
      db.close();
    }
    check(path);
  } finally {
    if (existsSync(path)) unlinkSync(path);
    rmdirSync(directory);
  }
}

function withReader(path: string, check: (reader: T3Reader) => void): void {
  const reader = new T3Reader({ path });
  try {
    check(reader);
  } finally {
    reader.close();
  }
}

test('lists stable lightweight summaries with an inclusive since bound and optional limit', () => {
  withFixture(path => withReader(path, reader => {
    assert.deepEqual(reader.listTasks(), [
      { id: 'thread-child', title: 'Child thread', createdAt: childAt },
      { id: 'thread-parent', title: 'Parent thread', createdAt: parentAt },
      { id: 'thread-older', title: 'Older thread', createdAt: olderAt },
    ]);
    assert.deepEqual(reader.listTasks({ since: '2025-05-01T22:00:00-02:00' }).map(t => t.id), ['thread-child', 'thread-parent']);
    assert.equal(reader.listTasks({ since: new Date(parentAt), limit: 1 })[0]?.id, 'thread-child');
    assert.deepEqual(reader.listTasks({ limit: 0 }), []);
    assert.throws(() => reader.listTasks({ limit: -1 }), RangeError);
    assert.equal(reader.getTask('missing-thread'), null);
    assert.equal(reader.getTask('thread-older')?.projectPath, null);
  }));
});

test('joins native sessions across attempts, respecting precedence, pending ids, and driver identity', () => {
  withFixture(path => withReader(path, reader => {
    const task = reader.getTask('thread-parent');
    assert.ok(task);
    assert.equal(task.projectPath, '/fixture/project');
    assert.deepEqual(task.runs.map(r => r.ordinal), [1, 2, 3]);
    const [mixed, unknown, pending] = task.runs;
    assert.ok(mixed && unknown && pending);
    assert.equal(mixed.driver, 'claudeAgent');
    assert.equal(mixed.harness, 'claude-code');
    assert.equal(mixed.model, 'fixture-model');
    assert.equal(mixed.startedAt, parentAt);
    assert.equal(mixed.completedAt, childAt);
    assert.deepEqual(mixed.harnessSessions, [
      { harness: 'codex', sessionId: 'fixture-shared-id' },
      { harness: 'claude-code', sessionId: 'fixture-shared-id' },
      { harness: 'claude-code', sessionId: 'fixture-attempt-only-id' },
    ]);
    assert.equal(unknown.driver, 'OtherDriver+fixture');
    assert.equal(unknown.harness, null);
    assert.equal(unknown.model, null);
    assert.equal(unknown.startedAt, null);
    assert.deepEqual(unknown.harnessSessions, []);
    assert.deepEqual(pending.harnessSessions, []);
  }));
});

test('links child threads to their parent run and item, and retains runless items', () => {
  withFixture(path => withReader(path, reader => {
    assert.deepEqual(reader.getTaskLineage('thread-parent'), {
      parentThreadId: null,
      children: [{ threadId: 'thread-child', subagentId: 'fixture-subagent', runId: 'run-mixed', itemId: 'fixture-subagent-item' }],
    });
    assert.deepEqual(reader.getTaskLineage('thread-child'), { parentThreadId: 'thread-parent', children: [] });
    assert.equal(reader.getTaskLineage('missing-thread'), null);
    const child = reader.getTask('thread-child');
    assert.ok(child);
    assert.deepEqual(child.runs, []);
    assert.deepEqual(child.unassignedItems.map(i => i.id), ['fixture-child-command', 'fixture-child-message']);
    assert.equal(child.unassignedItems[0]?.toolName, 'fixture-direct-command');
    assert.equal(child.unassignedItems[1]?.kind, 'assistant_message');
    const parent = reader.getTask('thread-parent');
    assert.deepEqual(parent?.unassignedItems.map(i => i.id), ['fixture-parent-unassigned']);
    assert.equal(parent?.runs[0]?.items.find(i => i.id === 'fixture-subagent-item')?.kind, 'subagent');
  }));
});

test('normalizes item kinds and tool names in ordinal order', () => {
  withFixture(path => withReader(path, reader => {
    const items = reader.getTask('thread-parent')?.runs[0]?.items;
    assert.ok(items);
    assert.deepEqual(items.map(i => i.ordinal), items.map(i => i.ordinal).sort((a, b) => a - b));
    assert.deepEqual(items.slice(0, 10).map(i => [i.rawType, i.kind, i.toolName]), [
      ['user_message', 'user_message', null],
      ['dynamic_tool', 'tool_call', 'fixture-tool'],
      ['file_change', 'tool_call', null],
      ['web_search', 'tool_call', null],
      ['file_search', 'tool_call', null],
      ['compaction', 'compaction', null],
      ['error', 'error', null],
      ['unknown_FixtureType', 'other', null],
      ['subagent', 'subagent', null],
      ['command_execution', 'tool_call', 'fixture-command'],
    ]);
    assert.equal(items[0]?.startedAt, parentAt);
    assert.equal(items[0]?.completedAt, childAt);
  }));
});

test('classifies every failure decision row and lets explicit errors take precedence', () => {
  withFixture(path => withReader(path, reader => {
    const items = reader.getTask('thread-parent')?.runs[0]?.items;
    assert.ok(items);
    for (const [id, , , expected] of failureCases) {
      assert.equal(items.find(item => item.id === id)?.failed, expected, id);
    }
  }));
});

test('accepts the fingerprint of the supported synthetic schema', () => {
  withFixture(path => withReader(path, reader => {
    assert.equal(reader.schema.supported, true);
    assert.ok(SUPPORTED_FINGERPRINTS.includes(reader.schema.fingerprint));
    assert.deepEqual(reader.schema.migration, { id: 133, name: 'StripStoredToolOutputImageBytes' });
    assert.deepEqual(reader.schema.columnDifferences, []);
  }));
});

test('rejects changed table columns with a migration and column diagnostic', () => {
  withFixture(path => {
    const diagnostic = /Unsupported T3 schema at migration 133 StripStoredToolOutputImageBytes.*unexpected orchestration_v2_projection_turn_items\.fixture_generated/;
    assert.throws(() => new T3Reader({ path }), diagnostic);

    const reader = new T3Reader({ path, allowUnknownSchema: true });
    try {
      assert.equal(reader.schema.supported, false);
      assert.deepEqual(reader.schema.columnDifferences, ['unexpected orchestration_v2_projection_turn_items.fixture_generated']);
      assert.throws(() => reader.getTask('thread-parent'), diagnostic);
    } finally {
      reader.close();
    }
  }, `ALTER TABLE ${projection}turn_items ADD COLUMN fixture_generated TEXT GENERATED ALWAYS AS (type)`);
});

test('rejects a new migration even when all column shapes match', () => {
  withFixture(path => {
    assert.throws(() => new T3Reader({ path }), /migration 134 FixtureNewMigration.*all queried table columns match/);
  }, "INSERT INTO effect_sql_migrations (migration_id, name) VALUES (134, 'FixtureNewMigration')");
});

test('reports a missing migration table as an unsupported schema', () => {
  withFixture(path => {
    assert.throws(() => new T3Reader({ path }), /migration unavailable.*effect_sql_migrations is missing/);
  }, 'DROP TABLE effect_sql_migrations');
});

test('uses a read-only handle and preserves the SQLite file hash and mtime after closing', () => {
  withFixture(path => {
    const fileState = () => ({ hash: createHash('sha256').update(readFileSync(path)).digest('hex'), mtime: statSync(path).mtimeMs });
    const before = fileState();
    withReader(path, reader => {
      assert.ok(reader.listTasks().length);
      assert.ok(reader.getTask('thread-parent'));
      assert.ok(reader.getTaskLineage('thread-child'));
      assert.throws(() => reader['db'].exec(`DELETE FROM ${projection}threads`), /readonly database/i);
    });
    assert.deepEqual(fileState(), before);
  });
});

test('reads committed WAL changes and rechecks the schema before reading tasks', () => {
  withFixture(path => {
    const writer = new DatabaseSync(path);
    try {
      writer.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
        UPDATE ${projection}threads SET title = 'Title in WAL' WHERE thread_id = 'thread-parent'`);
      assert.ok(statSync(`${path}-wal`).size > 32);
      withReader(path, reader => {
        assert.equal(reader.getTask('thread-parent')?.title, 'Title in WAL');
        writer.exec("INSERT INTO effect_sql_migrations (migration_id, name) VALUES (134, 'FixtureWalMigration')");
        assert.throws(() => reader.getTask('thread-parent'), /migration 134 FixtureWalMigration/);
      });
    } finally {
      writer.close();
    }
  });
});
