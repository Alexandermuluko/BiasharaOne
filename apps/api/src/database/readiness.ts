import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';

export interface PostgresReadinessOptions {
  expectedDatabase?: string;
  migrationDirectory?: string;
  schemaName?: string;
}

export interface PostgresReadinessResult {
  database: string;
  role: string;
  migrationCount: number;
  checkedTables: number;
}

const migrationFilePattern = /^(\d{4}_[a-z0-9_-]+)\.sql$/i;

export async function verifyPostgresRuntimeReadiness(
  runtimePool: Pool,
  options: PostgresReadinessOptions = {}
): Promise<PostgresReadinessResult> {
  const schemaName = options.schemaName ?? 'public';
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('Invalid PostgreSQL schema name.');
  }
  if (!options.migrationDirectory) {
    throw new Error('Migration directory is required for startup verification.');
  }

  const fileNames = await readdir(options.migrationDirectory);
  const invalidFiles = fileNames.filter(file => file.endsWith('.sql') && !migrationFilePattern.test(file));
  if (invalidFiles.length > 0) {
    throw new Error(`PostgreSQL migration filenames must use the numbered format: ${invalidFiles.join(', ')}`);
  }
  const files = await Promise.all(fileNames
    .map(file => ({ file, match: migrationFilePattern.exec(file) }))
    .filter((entry): entry is { file: string; match: RegExpExecArray } => entry.match !== null)
    .sort((left, right) => left.file.localeCompare(right.file))
    .map(async ({ file, match }) => {
      const id = match[1];
      if (!id) throw new Error('Invalid PostgreSQL migration filename.');
      const sql = await readFile(path.join(options.migrationDirectory!, file), 'utf8');
      return { id, checksum: createHash('sha256').update(sql).digest('hex') };
    }));

  const client = await runtimePool.connect();
  try {
    const role = await client.query<{
      database: string;
      role: string;
      is_superuser: boolean;
      bypasses_rls: boolean;
      can_create_database: boolean;
      can_create_role: boolean;
    }>(`
      SELECT
        current_database() AS database,
        current_user AS role,
        r.rolsuper AS is_superuser,
        r.rolbypassrls AS bypasses_rls,
        r.rolcreatedb AS can_create_database,
        r.rolcreaterole AS can_create_role
      FROM pg_roles r
      WHERE r.rolname = current_user
    `);
    const identity = role.rows[0];
    if (!identity) throw new Error('PostgreSQL runtime role identity could not be resolved.');
    if (options.expectedDatabase && identity.database !== options.expectedDatabase) {
      throw new Error(`PostgreSQL connected to an unexpected database: ${identity.database}.`);
    }
    if (identity.is_superuser || identity.bypasses_rls || identity.can_create_database || identity.can_create_role) {
      throw new Error('PostgreSQL runtime role must not be superuser, bypass RLS or create roles/databases.');
    }

    const migrationSchema = await client.query<{
      has_ledger: boolean;
      has_verifier: boolean;
    }>(`
      SELECT
        EXISTS (
          SELECT 1
          FROM pg_class table_class
          JOIN pg_namespace schema_info ON schema_info.oid = table_class.relnamespace
          WHERE schema_info.nspname = $1
            AND table_class.relname = '_biasharaone_schema_migrations'
            AND table_class.relkind = 'r'
        ) AS has_ledger,
        EXISTS (
          SELECT 1
          FROM pg_proc procedure_info
          JOIN pg_namespace schema_info ON schema_info.oid = procedure_info.pronamespace
          WHERE schema_info.nspname = $1
            AND procedure_info.proname = 'verify_biasharaone_migration_state'
            AND procedure_info.pronargs = 0
        ) AS has_verifier
    `, [schemaName]);
    const schemaState = migrationSchema.rows[0];
    if (!schemaState?.has_ledger || !schemaState.has_verifier) {
      throw new Error(
        `Configured PostgreSQL schema "${schemaName}" is not initialized with the BiasharaOne migration ledger and verification function. ` +
        'Run the reviewed local PostgreSQL initializer with the same POSTGRES_SCHEMA and the authorized migration and runtime roles.'
      );
    }

    const migrationState = await client.query<{ migration_state: unknown }>(
      `SELECT "${schemaName}".verify_biasharaone_migration_state() AS migration_state`
    );
    const state = migrationState.rows[0]?.migration_state;
    if (!Array.isArray(state)) {
      throw new Error('PostgreSQL did not return a valid migration state.');
    }
    const applied = new Map<string, string>();
    for (const entry of state) {
      if (
        typeof entry !== 'object' ||
        entry === null ||
        !('migrationId' in entry) ||
        !('checksum' in entry) ||
        typeof entry.migrationId !== 'string' ||
        typeof entry.checksum !== 'string'
      ) {
        throw new Error('PostgreSQL returned an invalid migration ledger row.');
      }
      applied.set(entry.migrationId, entry.checksum);
    }
    const unknownApplied = [...applied.keys()].filter(id => !files.some(file => file.id === id));
    if (unknownApplied.length > 0) {
      throw new Error(`Database contains migrations missing from this build: ${unknownApplied.join(', ')}`);
    }
    const missing = files.filter(file => !applied.has(file.id));
    if (missing.length > 0) {
      throw new Error(`PostgreSQL migrations are missing or partially applied: ${missing.map(file => file.id).join(', ')}`);
    }
    for (const file of files) {
      if (applied.get(file.id) !== file.checksum) {
        throw new Error(`PostgreSQL migration ${file.id} has a checksum mismatch.`);
      }
    }

    const schema = await client.query<{ missing: string[] }>(`
      SELECT COALESCE(array_agg(missing.name ORDER BY missing.name), ARRAY[]::text[]) AS missing
      FROM (
        VALUES
          ('businesses'), ('branches'), ('users'), ('user_branch_assignments'), ('sessions'),
          ('products'), ('inventory_balances'), ('stock_movements'), ('purchase_orders'),
          ('parties'), ('supplier_payables'), ('supplier_returns'), ('stock_transfers'),
          ('sales'), ('sale_lines'), ('sale_payments'), ('sale_refunds'), ('register_shifts'),
          ('held_sales'), ('workspace_drafts'), ('audit_logs'), ('_biasharaone_schema_migrations')
      ) AS required(name)
      LEFT JOIN pg_class table_class
        ON table_class.relkind = 'r'
       AND table_class.relnamespace = $1::regnamespace
       AND table_class.relname = required.name
      CROSS JOIN LATERAL (SELECT required.name) AS missing(name)
      WHERE table_class.oid IS NULL
    `, [schemaName]);
    if ((schema.rows[0]?.missing.length ?? 0) > 0) {
      throw new Error(`PostgreSQL schema is incomplete: ${schema.rows[0]?.missing.join(', ')}`);
    }

    await client.query('SELECT 1');
    return {
      database: identity.database,
      role: identity.role,
      migrationCount: files.length,
      checkedTables: 59
    };
  } finally {
    client.release();
  }
}
