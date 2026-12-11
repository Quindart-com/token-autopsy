import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

// Migration 133, StripStoredToolOutputImageBytes, for the eight tables below.
export const SUPPORTED_FINGERPRINTS: readonly string[] = [
  'e39aadb479ae4c1e92784e5da936faf436f659bb73b02dbdda7db24769eb4718',
];

type ColumnSpec = [name: string, type: string, required?: boolean, defaultValue?: string | null, pk?: number];
type Column = [cid: number, name: string, type: string, notnull: number, defaultValue: string | null, pk: number, hidden: number];

const EXPECTED_COLUMNS: Readonly<Record<string, ColumnSpec[]>> = {
  effect_sql_migrations: [
    ['migration_id', 'INTEGER', true, null, 1],
    ['created_at', 'datetime', true, 'current_timestamp'],
    ['name', 'VARCHAR(255)', true],
  ],
  orchestration_v2_projection_provider_threads: [
    ['provider_thread_id', 'TEXT', false, null, 1],
    ['thread_id', 'TEXT'],
    ['owner_node_id', 'TEXT'],
    ['provider', 'TEXT', true],
    ['provider_session_id', 'TEXT'],
    ['status', 'TEXT', true],
    ['first_run_ordinal', 'INTEGER'],
    ['last_run_ordinal', 'INTEGER'],
    ['updated_at', 'TEXT', true],
    ['payload_json', 'TEXT', true],
    ['driver', 'TEXT'],
    ['provider_instance_id', 'TEXT'],
  ],
  orchestration_v2_projection_run_attempts: [
    ['attempt_id', 'TEXT', false, null, 1],
    ['thread_id', 'TEXT', true],
    ['run_id', 'TEXT', true],
    ['attempt_ordinal', 'INTEGER', true],
    ['root_node_id', 'TEXT', true],
    ['provider', 'TEXT', true],
    ['provider_thread_id', 'TEXT', true],
    ['provider_turn_id', 'TEXT'],
    ['status', 'TEXT', true],
    ['payload_json', 'TEXT', true],
    ['provider_instance_id', 'TEXT'],
  ],
  orchestration_v2_projection_runs: [
    ['run_id', 'TEXT', false, null, 1],
    ['thread_id', 'TEXT', true],
    ['ordinal', 'INTEGER', true],
    ['provider', 'TEXT', true],
    ['provider_thread_id', 'TEXT'],
    ['status', 'TEXT', true],
    ['requested_at', 'TEXT', true],
    ['completed_at', 'TEXT'],
    ['payload_json', 'TEXT', true],
    ['provider_instance_id', 'TEXT'],
  ],
  orchestration_v2_projection_subagents: [
    ['subagent_id', 'TEXT', false, null, 1],
    ['thread_id', 'TEXT', true],
    ['run_id', 'TEXT'],
    ['parent_node_id', 'TEXT', true],
    ['provider', 'TEXT', true],
    ['provider_thread_id', 'TEXT'],
    ['child_thread_id', 'TEXT'],
    ['origin', 'TEXT', true],
    ['status', 'TEXT', true],
    ['started_at', 'TEXT'],
    ['completed_at', 'TEXT'],
    ['updated_at', 'TEXT', true],
    ['payload_json', 'TEXT', true],
    ['driver', 'TEXT'],
    ['provider_instance_id', 'TEXT'],
    ['completion_delivery_state', 'TEXT'],
  ],
  orchestration_v2_projection_threads: [
    ['thread_id', 'TEXT', false, null, 1],
    ['project_id', 'TEXT', true],
    ['title', 'TEXT', true],
    ['default_provider', 'TEXT', true],
    ['runtime_mode', 'TEXT', true],
    ['interaction_mode', 'TEXT', true],
    ['active_provider_thread_id', 'TEXT'],
    ['created_at', 'TEXT', true],
    ['updated_at', 'TEXT', true],
    ['archived_at', 'TEXT'],
    ['deleted_at', 'TEXT'],
    ['payload_json', 'TEXT', true],
    ['provider_instance_id', 'TEXT'],
    ['fork_run_ids_json', 'TEXT'],
  ],
  orchestration_v2_projection_turn_items: [
    ['turn_item_id', 'TEXT', false, null, 1],
    ['thread_id', 'TEXT', true],
    ['run_id', 'TEXT'],
    ['node_id', 'TEXT'],
    ['provider_thread_id', 'TEXT'],
    ['provider_turn_id', 'TEXT'],
    ['parent_item_id', 'TEXT'],
    ['ordinal', 'INTEGER', true],
    ['type', 'TEXT', true],
    ['status', 'TEXT', true],
    ['updated_at', 'TEXT', true],
    ['payload_json', 'TEXT', true],
    ['inline_work_output', 'INTEGER', true, '0'],
  ],
  projection_projects: [
    ['project_id', 'TEXT', false, null, 1],
    ['title', 'TEXT', true],
    ['workspace_root', 'TEXT', true],
    ['scripts_json', 'TEXT', true],
    ['created_at', 'TEXT', true],
    ['updated_at', 'TEXT', true],
    ['deleted_at', 'TEXT'],
    ['default_model_selection_json', 'TEXT'],
    ['default_thread_env_mode', 'TEXT'],
    ['favicon_path', 'TEXT'],
    ['auto_pull', 'INTEGER', true, '0'],
    ['project_icon_json', 'TEXT'],
    ['pinned_at', 'TEXT'],
    ['archived_at', 'TEXT'],
    ['has_custom_title', 'INTEGER', true, '0'],
    ['tracked_folders_json', 'TEXT', true, "'[]'"],
  ],
};

export interface T3SchemaStatus {
  fingerprint: string;
  migration: { id: number; name: string } | null;
  supported: boolean;
  columnDifferences: string[];
}

function columnDifferences(table: string, actual: Column[], expected: ColumnSpec[]): string[] {
  if (actual.length === 0) return [`${table} is missing`];

  const expectedByName = new Map(expected.map(([name, type, required = false, defaultValue = null, pk = 0], cid) => [
    name, [cid, name, type, Number(required), defaultValue, pk, 0] satisfies Column,
  ]));
  const differences: string[] = [];
  for (const column of actual) {
    const [, name] = column;
    const expectedColumn = expectedByName.get(name);
    if (!expectedColumn) {
      differences.push(`unexpected ${table}.${name}`);
    } else if (JSON.stringify(column) !== JSON.stringify(expectedColumn)) {
      differences.push(`changed ${table}.${name} (expected ${JSON.stringify(expectedColumn)}, found ${JSON.stringify(column)})`);
    }
    expectedByName.delete(name);
  }
  for (const name of expectedByName.keys()) differences.push(`missing ${table}.${name}`);
  return differences;
}

/** The hash includes every xinfo field, in cid order, plus the most recent migration identity. */
export function inspectT3Schema(db: DatabaseSync): T3SchemaStatus {
  const tables = Object.keys(EXPECTED_COLUMNS).sort();
  const shape = tables.map((table): [string, Column[]] => {
    const columns = db.prepare(`PRAGMA main.table_xinfo('${table}')`).all() as {
      cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number; hidden: number;
    }[];
    columns.sort((a, b) => a.cid - b.cid);
    return [table, columns.map(c => [c.cid, c.name, c.type, c.notnull, c.dflt_value, c.pk, c.hidden])];
  });
  const migrationColumns = new Set(shape.find(([table]) => table === 'effect_sql_migrations')?.[1].map(c => c[1]));
  const migrationRow = migrationColumns.has('migration_id') && migrationColumns.has('name')
    ? db.prepare('SELECT migration_id, name FROM main.effect_sql_migrations ORDER BY migration_id DESC LIMIT 1').get()
    : undefined;
  const migration = typeof migrationRow?.migration_id === 'number' && typeof migrationRow.name === 'string'
    ? { id: migrationRow.migration_id, name: migrationRow.name }
    : null;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([migration ? [migration.id, migration.name] : null, shape]))
    .digest('hex');
  const supported = SUPPORTED_FINGERPRINTS.includes(fingerprint);
  return {
    fingerprint,
    migration,
    supported,
    columnDifferences: supported ? [] : shape.flatMap(([table, columns]) =>
      columnDifferences(table, columns, EXPECTED_COLUMNS[table] ?? [])),
  };
}

export function assertSupportedT3Schema(schema: T3SchemaStatus): void {
  if (schema.supported) return;
  const migration = schema.migration ? `${schema.migration.id} ${schema.migration.name}` : 'unavailable';
  const columns = schema.columnDifferences.join('; ') || 'all queried table columns match';
  throw new Error(`Unsupported T3 schema at migration ${migration} (SHA-256 ${schema.fingerprint}). Columns: ${columns}.`);
}
