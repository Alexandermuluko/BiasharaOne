import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Pool } from 'pg';
import { createPostgresPool } from './postgres.js';
import { loadLocalPostgresEnvironment } from './local-postgres-environment.js';

const migrationDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url));

const advisoryLockId = '714292048158670801';
const migrationFilePattern = /^(\d{4}_[a-z0-9_-]+)\.sql$/i;

export interface MigrationVerificationResult {
  migrationCount: number;
  appliedCount: number;
  migrationIds: string[];
}

export async function verifyPostgresMigrations(
  pool: Pool,
  directory = migrationDirectory
): Promise<MigrationVerificationResult> {
  const fileNames = await readdir(directory);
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
      const sql = await readFile(path.join(directory, file), 'utf8');
      return { id, checksum: createHash('sha256').update(sql).digest('hex') };
    }));
  const ids = files.map(file => file.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error('PostgreSQL migration filenames must have duplicate migration IDs.');
  }

  const client = await pool.connect();
  try {
    const ledger = await client.query<{ to_regclass: string | null }>(
      "SELECT to_regclass('_biasharaone_schema_migrations') AS to_regclass"
    );
    if (!ledger.rows[0]?.to_regclass) {
      throw new Error('PostgreSQL migration ledger is missing; the database is not initialized.');
    }
    const appliedResult = await client.query<{ migration_id: string; checksum: string }>(
      'SELECT migration_id, checksum FROM _biasharaone_schema_migrations'
    );
    const applied = new Map(appliedResult.rows.map(row => [row.migration_id, row.checksum]));
    const unknownApplied = [...applied.keys()].filter(id => !ids.includes(id));
    if (unknownApplied.length > 0) {
      throw new Error(`Database contains migrations missing from this build: ${unknownApplied.join(', ')}`);
    }
    const missing = ids.filter(id => !applied.has(id));
    if (missing.length > 0) {
      throw new Error(`PostgreSQL migrations are missing or partially applied: ${missing.join(', ')}`);
    }
    for (const file of files) {
      if (applied.get(file.id) !== file.checksum) {
        throw new Error(`PostgreSQL migration ${file.id} has a checksum mismatch.`);
      }
    }
    return { migrationCount: ids.length, appliedCount: applied.size, migrationIds: ids };
  } finally {
    client.release();
  }
}

export async function runPostgresMigrations(
  pool: Pool,
  directory = migrationDirectory
): Promise<string[]> {
  const fileNames = await readdir(directory);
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
      if (!id) throw new Error(`Invalid PostgreSQL migration filename: ${file}`);
      const sql = await readFile(path.join(directory, file), 'utf8');
      return {
        id,
        file,
        sql,
        checksum: createHash('sha256').update(sql).digest('hex')
      };
    }));

  const ids = files.map(file => file.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error('PostgreSQL migration filenames must have unique version IDs.');
  }

  const client = await pool.connect();
  const appliedNow: string[] = [];
  let lockAcquired = false;
  let destroyClient = false;
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [advisoryLockId]);
    lockAcquired = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS _biasharaone_schema_migrations (
        migration_id text PRIMARY KEY,
        checksum char(64) NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedResult = await client.query<{ migration_id: string; checksum: string }>(
      'SELECT migration_id, checksum FROM _biasharaone_schema_migrations'
    );
    const applied = new Map(appliedResult.rows.map(row => [row.migration_id, row.checksum]));
    const unknownApplied = [...applied.keys()].filter(id => !ids.includes(id));
    if (unknownApplied.length > 0) {
      throw new Error(`Database contains migrations missing from this build: ${unknownApplied.join(', ')}`);
    }

    for (const { id: migrationId, file, sql, checksum } of files) {
      const existingChecksum = applied.get(migrationId);
      if (existingChecksum !== undefined) {
        if (existingChecksum !== checksum) {
          throw new Error(`Applied PostgreSQL migration ${migrationId} has been modified.`);
        }
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO _biasharaone_schema_migrations (migration_id, checksum) VALUES ($1, $2)',
          [migrationId, checksum]
        );
        await client.query('COMMIT');
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          destroyClient = true;
          throw new AggregateError(
            [error, rollbackError],
            `Migration ${migrationId} failed and its rollback also failed.`
          );
        }
        throw new Error(`PostgreSQL migration ${migrationId} failed.`, { cause: error });
      }

      applied.set(migrationId, checksum);
      appliedNow.push(migrationId);
    }
  } finally {
    try {
      if (lockAcquired) await client.query('SELECT pg_advisory_unlock($1::bigint)', [advisoryLockId]);
    } finally {
      client.release(destroyClient);
    }
  }

  return appliedNow;
}

async function main(): Promise<void> {
  loadLocalPostgresEnvironment(import.meta.url);
  const connectionString = process.env.POSTGRES_MIGRATION_URL;
  if (!connectionString) {
    throw new Error('Set POSTGRES_MIGRATION_URL to an explicitly chosen PostgreSQL database before running migrations.');
  }
  const sslMode = process.env.POSTGRES_SSL_MODE;
  if (sslMode !== undefined && !['disable', 'prefer', 'require'].includes(sslMode)) {
    throw new Error('POSTGRES_SSL_MODE must be disable, prefer or require.');
  }
  const schemaName = process.env.POSTGRES_SCHEMA ?? 'public';
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('POSTGRES_SCHEMA contains invalid PostgreSQL identifier characters.');
  }
  const pool = createPostgresPool(connectionString, {
    searchPath: schemaName,
    ...(sslMode !== undefined ? { sslMode: sslMode as 'disable' | 'prefer' | 'require' } : {}),
    ...(process.env.POSTGRES_CA_CERT ? { caCertificate: process.env.POSTGRES_CA_CERT } : {})
  });
  try {
    const applied = await runPostgresMigrations(pool);
    if (applied.length === 0) {
      console.log('PostgreSQL schema is already up to date.');
    } else {
      console.log(`Applied PostgreSQL migrations: ${applied.join(', ')}`);
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('Unable to apply PostgreSQL migrations.');
    console.error(error);
    process.exitCode = 1;
  });
}
