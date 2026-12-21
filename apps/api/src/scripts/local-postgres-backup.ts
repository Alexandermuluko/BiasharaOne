import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { pipeline } from 'node:stream/promises';
import { createEncryptedBackupArchive, openVerifiedBackupDump, verifyEncryptedBackupArchive, type LocalPostgresBackupManifest } from '../database/backup-archive.js';
import { loadLocalPostgresEnvironment } from '../database/local-postgres-environment.js';
import { createPostgresPool } from '../database/postgres.js';
import { verifyPostgresMigrations } from '../database/migrate.js';
import { verifyPostgresRuntimeReadiness } from '../database/readiness.js';
import { configureRuntimeApplicationAccess } from '../database/runtime-grants.js';
import { leastPrivilegePgRestoreArguments, validateRestoreAuthorization, validateRestoreTargetIdentity } from '../database/restore-safety.js';

const migrationDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url));

interface DatabaseUrl {
  url: URL;
  database: string;
  host: string;
  port: string;
  user: string;
}

interface ProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

function parseDatabaseUrl(value: string | undefined, variable: string): DatabaseUrl {
  if (!value) throw new Error(`${variable} is required for this operation.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variable} must be a valid PostgreSQL connection URL.`);
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(`${variable} must use the postgres:// or postgresql:// scheme.`);
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  const user = decodeURIComponent(url.username);
  if (!database || !user || !url.hostname) {
    throw new Error(`${variable} must specify a database, user and host.`);
  }
  return {
    url,
    database,
    host: url.hostname.replace(/^\[|\]$/g, '').toLowerCase(),
    port: url.port || '5432',
    user
  };
}

function assertSameServer(left: DatabaseUrl, right: DatabaseUrl, message: string): void {
  if (left.host !== right.host || left.port !== right.port) throw new Error(message);
}

function postgresPoolOptions(): { searchPath: string; sslMode?: 'disable' | 'prefer' | 'require'; caCertificate?: string } {
  const schema = process.env.POSTGRES_SCHEMA ?? 'public';
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schema)) {
    throw new Error('POSTGRES_SCHEMA contains invalid PostgreSQL identifier characters.');
  }
  const sslMode = process.env.POSTGRES_SSL_MODE;
  if (sslMode !== undefined && !['disable', 'prefer', 'require'].includes(sslMode)) {
    throw new Error('POSTGRES_SSL_MODE must be disable, prefer or require.');
  }
  return {
    searchPath: schema,
    ...(sslMode === undefined ? {} : { sslMode: sslMode as 'disable' | 'prefer' | 'require' }),
    ...(process.env.POSTGRES_CA_CERT ? { caCertificate: process.env.POSTGRES_CA_CERT } : {})
  };
}

function getToolPath(name: 'pg_dump' | 'pg_restore'): string {
  const directory = process.env.PG_BIN_DIR ??
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL', '18', 'bin');
  const candidate = path.join(directory, `${name}.exe`);
  return existsSync(candidate) ? candidate : name;
}

function toolEnvironment(connection: DatabaseUrl, caCertificatePath?: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    PGHOST: connection.host,
    PGPORT: connection.port,
    PGDATABASE: connection.database,
    PGUSER: connection.user,
    PGPASSWORD: decodeURIComponent(connection.url.password),
    PGAPPNAME: 'biasharaone-local-backup',
    PGSSLMODE: process.env.POSTGRES_SSL_MODE ?? connection.url.searchParams.get('sslmode') ?? 'prefer'
  };
  if (caCertificatePath) {
    environment.PGSSLROOTCERT = caCertificatePath;
    if (environment.PGSSLMODE === 'require') environment.PGSSLMODE = 'verify-full';
  }
  return environment;
}

function getProcessResult(child: ReturnType<typeof spawn>): Promise<ProcessResult> {
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-32_000);
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stderr }));
  });
}

function requireSuccessfulProcess(result: ProcessResult, toolName: string): void {
  if (result.code !== 0) {
    const detail = result.stderr.trim();
    throw new Error(`${toolName} failed${detail ? `: ${detail}` : ` with exit code ${result.code ?? result.signal ?? 'unknown'}`}.`);
  }
}

async function runCapture(executable: string, args: string[], environment: NodeJS.ProcessEnv): Promise<string> {
  const child = spawn(executable, args, { env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout?.on('data', (chunk: Buffer | string) => {
    stdout = `${stdout}${chunk.toString()}`.slice(0, 4096);
  });
  const resultPromise = getProcessResult(child);
  const result = await resultPromise;
  requireSuccessfulProcess(result, path.basename(executable));
  return stdout.trim();
}

async function createToolEnvironment(connection: DatabaseUrl): Promise<{
  environment: NodeJS.ProcessEnv;
  cleanup: () => Promise<void>;
}> {
  const certificate = process.env.POSTGRES_CA_CERT;
  if (!certificate) return { environment: toolEnvironment(connection), cleanup: async () => undefined };
  const directory = await mkdtemp(path.join(tmpdir(), 'biasharaone-postgres-ca-'));
  const certificatePath = path.join(directory, 'ca.pem');
  await writeFile(certificatePath, certificate, { mode: 0o600 });
  return {
    environment: toolEnvironment(connection, certificatePath),
    cleanup: () => rm(directory, { recursive: true, force: true })
  };
}

async function promptForPassphrase(prompt: string): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    throw new Error('A secure interactive terminal is required to enter the backup passphrase.');
  }
  process.stdout.write(prompt);
  return new Promise((resolve, reject) => {
    let value = '';
    const wasRaw = process.stdin.isRaw;
    const finish = (error?: Error) => {
      process.stdin.removeListener('data', onData);
      process.stdin.setRawMode(wasRaw ?? false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: Buffer | string) => {
      for (const character of chunk.toString()) {
        if (character === '\u0003') {
          value = '';
          finish(new Error('Passphrase entry cancelled.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
        } else if (character >= ' ' && character !== '\u007f') {
          value += character;
        }
      }
    };
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

function createPool(connection: DatabaseUrl): Pool {
  return createPostgresPool(connection.url.toString(), postgresPoolOptions());
}

function parseMajorVersion(value: string): number | undefined {
  return Number(value.match(/(?:PostgreSQL\) |^)(\d+)(?:\.|$)/)?.[1]);
}

async function ensureToolMatchesServer(
  name: 'pg_dump' | 'pg_restore',
  serverVersion: string,
  environment: NodeJS.ProcessEnv
): Promise<string> {
  const executable = getToolPath(name);
  const toolVersion = await runCapture(executable, ['--version'], environment);
  const toolMajor = parseMajorVersion(toolVersion);
  const serverMajor = parseMajorVersion(serverVersion);
  if (!toolMajor || !serverMajor || toolMajor !== serverMajor) {
    throw new Error(`${name} must match the PostgreSQL server major version (${serverVersion}; found ${toolVersion}).`);
  }
  return executable;
}

async function backupLocalDatabase(destination: string): Promise<void> {
  const backupConnection = parseDatabaseUrl(process.env.POSTGRES_BACKUP_URL, 'POSTGRES_BACKUP_URL');
  const runtimeConnection = parseDatabaseUrl(process.env.POSTGRES_RUNTIME_URL, 'POSTGRES_RUNTIME_URL');
  const migrationConnection = parseDatabaseUrl(process.env.POSTGRES_MIGRATION_URL, 'POSTGRES_MIGRATION_URL');
  assertSameServer(backupConnection, runtimeConnection, 'POSTGRES_BACKUP_URL must target the configured local PostgreSQL server.');
  assertSameServer(backupConnection, migrationConnection, 'POSTGRES_BACKUP_URL must target the configured migration server.');
  if (backupConnection.database !== runtimeConnection.database || backupConnection.database !== migrationConnection.database) {
    throw new Error('POSTGRES_BACKUP_URL, POSTGRES_RUNTIME_URL and POSTGRES_MIGRATION_URL must target the same database.');
  }
  if (new Set([backupConnection.user, runtimeConnection.user, migrationConnection.user]).size !== 3) {
    throw new Error('Backup, runtime and migration URLs must use separate PostgreSQL roles.');
  }

  const sslOptions = postgresPoolOptions();
  const pool = createPool(backupConnection);
  const toolConfig = await createToolEnvironment(backupConnection);
  try {
    const identity = await pool.query<{
      database: string;
      server_version: string;
      is_superuser: boolean;
      bypasses_rls: boolean;
    }>(`
      SELECT current_database() AS database,
             current_setting('server_version') AS server_version,
             role.rolsuper AS is_superuser,
             role.rolbypassrls AS bypasses_rls
      FROM pg_roles role
      WHERE role.rolname = current_user
    `);
    const database = identity.rows[0];
    if (!database || database.database !== backupConnection.database) {
      throw new Error('The configured backup role connected to an unexpected database.');
    }
    if (database.is_superuser || !database.bypasses_rls) {
      throw new Error('POSTGRES_BACKUP_URL must use the dedicated non-superuser backup role with BYPASSRLS.');
    }
    if (parseMajorVersion(database.server_version) !== 18) {
      throw new Error(`Local encrypted backups currently require PostgreSQL 18; found ${database.server_version}.`);
    }
    const migrations = await verifyPostgresMigrations(pool, migrationDirectory);
    const migrationHead = migrations.migrationIds[migrations.migrationIds.length - 1];
    if (!migrationHead) throw new Error('The database migration ledger is empty.');
    const pgDump = await ensureToolMatchesServer('pg_dump', database.server_version, toolConfig.environment);
    const passphrase = await promptForPassphrase('Backup passphrase (not saved): ');
    const confirmation = await promptForPassphrase('Confirm backup passphrase: ');
    if (passphrase !== confirmation) throw new Error('The backup passphrases did not match.');

    const manifest: LocalPostgresBackupManifest = {
      format: 'biasharaone-postgres-backup',
      formatVersion: 1,
      createdAt: new Date().toISOString(),
      sourceDatabase: database.database,
      postgresVersion: database.server_version,
      schema: sslOptions.searchPath,
      migrationCount: migrations.migrationCount,
      migrationHead
    };
    const child = spawn(pgDump, ['--no-password', '--format=custom'], {
      env: toolConfig.environment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (!child.stdout) throw new Error('pg_dump did not provide an archive stream.');
    const resultPromise = getProcessResult(child);
    try {
      await createEncryptedBackupArchive(child.stdout, destination, passphrase, manifest, async () => {
        requireSuccessfulProcess(await resultPromise, 'pg_dump');
      });
    } catch (error) {
      child.kill();
      await resultPromise.catch(() => undefined);
      throw error;
    }
    console.log(`Encrypted backup created: ${destination}`);
    console.log(`Database: ${database.database}; PostgreSQL: ${database.server_version}; migrations: ${migrations.migrationCount} (${migrationHead}).`);
  } finally {
    await pool.end();
    await toolConfig.cleanup();
  }
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function connectionForTarget(credentials: DatabaseUrl, target: DatabaseUrl): DatabaseUrl {
  const url = new URL(target.url);
  url.username = credentials.url.username;
  url.password = credentials.url.password;
  return parseDatabaseUrl(url.toString(), 'restore connection');
}

async function assertEmptyRestoreTarget(
  pool: Pool,
  target: DatabaseUrl,
  schemaName: string
): Promise<{ restoreRole: string }> {
  const result = await pool.query<{
    database: string;
    role: string;
    is_superuser: boolean;
    database_owned: boolean;
    schema_owned: boolean;
    schema_usage: boolean;
    schema_can_create: boolean;
    object_count: string;
  }>(`
    SELECT current_database() AS database,
           current_user AS role,
           role.rolsuper AS is_superuser,
           pg_get_userbyid(database_record.datdba) = current_user AS database_owned,
           pg_get_userbyid(schema_record.nspowner) = current_user AS schema_owned,
           has_schema_privilege(current_user, $1, 'USAGE') AS schema_usage,
           has_schema_privilege(current_user, $1, 'CREATE') AS schema_can_create,
           (
             SELECT count(*)::text
             FROM pg_class object
             JOIN pg_namespace schema ON schema.oid = object.relnamespace
             WHERE schema.nspname NOT IN ('pg_catalog', 'information_schema')
               AND object.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
           ) AS object_count
    FROM pg_roles role
    CROSS JOIN pg_database database_record
    CROSS JOIN pg_namespace schema_record
    WHERE role.rolname = current_user
      AND database_record.datname = current_database()
      AND schema_record.nspname = $1
  `, [schemaName]);
  const identity = result.rows[0];
  if (!identity || identity.database !== target.database) {
    throw new Error('The restore connection did not reach the configured target database.');
  }
  if (!identity.schema_usage || !identity.schema_can_create) {
    throw new Error(`The restore target must contain an empty "${schemaName}" schema that the restore role can create objects in.`);
  }
  validateRestoreTargetIdentity({
    database: identity.database,
    role: identity.role,
    isSuperuser: identity.is_superuser,
    databaseOwned: identity.database_owned,
    schemaOwned: identity.schema_owned,
    schemaCanCreate: identity.schema_can_create,
    objectCount: Number(identity.object_count)
  });
  return { restoreRole: identity.role };
}

async function assertInventoryReconciles(pool: Pool, schemaName: string): Promise<void> {
  const schema = quoteIdentifier(schemaName);
  const result = await pool.query<{ mismatch_count: string }>(`
    WITH movement_totals AS (
      SELECT business_id, branch_id, product_id, sum(quantity_delta) AS on_hand
      FROM ${schema}.stock_movements
      GROUP BY business_id, branch_id, product_id
    )
    SELECT count(*)::text AS mismatch_count
    FROM ${schema}.inventory_balances balance
    FULL OUTER JOIN movement_totals movement
      ON movement.business_id = balance.business_id
     AND movement.branch_id = balance.branch_id
     AND movement.product_id = balance.product_id
    WHERE balance.on_hand IS DISTINCT FROM movement.on_hand
  `);
  if (Number(result.rows[0]?.mismatch_count) !== 0) {
    throw new Error('Restored inventory balances do not reconcile to stock movements. Do not use this restored database until the discrepancy is reviewed.');
  }
}

async function restoreLocalDatabase(archivePath: string): Promise<void> {
  const restoreConnection = parseDatabaseUrl(process.env.POSTGRES_RESTORE_URL, 'POSTGRES_RESTORE_URL');
  const runtimeConnection = parseDatabaseUrl(process.env.POSTGRES_RUNTIME_URL, 'POSTGRES_RUNTIME_URL');
  const migrationConnection = parseDatabaseUrl(process.env.POSTGRES_MIGRATION_URL, 'POSTGRES_MIGRATION_URL');
  const backupConnection = parseDatabaseUrl(process.env.POSTGRES_BACKUP_URL, 'POSTGRES_BACKUP_URL');
  assertSameServer(restoreConnection, runtimeConnection, 'Restore, runtime and migration roles must be provisioned on the same local PostgreSQL server.');
  assertSameServer(restoreConnection, migrationConnection, 'Restore, runtime and migration roles must be provisioned on the same local PostgreSQL server.');
  assertSameServer(restoreConnection, backupConnection, 'Restore and backup roles must be provisioned on the same local PostgreSQL server.');
  if (new Set([restoreConnection.user, runtimeConnection.user, migrationConnection.user, backupConnection.user]).size !== 4) {
    throw new Error('Restore, backup, runtime and migration URLs must use separate PostgreSQL roles.');
  }

  const schemaName = postgresPoolOptions().searchPath;
  const passphrase = await promptForPassphrase('Backup passphrase (not saved): ');
  const manifest = await verifyEncryptedBackupArchive(archivePath, passphrase);
  validateRestoreAuthorization(
    restoreConnection.database,
    manifest.sourceDatabase,
    process.env.POSTGRES_RESTORE_AUTHORIZED_DATABASE
  );

  const targetPool = createPool(restoreConnection);
  try {
    await assertEmptyRestoreTarget(targetPool, restoreConnection, schemaName);
  } finally {
    await targetPool.end();
  }
  const pgRestoreToolConfig = await createToolEnvironment(restoreConnection);
  const restoreDirectory = await mkdtemp(path.join(tmpdir(), 'biasharaone-restore-'));
  try {
    const pgRestore = await ensureToolMatchesServer('pg_restore', manifest.postgresVersion, pgRestoreToolConfig.environment);
    const dumpPath = path.join(restoreDirectory, 'verified.dump');
    let repeatedManifest: LocalPostgresBackupManifest | undefined;
    const dump = await openVerifiedBackupDump(archivePath, passphrase, value => {
      repeatedManifest = value;
    });
    await pipeline(dump, createWriteStream(dumpPath, { flags: 'wx', mode: 0o600 }));
    if (JSON.stringify(repeatedManifest) !== JSON.stringify(manifest)) {
      throw new Error('The backup archive changed while it was being restored.');
    }

    const child = spawn(pgRestore, leastPrivilegePgRestoreArguments(
      restoreConnection.database,
      dumpPath
    ), {
      env: pgRestoreToolConfig.environment,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    });
    const processResult = getProcessResult(child);
    requireSuccessfulProcess(await processResult, 'pg_restore');
  } finally {
    try {
      await rm(restoreDirectory, { recursive: true, force: true });
    } finally {
      await pgRestoreToolConfig.cleanup();
    }
  }

  const restorePool = createPool(restoreConnection);

  const migratedTarget = connectionForTarget(migrationConnection, restoreConnection);
  const migrationPool = createPool(migratedTarget);
  const runtimeTarget = connectionForTarget(runtimeConnection, restoreConnection);
  const runtimePool = createPool(runtimeTarget);
  try {
    await configureRuntimeApplicationAccess(restorePool, migrationPool, runtimePool, schemaName);
    await verifyPostgresMigrations(migrationPool, migrationDirectory);
    await verifyPostgresRuntimeReadiness(runtimePool, {
      expectedDatabase: restoreConnection.database,
      migrationDirectory,
      schemaName
    });
    await assertInventoryReconciles(runtimePool, schemaName);
  } finally {
    await runtimePool.end();
    await migrationPool.end();
    await restorePool.end();
  }

  console.log(`Restore completed and verified in database "${restoreConnection.database}".`);
  console.log(`Source backup: ${manifest.createdAt}; PostgreSQL ${manifest.postgresVersion}; migrations ${manifest.migrationHead}.`);
  console.log('Update POSTGRES_RUNTIME_URL and POSTGRES_MIGRATION_URL to this target database only after reviewing the restore evidence.');
}

async function main(): Promise<void> {
  loadLocalPostgresEnvironment(import.meta.url);
  const [operation, filePath, ...extraArguments] = process.argv.slice(2);
  if (!filePath || extraArguments.length > 0 || !['backup', 'restore'].includes(operation ?? '')) {
    throw new Error(
      'Usage: npm run db:backup-local -w @biasharaone/api -- <new-archive-path>\n' +
      '   or: npm run db:restore-local -w @biasharaone/api -- <backup-archive-path>'
    );
  }
  const absolutePath = path.resolve(filePath);
  if (operation === 'backup') {
    await backupLocalDatabase(absolutePath);
  } else {
    await restoreLocalDatabase(absolutePath);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('Local PostgreSQL backup/restore failed.');
    console.error(error instanceof Error ? error.message : 'Unknown backup/restore error.');
    process.exitCode = 1;
  });
}
