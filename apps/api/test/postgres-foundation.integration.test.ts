import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import request from 'supertest';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { AuthenticationRequiredError, AuthorizationError, type AuthenticatedUser, type AuthService } from '../src/auth.js';
import { createApp, createRequireAuthentication, getAuthenticatedRequestContext } from '../src/app.js';
import { runPostgresMigrations, verifyPostgresMigrations } from '../src/database/migrate.js';
import { verifyPostgresRuntimeReadiness } from '../src/database/readiness.js';
import { createEncryptedBackupArchive, openVerifiedBackupDump, verifyEncryptedBackupArchive } from '../src/database/backup-archive.js';
import { withAuthenticatedPostgresBusinessTransaction } from '../src/database/postgres.js';
import type { InventoryRepository } from '../src/inventory.js';
import type { PartyRepository } from '../src/parties.js';
import type { ProductRepository } from '../src/products.js';
import { PostgresProductRepository } from '../src/postgres-product-repository.js';
import { PostgresAdministrationRepository } from '../src/postgres-administration-repository.js';
import { PostgresPartyRepository } from '../src/postgres-party-repository.js';
import { PostgresInventoryRepository } from '../src/postgres-inventory-repository.js';
import { PostgresSalesRepository } from '../src/postgres-sales-repository.js';
import { createPostgresRequestRepositoryFactory, withPostgresRepositoryUnitOfWork } from '../src/postgres-repositories.js';
import { PostgresAuthService } from '../src/postgres-auth-service.js';
import { PostgresCustomRoleRepository } from '../src/postgres-custom-role-repository.js';
import { CapturingEmailDeliveryProvider, UnavailableEmailDeliveryProvider } from '../src/email-delivery.js';
import { IdentityInvitationError } from '../src/identity-workflows.js';
import { PostgresIdentityWorkflowService } from '../src/postgres-identity-workflow-service.js';
import type { SalesRepository } from '../src/sales.js';
import { authenticateTrustedUser, isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from '../src/trusted-identity.js';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });

const recoveryTokenPrefix = 'password recovery token in BiasharaOne:';

function extractRecoveryToken(message: string): string | undefined {
  const prefixIndex = message.indexOf(recoveryTokenPrefix);
  if (prefixIndex === -1) return undefined;
  const tokenText = message.slice(prefixIndex + recoveryTokenPrefix.length);
  return tokenText.match(/^\s*([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/)?.[1];
}

describe('password recovery email token extraction', () => {
  it.each([
    `-${'a'.repeat(42)}`,
    `_${'b'.repeat(42)}`,
    'A'.repeat(43)
  ])('extracts a 43-character Base64URL token: %s', token => {
    expect(extractRecoveryToken(`${recoveryTokenPrefix} ${token}`)).toBe(token);
  });

  it('rejects a 43-character prefix of a longer token', () => {
    expect(extractRecoveryToken(`${recoveryTokenPrefix} ${'a'.repeat(43)}_`)).toBeUndefined();
  });

  it('requires the known email prefix and exactly 43 token characters', () => {
    expect(extractRecoveryToken(`unrelated ${'a'.repeat(43)}`)).toBeUndefined();
    expect(extractRecoveryToken(`${recoveryTokenPrefix} ${'a'.repeat(42)}`)).toBeUndefined();
  });
});

const integrationDescribe = process.env.POSTGRES_INTEGRATION_TESTS === '1' ? describe : describe.skip;

integrationDescribe('PostgreSQL 18 foundation integration', () => {
  const testSchema = `biasharaone_test_${randomUUID().replaceAll('-', '')}`;
  const migrationTestSchema = `biasharaone_migrations_${randomUUID().replaceAll('-', '')}`;
  const concurrentTestSchema = `biasharaone_concurrent_${randomUUID().replaceAll('-', '')}`;
  const backupTestSchema = `biasharaone_backup_${randomUUID().replaceAll('-', '')}`;
  const migrationDirectory = fileURLToPath(new URL('../migrations/', import.meta.url));
  let adminPool: Pool | undefined;
  let appPool: Pool | undefined;
  let migrationTestPool: Pool | undefined;
  let concurrentTestPool: Pool | undefined;
  let backupTestPool: Pool | undefined;
  let backupAppPool: Pool | undefined;
  const temporaryDirectories: string[] = [];

  const businessA = randomUUID();
  const businessB = randomUUID();
  const branchA1 = randomUUID();
  const branchA2 = randomUUID();
  const branchB1 = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();
  const identityA: AuthenticatedUser = {
    id: userA,
    businessId: businessA,
    fullName: 'User A',
    email: 'user-a@test.invalid',
    role: 'owner',
    branchIds: [branchA1, branchA2]
  };
  const identityB: AuthenticatedUser = {
    id: userB,
    businessId: businessB,
    fullName: 'User B',
    email: 'user-b@test.invalid',
    role: 'owner',
    branchIds: [branchB1]
  };
  let authenticatedUserA: VerifiedAuthenticatedUser;
  let authenticatedUserB: VerifiedAuthenticatedUser;

  beforeAll(async () => {
    authenticatedUserA = await verifyTestIdentity(identityA);
    authenticatedUserB = await verifyTestIdentity(identityB);
    if (!process.env.POSTGRES_TEST_ADMIN_URL) {
      throw new Error('POSTGRES_TEST_ADMIN_URL is required for setup and migration.');
    }
    if (!process.env.POSTGRES_TEST_URL) {
      throw new Error('POSTGRES_TEST_URL is required for restricted application assertions.');
    }

    adminPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_ADMIN_URL,
      options: `-c search_path=public`,
      max: 2
    });
    const adminClient = await adminPool.connect();
    try {
      await adminClient.query(`CREATE SCHEMA "${testSchema}"`);
      await adminClient.query(`CREATE SCHEMA "${migrationTestSchema}"`);
      await adminClient.query(`CREATE SCHEMA "${concurrentTestSchema}"`);
      await adminClient.query(`CREATE SCHEMA "${backupTestSchema}"`);
    } finally {
      adminClient.release();
    }

    adminPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_ADMIN_URL,
      options: `-c search_path=${testSchema}`,
      max: 2
    });
    migrationTestPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_ADMIN_URL,
      options: `-c search_path=${migrationTestSchema}`,
      max: 2
    });
    concurrentTestPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_ADMIN_URL,
      options: `-c search_path=${concurrentTestSchema}`,
      max: 2
    });
    backupTestPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_ADMIN_URL,
      options: `-c search_path=${backupTestSchema}`,
      max: 2
    });
    await runPostgresMigrations(adminPool, migrationDirectory);

    const setupClient = await adminPool.connect();
    try {
      await setupClient.query('BEGIN');
      await disableRls(setupClient, [
        'businesses', 'branches', 'users', 'user_branch_assignments', 'products', 'inventory_balances',
        'categories', 'audit_logs', 'sync_outbox', 'sync_inbox'
      ]);
      await insertTestIdentity(setupClient);
      await enableRls(setupClient, [
        'businesses', 'branches', 'users', 'user_branch_assignments', 'products', 'inventory_balances',
        'categories', 'audit_logs', 'sync_outbox', 'sync_inbox'
      ]);
      await setupClient.query('COMMIT');
    } catch (error) {
      await setupClient.query('ROLLBACK');
      throw error;
    } finally {
      setupClient.release();
    }

    await grantRestrictedAppAccess(adminPool, testSchema);
    appPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_URL,
      options: `-c search_path=${testSchema}`,
      max: 1
    });
    backupAppPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_URL,
      options: `-c search_path=${backupTestSchema}`,
      max: 1
    });
    const appSetup = await appPool.connect();
    try {
      const functionCheck = await appSetup.query<{
        exists: boolean;
        current_schema: string;
        search_path: string;
        result_type: string | null;
        function_config: string[] | null;
        can_execute: boolean;
        function_owner: string;
        public_execute: boolean;
        is_superuser: boolean;
        bypasses_rls: boolean;
        can_create_database: boolean;
        can_create_role: boolean;
      }>(`
        SELECT
          to_regprocedure($1) IS NOT NULL AS exists,
          current_schema() AS current_schema,
          current_setting('search_path') AS search_path,
          pg_get_function_result(p.oid) AS result_type,
          p.proconfig AS function_config,
          has_function_privilege(current_user, p.oid, 'EXECUTE') AS can_execute,
          pg_get_userbyid(p.proowner) AS function_owner,
          EXISTS (
            SELECT 1
            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) privilege
            WHERE privilege.grantee = 0 AND privilege.privilege_type = 'EXECUTE'
          ) AS public_execute,
          r.rolsuper AS is_superuser,
          r.rolbypassrls AS bypasses_rls,
          r.rolcreatedb AS can_create_database,
          r.rolcreaterole AS can_create_role
        FROM pg_proc p
        JOIN pg_roles r ON r.rolname = current_user
        WHERE p.oid = to_regprocedure($1)
      `, [`${testSchema}.set_biasharaone_context(text,text,text)`]);
      if (!functionCheck.rows[0]?.exists) {
        throw new Error(`Context function was not created in test schema ${testSchema}.`);
      }
      expect(functionCheck.rows[0]?.current_schema).toBe(testSchema);
      expect(functionCheck.rows[0]?.search_path.split(',').map(schema => schema.trim())).toContain(testSchema);
      expect(functionCheck.rows[0]?.result_type).toBe('void');
      expect(functionCheck.rows[0]?.function_config?.some(setting =>
        setting.includes(testSchema) && setting.includes('pg_catalog')
      )).toBe(true);
      expect(functionCheck.rows[0]?.can_execute).toBe(true);
      expect(functionCheck.rows[0]?.function_owner).toBe('biashara_test_admin');
      expect(functionCheck.rows[0]?.public_execute).toBe(false);
      expect(functionCheck.rows[0]?.is_superuser).toBe(false);
      expect(functionCheck.rows[0]?.bypasses_rls).toBe(false);
      expect(functionCheck.rows[0]?.can_create_database).toBe(false);
      expect(functionCheck.rows[0]?.can_create_role).toBe(false);
    } finally {
      appSetup.release();
    }
  }, 120_000);

  afterAll(async () => {
    try {
      if (appPool) await appPool.end();
      if (backupAppPool) await backupAppPool.end();
      if (migrationTestPool) await migrationTestPool.end();
      if (concurrentTestPool) await concurrentTestPool.end();
      if (backupTestPool) await backupTestPool.end();
      await Promise.all(temporaryDirectories.map(directory =>
        rm(directory, { recursive: true, force: true })
      ));
      if (adminPool) {
        const cleanup = new Pool({
          connectionString: process.env.POSTGRES_TEST_ADMIN_URL,
          options: '-c search_path=public',
          max: 2
        });
        const client = await cleanup.connect();
        try {
          await client.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`);
          await client.query(`DROP SCHEMA IF EXISTS "${migrationTestSchema}" CASCADE`);
          await client.query(`DROP SCHEMA IF EXISTS "${concurrentTestSchema}" CASCADE`);
          await client.query(`DROP SCHEMA IF EXISTS "${backupTestSchema}" CASCADE`);
        } finally {
          client.release();
          await cleanup.end();
        }
      }
    } finally {
      if (adminPool) await adminPool.end();
    }
  }, 120_000);

  it('verifies PostgreSQL identity and repeat migrations', async () => {
    const admin = adminPool;
    if (!admin) throw new Error('PostgreSQL admin pool was not initialized.');
    const identity = await admin.query<{
      version: string;
      database: string;
      port: number;
      is_superuser: boolean;
      bypasses_rls: boolean;
      current_schema: string;
      search_path: string;
    }>(`
      SELECT
        version() AS version,
        current_database() AS database,
        inet_server_port() AS port,
        r.rolsuper AS is_superuser,
        r.rolbypassrls AS bypasses_rls,
        current_schema() AS current_schema,
        current_setting('search_path') AS search_path
      FROM pg_roles r
      WHERE r.rolname = current_user
    `);
    expect(identity.rows[0]?.database).toBe('biashara_test');
    expect(identity.rows[0]?.port).toBe(55432);
    expect(identity.rows[0]?.is_superuser).toBe(false);
    expect(identity.rows[0]?.bypasses_rls).toBe(false);
    expect(identity.rows[0]?.version).toMatch(/PostgreSQL 18\.7/);
    expect(identity.rows[0]?.current_schema).toBe(testSchema);
    expect(identity.rows[0]?.search_path.split(',').map(schema => schema.trim())).toContain(testSchema);

    expect(await runPostgresMigrations(admin, migrationDirectory)).toEqual([]);
  }, 30_000);

  it('gates PostgreSQL startup on migration state, checksums and runtime role readiness', async () => {
    const admin = adminPool;
    const app = appPool;
    if (!admin || !app) throw new Error('PostgreSQL test pools were not initialized.');

    const verified = await verifyPostgresMigrations(admin, migrationDirectory);
    expect(verified.migrationCount).toBe(31);
    expect(verified.appliedCount).toBe(31);

    const readiness = await verifyPostgresRuntimeReadiness(
      app,
      {
        expectedDatabase: 'biashara_test',
        migrationDirectory,
        schemaName: testSchema
      }
    );
    expect(readiness.database).toBe('biashara_test');
    expect(readiness.role).toBe('biashara_test_app');
    expect(readiness.migrationCount).toBe(31);

    const uninitializedSchema = `biasharaone_missing_${randomUUID().replaceAll('-', '')}`;
    await expect(verifyPostgresRuntimeReadiness(
      app,
      {
        expectedDatabase: 'biashara_test',
        migrationDirectory,
        schemaName: uninitializedSchema
      }
    )).rejects.toThrow(
      `Configured PostgreSQL schema "${uninitializedSchema}" is not initialized with the BiasharaOne migration ledger and verification function.`
    );

    const directory = await mkdtemp(join(tmpdir(), 'biasharaone-startup-checksum-'));
    temporaryDirectories.push(directory);
    const files = await readdir(migrationDirectory);
    for (const file of files.filter(file => file.endsWith('.sql')).sort()) {
      const contents = await readFile(join(migrationDirectory, file), 'utf8');
      await writeFile(
        join(directory, file),
        file.startsWith('0023_') ? `${contents}\n-- startup checksum mismatch probe\n` : contents
      );
    }
    await expect(verifyPostgresMigrations(admin, directory)).rejects.toThrow(
      'PostgreSQL migration 0023_postgres_custom_role_administration has a checksum mismatch.'
    );
  }, 30_000);

  it('rolls back failed migrations, retries safely, and detects checksum changes', async () => {
    const pool = migrationTestPool;
    if (!pool) throw new Error('Migration test pool was not initialized.');
    const directory = await mkdtemp(join(tmpdir(), 'biasharaone-migration-retry-'));
    temporaryDirectories.push(directory);
    const baselinePath = join(directory, '0001_create_baseline.sql');
    const recoveryPath = join(directory, '0002_recovery_probe.sql');
    await writeFile(baselinePath, 'CREATE TABLE migration_baseline (id integer PRIMARY KEY);');
    await writeFile(
      recoveryPath,
      'CREATE TABLE migration_failure_probe (id integer PRIMARY KEY); SELECT 1 / 0;'
    );

    await expect(runPostgresMigrations(pool, directory)).rejects.toThrow(
      'PostgreSQL migration 0002_recovery_probe failed.'
    );
    const rollbackCheck = await pool.query<{ table_exists: string | null; applied_count: number }>(`
      SELECT
        to_regclass('migration_failure_probe') AS table_exists,
        (SELECT count(*)::integer FROM _biasharaone_schema_migrations) AS applied_count
    `);
    expect(rollbackCheck.rows[0]).toEqual({ table_exists: null, applied_count: 1 });

    await writeFile(
      recoveryPath,
      'CREATE TABLE migration_recovery_probe (id integer PRIMARY KEY);'
    );
    expect(await runPostgresMigrations(pool, directory)).toEqual(['0002_recovery_probe']);
    expect(await runPostgresMigrations(pool, directory)).toEqual([]);

    await writeFile(
      baselinePath,
      'CREATE TABLE migration_baseline (id integer PRIMARY KEY, changed boolean NOT NULL DEFAULT false);'
    );
    await expect(runPostgresMigrations(pool, directory)).rejects.toThrow(
      'Applied PostgreSQL migration 0001_create_baseline has been modified.'
    );
  }, 30_000);

  it('serializes concurrent migration runners with the advisory lock', async () => {
    const pool = concurrentTestPool;
    if (!pool) throw new Error('Concurrent migration test pool was not initialized.');
    const directory = await mkdtemp(join(tmpdir(), 'biasharaone-migration-concurrent-'));
    temporaryDirectories.push(directory);
    await writeFile(
      join(directory, '0001_concurrent_probe.sql'),
      'CREATE TABLE concurrent_migration_probe (id integer PRIMARY KEY); SELECT pg_sleep(0.5);'
    );

    const results = await Promise.all([
      runPostgresMigrations(pool, directory),
      runPostgresMigrations(pool, directory)
    ]);
    expect(results.flat()).toEqual(['0001_concurrent_probe']);
    expect(results.filter(result => result.length === 0)).toHaveLength(1);
    const ledger = await pool.query<{ migration_count: number; table_exists: string | null }>(`
      SELECT
        (SELECT count(*)::integer FROM _biasharaone_schema_migrations) AS migration_count,
        to_regclass('concurrent_migration_probe') AS table_exists
    `);
    expect(ledger.rows[0]).toEqual({
      migration_count: 1,
      table_exists: 'concurrent_migration_probe'
    });
  }, 30_000);

  it('backs up and restores an isolated tenant schema with RLS and grants intact', async () => {
    const admin = backupTestPool;
    const app = backupAppPool;
    if (!admin || !app) throw new Error('Backup test pools were not initialized.');
    if (!process.env.POSTGRES_TEST_ADMIN_URL) {
      throw new Error('POSTGRES_TEST_ADMIN_URL is required for the isolated restore test.');
    }

    await runPostgresMigrations(admin, migrationDirectory);
    const seed = await admin.connect();
    try {
      await seed.query('BEGIN');
      await disableRls(seed, [
        'businesses', 'branches', 'users', 'user_branch_assignments', 'products', 'inventory_balances'
      ]);
      await seed.query('INSERT INTO businesses (id, name) VALUES ($1, $2)', [businessA, 'Backup Test Business']);
      await seed.query(
        'INSERT INTO branches (id, business_id, name, code) VALUES ($1, $2, $3, $4)',
        [branchA1, businessA, 'Backup Test Branch', 'BACKUP']
      );
      await seed.query(
        `INSERT INTO users (id, business_id, full_name, email, role, password_hash)
         VALUES ($1, $2, 'Backup User', 'backup@test.invalid', 'owner', 'test-only')`,
        [userA, businessA]
      );
      await seed.query(
        'INSERT INTO user_branch_assignments (business_id, user_id, branch_id) VALUES ($1, $2, $3)',
        [businessA, userA, branchA1]
      );
      await seed.query(
        'INSERT INTO products (id, business_id, name, price_minor, currency) VALUES ($1, $2, $3, 100, $4)',
        [productA, businessA, 'Backup Test Product', 'KES']
      );
      await seed.query(
        'INSERT INTO inventory_balances (business_id, branch_id, product_id, on_hand) VALUES ($1, $2, $3, 5)',
        [businessA, branchA1, productA]
      );
      await enableRls(seed, [
        'businesses', 'branches', 'users', 'user_branch_assignments', 'products', 'inventory_balances'
      ]);
      await seed.query('COMMIT');
    } catch (error) {
      await seed.query('ROLLBACK');
      throw error;
    } finally {
      seed.release();
    }
    await grantRestrictedAppAccess(admin, backupTestSchema);

    const metadata = async () => {
      const result = await admin.query<{
        index_count: number;
        constraint_count: number;
        policy_count: number;
        rls_table_count: number;
        migration_count: number;
      }>(`
        SELECT
          (SELECT count(*)::integer
           FROM pg_index i
           JOIN pg_class t ON t.oid = i.indrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = $1) AS index_count,
          (SELECT count(*)::integer
           FROM pg_constraint con
           JOIN pg_class t ON t.oid = con.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = $1) AS constraint_count,
          (SELECT count(*)::integer
           FROM pg_policy p
           JOIN pg_class t ON t.oid = p.polrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = $1) AS policy_count,
          (SELECT count(*)::integer
           FROM pg_class t
           JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = $1 AND t.relkind = 'r'
             AND t.relname <> '_biasharaone_schema_migrations'
             AND t.relrowsecurity AND t.relforcerowsecurity) AS rls_table_count,
          (SELECT count(*)::integer FROM _biasharaone_schema_migrations) AS migration_count
      `, [backupTestSchema]);
      return result.rows[0];
    };
    const before = await metadata();

    const directory = await mkdtemp(join(tmpdir(), 'biasharaone-backup-restore-'));
    temporaryDirectories.push(directory);
    const archivePath = join(directory, 'tenant-schema.b1pg');
    const connectionUrl = new URL(process.env.POSTGRES_TEST_ADMIN_URL);
    const pgEnvironment: NodeJS.ProcessEnv = {
      ...process.env,
      PGHOST: connectionUrl.hostname,
      PGPORT: connectionUrl.port || '5432',
      PGUSER: decodeURIComponent(connectionUrl.username),
      PGPASSWORD: decodeURIComponent(connectionUrl.password),
      PGDATABASE: decodeURIComponent(connectionUrl.pathname.slice(1)),
      PGOPTIONS: `-c app.business_id=${businessA} -c app.branch_id=${branchA1} -c app.user_id=${userA}`
    };
    const sslmode = connectionUrl.searchParams.get('sslmode');
    if (sslmode) pgEnvironment.PGSSLMODE = sslmode;
    const pgDump = findPostgresTool('pg_dump');
    const pgRestore = findPostgresTool('pg_restore');
    const dumpVersion = await runPostgresTool(pgDump, ['--version'], pgEnvironment);
    expect(dumpVersion.stdout).toMatch(/pg_dump \(PostgreSQL\) 18\./);

    const migrationState = await verifyPostgresMigrations(admin, migrationDirectory);
    const serverVersion = await admin.query<{ server_version: string }>('SELECT current_setting(\'server_version\') AS server_version');
    const backupManifest = {
      format: 'biasharaone-postgres-backup' as const,
      formatVersion: 1 as const,
      createdAt: new Date().toISOString(),
      sourceDatabase: pgEnvironment.PGDATABASE!,
      postgresVersion: serverVersion.rows[0]?.server_version ?? '',
      schema: backupTestSchema,
      migrationCount: migrationState.migrationCount,
      migrationHead: migrationState.migrationIds[migrationState.migrationIds.length - 1] ?? ''
    };
    const dumpProcess = spawn(pgDump, [
      '--no-password',
      '--format=custom',
      '--schema',
      backupTestSchema,
      '--enable-row-security'
    ], { env: pgEnvironment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (!dumpProcess.stdout) throw new Error('pg_dump did not provide an archive stream.');
    const dumpResult = waitForPostgresTool(dumpProcess);
    await createEncryptedBackupArchive(
      dumpProcess.stdout,
      archivePath,
      'synthetic-integration-backup-passphrase',
      backupManifest,
      async () => assertPostgresToolSucceeded(await dumpResult, 'pg_dump')
    );
    await expect(verifyEncryptedBackupArchive(
      archivePath,
      'synthetic-integration-backup-passphrase'
    )).resolves.toEqual(backupManifest);

    const restoredArchivePath = join(directory, 'verified.dump');
    let restoredManifest: Awaited<ReturnType<typeof verifyEncryptedBackupArchive>> | undefined;
    await pipeline(
      await openVerifiedBackupDump(
        archivePath,
        'synthetic-integration-backup-passphrase',
        value => { restoredManifest = value; }
      ),
      createWriteStream(restoredArchivePath, { flags: 'wx', mode: 0o600 })
    );
    expect(restoredManifest).toEqual(backupManifest);

    const restoreProcess = spawn(pgRestore, [
      '--no-password',
      '--clean',
      '--if-exists',
      '--exit-on-error',
      '--single-transaction',
      '--dbname',
      pgEnvironment.PGDATABASE!,
      restoredArchivePath
    ], { env: pgEnvironment, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const restoreResult = waitForPostgresTool(restoreProcess);
    assertPostgresToolSucceeded(await restoreResult, 'pg_restore');

    expect(await metadata()).toEqual(before);
    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const restored = await client.query<{ business_id: string; branch_id: string; product_id: string; on_hand: string }>(`
        SELECT b.id AS business_id, i.branch_id, i.product_id, i.on_hand
        FROM businesses b
        JOIN inventory_balances i ON i.business_id = b.id
      `);
      expect(restored.rows).toEqual([{
        business_id: businessA,
        branch_id: branchA1,
        product_id: productA,
        on_hand: '5.000'
      }]);
    }, { schemaName: backupTestSchema });
    const acl = await admin.query<{ can_select: boolean; ledger_select: boolean }>(`
      SELECT
        has_table_privilege('biashara_test_app', $1, 'SELECT') AS can_select,
        has_table_privilege('biashara_test_app', $2, 'SELECT') AS ledger_select
    `, [`${backupTestSchema}.businesses`, `${backupTestSchema}._biasharaone_schema_migrations`]);
    expect(acl.rows[0]).toEqual({ can_select: true, ledger_select: false });
  }, 90_000);

  it('enables and forces one all-command RLS policy on every application table', async () => {
    const admin = adminPool;
    if (!admin) throw new Error('PostgreSQL admin pool was not initialized.');
    const result = await admin.query<{
      table_name: string;
      rls_enabled: boolean;
      rls_forced: boolean;
      policy_count: number;
      all_commands: boolean;
    }>(`
      SELECT
        c.relname AS table_name,
        c.relrowsecurity AS rls_enabled,
        c.relforcerowsecurity AS rls_forced,
        count(p.oid)::integer AS policy_count,
        COALESCE(bool_and(p.polcmd = '*'), false) AS all_commands
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = $1
        AND c.relkind = 'r'
        AND c.relname <> '_biasharaone_schema_migrations'
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
      ORDER BY c.relname
    `, [testSchema]);

    expect(result.rows).toHaveLength(68);
    for (const table of result.rows) {
      expect(table.rls_enabled, `${table.table_name} RLS enabled`).toBe(true);
      expect(table.rls_forced, `${table.table_name} RLS forced`).toBe(true);
      expect(table.policy_count, `${table.table_name} policy count`).toBe(1);
      expect(table.all_commands, `${table.table_name} ALL policy`).toBe(true);
    }

    for (const tableName of ['categories', 'audit_logs', 'sync_outbox', 'sync_inbox']) {
      expect(result.rows.find(table => table.table_name === tableName)?.policy_count).toBe(1);
    }
  });

  it('blocks missing, invalid and cross-business tenant access', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const missing = await app.query('SELECT id FROM businesses');
    expect(missing.rowCount).toBe(0);
    const missingBranch = await app.query('SELECT branch_id FROM inventory_balances');
    expect(missingBranch.rowCount).toBe(0);

    const invalidIdentity = await verifyTestIdentity({
      id: randomUUID(),
      businessId: randomUUID(),
      fullName: 'Invalid User',
      email: 'invalid@test.invalid',
      role: 'owner',
      branchIds: [randomUUID()]
    });
    await expect(withAuthenticatedPostgresBusinessTransaction(
      app,
      invalidIdentity,
      invalidIdentity.branchIds[0]!,
      async () => undefined,
      { schemaName: testSchema }
    )).rejects.toMatchObject({ code: 'P0001' });
    const invalidContext = await app.query<{ id: string }>('SELECT id FROM businesses');
    expect(invalidContext.rowCount).toBe(0);
    expect(isVerifiedAuthenticatedUser(identityA)).toBe(false);
    await expect(withAuthenticatedPostgresBusinessTransaction(
      app,
      identityA as unknown as VerifiedAuthenticatedUser,
      branchA1,
      async () => undefined,
      { schemaName: testSchema }
    )).rejects.toThrow('A verified user with access to the selected branch is required.');
    await expect(withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query('/* outer comment /* nested comment */ */ COMMIT'),
      { schemaName: testSchema }
    )).rejects.toThrow('Tenant transaction callbacks cannot control transaction or session state.');
    const quotedSemicolon = await withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query<{ value: string }>("SELECT '; not a separator' AS value"),
      { schemaName: testSchema }
    );
    expect(quotedSemicolon.rows).toEqual([{ value: '; not a separator' }]);
    await expect(withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query('SELECT 1; COMMIT'),
      { schemaName: testSchema }
    )).rejects.toThrow('Tenant transaction callbacks may issue only one SQL statement.');

    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const ownRows = await client.query('SELECT id FROM businesses');
      expect(ownRows.rows).toEqual([{ id: businessA }]);

      const crossRows = await client.query('SELECT id FROM businesses WHERE id = $1', [businessB]);
      expect(crossRows.rowCount).toBe(0);
    }, { schemaName: testSchema });
    await expect(withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchB1,
      async () => undefined,
      { schemaName: testSchema }
    )).rejects.toThrow('A verified user with access to the selected branch is required.');
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query(
        'INSERT INTO inventory_balances (business_id, branch_id, product_id, on_hand) VALUES ($1, $2, $3, 1)',
        [businessB, branchB1, productB]
      ),
      { schemaName: testSchema }
    ));
    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const crossUpdate = await client.query(
        'UPDATE inventory_balances SET on_hand = on_hand + 1 WHERE business_id = $1',
        [businessB]
      );
      expect(crossUpdate.rowCount).toBe(0);

    }, { schemaName: testSchema });
  }, 30_000);

  it('uses only middleware-verified identity and branch context for PostgreSQL requests', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');

    const users = new Map<string, AuthenticatedUser>([
      ['session-a', identityA],
      ['session-b', identityB]
    ]);
    const auth = { authenticate: async (token: string) => users.get(token) ?? null };
    const probe = express();
    probe.use(express.json());
    probe.post('/tenant-read', createRequireAuthentication(auth), async (req, res, next) => {
      try {
        const { user, branchId } = getAuthenticatedRequestContext(req, res);
        const result = await withAuthenticatedPostgresBusinessTransaction(
          app,
          user,
          branchId,
          async client => {
            const rows = await client.query<{ business_id: string }>(
              'SELECT business_id FROM products ORDER BY business_id'
            );
            const context = await client.query<{
              business_id: string;
              branch_id: string;
              user_id: string;
            }>(`
              SELECT current_setting('app.business_id') AS business_id,
                     current_setting('app.branch_id') AS branch_id,
                     current_setting('app.user_id') AS user_id
            `);
            return { rows: rows.rows, context: context.rows[0] };
          },
          { schemaName: testSchema }
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    });
    probe.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (error instanceof AuthenticationRequiredError) {
        res.status(401).json({ error: 'unauthenticated' });
      } else if (error instanceof AuthorizationError) {
        res.status(403).json({ error: 'forbidden' });
      } else {
        res.status(500).json({ error: 'internal_error' });
      }
    });

    await request(probe).post('/tenant-read').send({
      businessId: businessB,
      branchId: branchB1,
      userId: userB
    }).expect(401);
    await request(probe).post('/tenant-read')
      .set('Authorization', 'Bearer expired-or-invalid')
      .send({})
      .expect(401);

    const spoofed = await request(probe).post('/tenant-read')
      .set('Authorization', 'Bearer session-a')
      .set('X-Business-Id', businessB)
      .set('X-Branch-Id', branchA1)
      .send({
        businessId: businessB,
        branchId: branchB1,
        userId: userB,
        role: 'owner'
      })
      .expect(200);
    expect(spoofed.body.context).toEqual({
      business_id: businessA,
      branch_id: branchA1,
      user_id: userA
    });
    expect(spoofed.body.rows).toHaveLength(1);
    expect(spoofed.body.rows.every((row: { business_id: string }) => row.business_id === businessA)).toBe(true);

    await request(probe).post('/tenant-read')
      .set('Authorization', 'Bearer session-a')
      .set('X-Branch-Id', branchB1)
      .send({})
      .expect(403);

    users.set('session-a', { ...identityA, branchIds: [branchA1] });
    await request(probe).post('/tenant-read')
      .set('Authorization', 'Bearer session-a')
      .set('X-Branch-Id', branchA2)
      .send({})
      .expect(403);

    const secondTenant = await request(probe).post('/tenant-read')
      .set('Authorization', 'Bearer session-b')
      .set('X-Branch-Id', branchB1)
      .send({})
      .expect(200);
    expect(secondTenant.body.context).toEqual({
      business_id: businessB,
      branch_id: branchB1,
      user_id: userB
    });
    expect(secondTenant.body.rows).toEqual([{ business_id: businessB }]);
    expect(isVerifiedAuthenticatedUser(identityA)).toBe(false);
  }, 30_000);

  it('creates authenticated request repositories and shares one isolated transaction across repositories', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const connectionString = process.env.POSTGRES_TEST_URL;
    if (!connectionString) throw new Error('POSTGRES_TEST_URL is required for request isolation assertions.');
    const concurrentRequestPool = new Pool({
      connectionString,
      options: `-c search_path=${testSchema}`,
      max: 4
    });
    const repositoriesForRequest = createPostgresRequestRepositoryFactory(concurrentRequestPool, testSchema);
    const branchUserId = randomUUID();
    const branchUserEmail = `branch-user-${randomUUID()}@test.invalid`;
    const admin = adminPool;
    if (!admin) throw new Error('PostgreSQL admin pool was not initialized.');
    await admin.query(`
      INSERT INTO users (id, business_id, full_name, email, role, password_hash, active)
      VALUES ($1, $2, 'Second Branch User', $3, 'inventory_officer', 'not-used-by-this-test', true)
    `, [branchUserId, businessA, branchUserEmail]);
    await admin.query(`
      INSERT INTO user_branch_assignments (business_id, user_id, branch_id)
      VALUES ($1, $2, $3)
    `, [businessA, branchUserId, branchA2]);
    const branchUser: AuthenticatedUser = {
      ...identityA,
      id: branchUserId,
      fullName: 'Second Branch User',
      email: branchUserEmail,
      role: 'inventory_officer',
      branchIds: [branchA2]
    };
    const scopedProduct = await new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema)
      .create(businessA, {
        name: `Request scoped branch stock ${randomUUID().slice(0, 6)}`,
        priceMinor: 125,
        currency: 'KES'
      });
    for (const [branchId, quantityDelta] of [[branchA1, 3], [branchA2, 8]] as const) {
      await new PostgresInventoryRepository(app, authenticatedUserA, branchId, testSchema).adjust({
        businessId: businessA,
        branchId,
        actorId: userA,
        productId: scopedProduct.id,
        quantityDelta,
        reason: 'Request-scope integration fixture',
        idempotencyKey: `request-scope-${branchId}-${randomUUID()}`
      });
    }
    const users = new Map<string, AuthenticatedUser>([
      ['session-a', identityA],
      ['session-a-branch', branchUser],
      ['session-b', identityB]
    ]);
    const probe = express();
    probe.get('/products', createRequireAuthentication(
      { authenticate: async token => users.get(token) ?? null },
      repositoriesForRequest
    ), async (_req, res, next) => {
      try {
        const repositories = res.locals.repositories as ReturnType<typeof repositoriesForRequest>;
        const products = await repositories.products.list((res.locals.user as AuthenticatedUser).businessId);
        const branchId = res.locals.branchId as string;
        const balances = await repositories.inventory.listBalances(
          (res.locals.user as AuthenticatedUser).businessId,
          branchId
        );
        res.json({
          businessIds: products.map(product => product.businessId),
          userId: (res.locals.user as AuthenticatedUser).id,
          branchId,
          scopedStock: balances.find(balance => balance.productId === scopedProduct.id)?.onHand ?? 0
        });
      } catch (error) {
        next(error);
      }
    });
    probe.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error instanceof AuthorizationError ? 403 : 500).json({ error: 'request_failed' });
    });

    try {
      const [tenantA1, tenantA2, tenantB] = await Promise.all([
        request(probe).get('/products').set('Authorization', 'Bearer session-a').set('X-Branch-Id', branchA1).expect(200),
        request(probe).get('/products').set('Authorization', 'Bearer session-a-branch').set('X-Branch-Id', branchA2).expect(200),
        request(probe).get('/products').set('Authorization', 'Bearer session-b').set('X-Branch-Id', branchB1).expect(200)
      ]);
      expect(tenantA1.body.businessIds.every((id: string) => id === businessA)).toBe(true);
      expect(tenantA2.body.businessIds.every((id: string) => id === businessA)).toBe(true);
      expect(tenantB.body.businessIds.every((id: string) => id === businessB)).toBe(true);
      expect(tenantA1.body).toMatchObject({ userId: userA, branchId: branchA1, scopedStock: 3 });
      expect(tenantA2.body).toMatchObject({ userId: branchUserId, branchId: branchA2, scopedStock: 8 });
      expect(tenantB.body).toMatchObject({ branchId: branchB1, scopedStock: 0 });
    } finally {
      await concurrentRequestPool.end();
    }

    let rolledBackProductId: string | undefined;
    await expect(withPostgresRepositoryUnitOfWork(
      app,
      authenticatedUserA,
      branchA1,
      async repositories => {
        const created = await repositories.products.create(businessA, {
          name: 'Rolled-back unit-of-work product',
          sku: `UOW-${randomUUID()}`,
          priceMinor: 125,
          currency: 'KES'
        });
        rolledBackProductId = created.id;
        await repositories.parties.list(businessA, 'supplier');
        expect(app.waitingCount).toBe(0);
        throw new Error('force unit-of-work rollback');
      },
      testSchema
    )).rejects.toThrow('force unit-of-work rollback');

    if (!rolledBackProductId) throw new Error('The rollback test did not create its product.');
    const productRepository = new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema);
    await expect(productRepository.getById(businessA, rolledBackProductId)).resolves.toBeNull();
    let completedProductRepository: ProductRepository | undefined;
    await withPostgresRepositoryUnitOfWork(
      app,
      authenticatedUserA,
      branchA1,
      async repositories => {
        completedProductRepository = repositories.products;
        await repositories.products.list(businessA);
      },
      testSchema
    );
    if (!completedProductRepository) throw new Error('The completed unit-of-work repository was not captured.');
    await expect(completedProductRepository.list(businessA)).rejects.toThrow(
      'The PostgreSQL transaction client is no longer active.'
    );
    const releasedContext = await app.query<{ user_id: string | null; business_id: string | null; branch_id: string | null }>(`
      SELECT current_setting('app.user_id', true) AS user_id,
             current_setting('app.business_id', true) AS business_id,
             current_setting('app.branch_id', true) AS branch_id
    `);
    expect(Object.values(releasedContext.rows[0] ?? {}).every(value => value === null || value === '')).toBe(true);
  }, 30_000);

  it('authorizes branch and member administration through restricted PostgreSQL APIs', async () => {
    const app = appPool;
    const admin = adminPool;
    if (!app || !admin) throw new Error('PostgreSQL test pools were not initialized.');
    const cashierId = randomUUID();
    const cashierEmail = `cashier-${randomUUID()}@test.invalid`;
    await admin.query(`
      INSERT INTO users (id, business_id, full_name, email, role, password_hash, active)
      VALUES ($1, $2, 'Administration Test Cashier', $3, 'cashier', 'not-used-by-this-test', true)
    `, [cashierId, businessA, cashierEmail]);
    await admin.query(`
      INSERT INTO user_branch_assignments (business_id, user_id, branch_id)
      VALUES ($1, $2, $3)
    `, [businessA, cashierId, branchA1]);

    const cashier: AuthenticatedUser = {
      ...identityA,
      id: cashierId,
      email: cashierEmail,
      fullName: 'Administration Test Cashier',
      role: 'cashier',
      branchIds: [branchA1]
    };
    const usersByToken = new Map<string, AuthenticatedUser>([
      ['owner', identityA],
      ['cashier', cashier]
    ]);
    const auth: AuthService = {
      async isSetupRequired() { return false; },
      async setupOwner() { throw new Error('Setup is not part of this test.'); },
      async registerBusiness() { throw new Error('Registration is not part of this test.'); },
      async login() { throw new Error('Login is not part of this test.'); },
      async authenticate(token) { return usersByToken.get(token) ?? null; },
      async logout() {}
    };
    const repositoriesForRequest = createPostgresRequestRepositoryFactory(app, testSchema);
    const identityWorkflows = new PostgresIdentityWorkflowService(
      app,
      new CapturingEmailDeliveryProvider(),
      { schemaName: testSchema, rateLimitSecret: 'integration-route-secret-long-enough' }
    );
    const api = createApp({
      auth,
      identityWorkflows,
      products: new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema),
      parties: new PostgresPartyRepository(app, authenticatedUserA, branchA1, testSchema),
      inventory: new PostgresInventoryRepository(app, authenticatedUserA, branchA1, testSchema),
      sales: new PostgresSalesRepository(app, authenticatedUserA, branchA1, testSchema),
      postgresRepositoriesForRequest: repositoriesForRequest,
      databaseStatus: () => 'connected'
    });

    const branches = await request(api).get('/api/v1/admin/branches')
      .set('Authorization', 'Bearer owner')
      .expect(200);
    expect(branches.body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: branchA1, status: 'active' }),
      expect.objectContaining({ id: branchA2, status: 'active' })
    ]));
    await request(api).get('/api/v1/admin/branches')
      .set('Authorization', 'Bearer cashier')
      .expect(403);

    const branchResponse = await request(api).post('/api/v1/admin/branches')
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ name: 'Administration Test Branch', code: `ADM-${randomUUID().slice(0, 6)}` })
      .expect(201);
    const newBranchId = branchResponse.body.data.id as string;
    expect(branchResponse.body.data.status).toBe('active');

    const memberPassword = 'a-strong-member-password';
    const memberResponse = await request(api).post('/api/v1/admin/members')
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        fullName: 'Administration Test Member',
        email: `member-${randomUUID()}@test.invalid`,
        password: memberPassword,
        role: 'inventory_officer',
        branchIds: [branchA1, newBranchId]
      })
      .expect(201);
    const memberId = memberResponse.body.data.id as string;
    expect(memberResponse.body.data).toMatchObject({
      fullName: 'Administration Test Member',
      role: 'inventory_officer',
      branchIds: [branchA1, newBranchId]
    });
    expect(memberResponse.body.data.passwordHash).toBeUndefined();
    const memberLogin = await new PostgresAuthService(app, testSchema).login({
      email: memberResponse.body.data.email,
      password: memberPassword
    });
    expect(memberLogin.user).toMatchObject({
      id: memberId,
      role: 'inventory_officer',
      branchIds: [branchA1, newBranchId].sort()
    });
    await new PostgresAuthService(app, testSchema).logout(memberLogin.token);

    const branchDetails = branchResponse.body.data;
    const inactiveBranch = await request(api).put(`/api/v1/admin/branches/${newBranchId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        name: branchDetails.name,
        code: branchDetails.code,
        timezone: branchDetails.timezone,
        status: 'inactive'
      })
      .expect(200);
    expect(inactiveBranch.body.data.status).toBe('inactive');
    await request(api).put(`/api/v1/admin/branches/${newBranchId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        name: branchDetails.name,
        code: branchDetails.code,
        timezone: branchDetails.timezone,
        status: 'active'
      })
      .expect(200);

    const updatedMember = await request(api).put(`/api/v1/admin/members/${memberId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ role: 'auditor', active: true, branchIds: [branchA1, branchA2] })
      .expect(200);
    expect(updatedMember.body.data).toMatchObject({ role: 'auditor', branchIds: [branchA1, branchA2] });

    const customRole = await request(api).post('/api/v1/admin/roles')
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        name: 'Restricted inventory',
        description: 'Inventory access limited to one branch',
        permissions: ['inventory:manage', 'catalogue:read']
      })
      .expect(201);
    const roleId = customRole.body.data.id as string;
    const invitationEmail = `route-invite-${randomUUID()}@test.invalid`;
    const assignableRoles = await request(api).get('/api/v1/invitations/roles')
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .expect(200);
    expect(assignableRoles.body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: roleId, name: 'Restricted inventory' })
    ]));
    await request(api).get('/api/v1/invitations/roles')
      .set('Authorization', 'Bearer cashier')
      .set('X-Branch-Id', branchA1)
      .expect(403);
    const invitation = await request(api).post('/api/v1/invitations')
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ email: invitationEmail, fullName: 'Route Invited Member', roleId, branchIds: [branchA1] })
      .expect(201);
    expect(invitation.body.data.invitation).toMatchObject({
      email: invitationEmail,
      roleId,
      branchIds: [branchA1],
      status: 'pending'
    });
    expect(invitation.body.data.previewToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await request(api).post('/api/v1/invitations/accept')
      .send({ token: invitation.body.data.previewToken, password: 'a-route-invitation-password' })
      .expect(201)
      .expect(response => {
        expect(response.body.data.user).toMatchObject({
          email: invitationEmail,
          fullName: 'Route Invited Member',
          branchIds: [branchA1]
        });
        expect(response.body.data.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      });
    const assignedRole = await request(api).put(`/api/v1/admin/members/${memberId}/role`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ roleId, branchIds: [branchA1] })
      .expect(200);
    expect(assignedRole.body.data).toMatchObject({
      roleId,
      roleName: 'Restricted inventory',
      roleActive: true,
      branchIds: [branchA1]
    });
    await request(api).get(`/api/v1/admin/members/${memberId}/role`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .expect(200, { data: assignedRole.body.data });
    await request(api).put(`/api/v1/admin/members/${memberId}/role`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ roleId, branchIds: [branchB1] })
      .expect(400);
    await request(api).put(`/api/v1/admin/members/${userA}/role`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ roleId, branchIds: [branchA1] })
      .expect(403);
    await request(api).put(`/api/v1/admin/members/${memberId}/role`)
      .set('Authorization', 'Bearer cashier')
      .set('X-Branch-Id', branchA1)
      .send({ roleId, branchIds: [branchA1] })
      .expect(403);

    const restrictedMember = await verifyTestIdentity({
      ...identityA,
      id: memberId,
      email: memberResponse.body.data.email as string,
      fullName: 'Administration Test Member',
      role: 'auditor',
      branchIds: [branchA1, branchA2]
    });
    usersByToken.set('restricted-member', restrictedMember);
    await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer restricted-member')
      .set('X-Branch-Id', branchA1)
      .expect(200);
    await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer restricted-member')
      .set('X-Branch-Id', branchA2)
      .expect(403);

    await request(api).put(`/api/v1/admin/roles/${roleId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        name: 'Restricted inventory',
        description: 'Inventory access limited to one branch',
        active: true,
        permissions: ['inventory:manage']
      })
      .expect(200);
    await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer restricted-member')
      .set('X-Branch-Id', branchA1)
      .expect(403);

    await request(api).put(`/api/v1/admin/roles/${roleId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        name: 'Restricted inventory',
        description: 'Inventory access limited to one branch',
        active: true,
        permissions: ['inventory:manage', 'catalogue:read']
      })
      .expect(200);
    await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer restricted-member')
      .set('X-Branch-Id', branchA1)
      .expect(200);

    await request(api).put(`/api/v1/admin/roles/${roleId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        name: 'Restricted inventory',
        description: 'Inventory access limited to one branch',
        active: false,
        permissions: ['inventory:manage', 'catalogue:read']
      })
      .expect(200);
    await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer restricted-member')
      .set('X-Branch-Id', branchA1)
      .expect(403);
    await request(api).put(`/api/v1/admin/roles/${roleId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({
        name: 'Restricted inventory',
        description: 'Inventory access limited to one branch',
        active: true,
        permissions: ['inventory:manage', 'catalogue:read']
      })
      .expect(200);

    const deniedBranch = await withAuthenticatedPostgresBusinessTransaction(
      app,
      restrictedMember,
      branchA2,
      client => client.query<{ allowed: boolean }>(
        `SELECT "${testSchema}".has_biasharaone_branch_access($1,$2,$3) AS allowed`,
        [businessA, branchA2, memberId]
      ),
      { schemaName: testSchema }
    );
    expect(deniedBranch.rows[0]?.allowed).toBe(false);

    await request(api).delete(`/api/v1/admin/members/${memberId}/role`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .expect(204);
    await request(api).get(`/api/v1/admin/members/${memberId}/role`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .expect(200, { data: null });
    await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer restricted-member')
      .set('X-Branch-Id', branchA1)
      .expect(200);

    await request(api).put(`/api/v1/admin/members/${memberId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ role: 'auditor', active: false, branchIds: [branchA1, branchA2] })
      .expect(200);
    await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer restricted-member')
      .set('X-Branch-Id', branchA1)
      .expect(403);
    await request(api).put(`/api/v1/admin/members/${memberId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ role: 'auditor', active: true, branchIds: [branchA1, branchA2] })
      .expect(200);

    await request(api).put(`/api/v1/admin/members/${userA}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Branch-Id', branchA1)
      .send({ role: 'branch_manager', active: true, branchIds: [branchA1, branchA2] })
      .expect(403);

    const cashierPrincipal = await verifyTestIdentity(cashier);
    const cashierAdministration = new PostgresAdministrationRepository(
      app, cashierPrincipal, branchA1, testSchema
    );
    await expect(cashierAdministration.listBranches(cashierId)).rejects.toMatchObject({
      name: 'AuthorizationError'
    });

    const administration = new PostgresAdministrationRepository(app, authenticatedUserA, branchA1, testSchema);
    await expect(administration.createMember(userA, {
      fullName: 'Cross-business Assignment',
      email: `cross-business-${randomUUID()}@test.invalid`,
      password: 'a-strong-member-password',
      role: 'cashier',
      branchIds: [branchB1]
    })).rejects.toThrow('branch or member assignment is invalid');

    const history = await withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query<{ action: string; entity_id: string }>(`
        SELECT action, entity_id
        FROM audit_logs
        WHERE business_id = $1 AND branch_id = $2
          AND entity_type IN ('branch', 'user', 'business_membership')
      `, [businessA, branchA1]),
      { schemaName: testSchema }
    );
    expect(history.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'branch.created', entity_id: newBranchId }),
      expect.objectContaining({ action: 'branch.updated', entity_id: newBranchId }),
      expect.objectContaining({ action: 'member.created', entity_id: memberId }),
      expect.objectContaining({ action: 'member.updated', entity_id: memberId }),
      expect.objectContaining({ action: 'member.role_assigned', entity_id: memberId }),
      expect.objectContaining({ action: 'member.role_revoked', entity_id: memberId })
    ]));
  }, 30_000);

  it('runs catalogue repository operations as the restricted authenticated PostgreSQL role', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const repository = new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema);
    const sku = `SKU-${randomUUID().slice(0, 8)}`;
    const created = await repository.create(businessA, {
      name: 'Repository integration product',
      sku,
      priceMinor: 12500,
      currency: 'KES'
    });
    expect(created).toMatchObject({
      businessId: businessA,
      name: 'Repository integration product',
      sku,
      priceMinor: 12500,
      currency: 'KES',
      active: true
    });
    expect(await repository.getById(businessA, created.id)).toEqual(created);
    expect((await repository.list(businessA)).some(product => product.id === created.id)).toBe(true);

    const imageInput = {
      contentType: 'image/png' as const,
      dataBase64: Buffer.from('catalogue-image').toString('base64')
    };
    expect(await repository.setImage(businessA, created.id, imageInput)).toMatchObject(imageInput);
    expect(await repository.getImage(businessA, created.id)).toMatchObject(imageInput);

    const updated = await repository.update(businessA, created.id, {
      name: 'Updated repository product',
      sku: null,
      priceMinor: 13000,
      active: false
    });
    expect(updated).toMatchObject({
      id: created.id,
      businessId: businessA,
      name: 'Updated repository product',
      priceMinor: 13000,
      active: false
    });
    expect(updated).not.toHaveProperty('sku');
    expect(await repository.removeImage(businessA, created.id)).toBe(true);
    expect(await repository.getImage(businessA, created.id)).toBeNull();
    expect(await repository.getById(businessA, randomUUID())).toBeNull();
    await expect(repository.list(businessB)).rejects.toThrow('does not match the authenticated PostgreSQL identity');

    const first = await repository.create(businessA, {
      name: 'Unique SKU owner',
      sku: `DUP-${randomUUID().slice(0, 8)}`,
      priceMinor: 1,
      currency: 'KES'
    });
    const second = await repository.create(businessA, {
      name: 'Unique SKU contender',
      sku: `TMP-${randomUUID().slice(0, 8)}`,
      priceMinor: 1,
      currency: 'KES'
    });
    await expect(repository.update(businessA, second.id, { sku: first.sku ?? null }))
      .rejects.toThrow('A product with this SKU already exists.');

    const apiAuth: AuthService = {
      async isSetupRequired() { return false; },
      async setupOwner() { throw new Error('Setup is not part of this catalogue integration test.'); },
      async registerBusiness() { throw new Error('Registration is not part of this catalogue integration test.'); },
      async login() { throw new Error('Login is not part of this catalogue integration test.'); },
      async authenticate(token) { return token === 'postgres-catalogue-test' ? identityA : null; },
      async logout() {}
    };
    const unsupported = async (): Promise<never> => {
      throw new Error('This workflow is outside the PostgreSQL catalogue integration test.');
    };
    const parties: PartyRepository = {
      async assignLegacyBusinessId() {},
      async list() { return []; },
      async getById() { return null; },
      create: unsupported,
      async update() { return null; }
    };
    const inventory: InventoryRepository = {
      async ensureIndexes() {},
      listBalances: unsupported,
      listMovements: unsupported,
      adjust: unsupported,
      listReceivings: unsupported,
      listPurchaseOrders: unsupported,
      createPurchaseOrder: unsupported,
      updatePurchaseOrder: unsupported,
      cancelPurchaseOrder: unsupported,
      approvePurchaseOrder: unsupported,
      receive: unsupported,
      listSupplierReturns: unsupported,
      returnGoods: unsupported,
      listStockTransfers: unsupported,
      createStockTransfer: unsupported,
      receiveStockTransfer: unsupported
    };
    const sales: SalesRepository = {
      async ensureIndexes() {},
      getTaxPolicy: unsupported,
      setTaxPolicy: unsupported,
      async clearTaxPolicy() {},
      getCurrentShift: unsupported,
      openShift: unsupported,
      closeShift: unsupported,
      listSales: unsupported,
      listSaleRefunds: unsupported,
      listHeldSales: unsupported,
      holdSale: unsupported,
      cancelHeldSale: unsupported,
      checkout: unsupported,
      refundSale: unsupported
    };
    const api = createApp({
      auth: apiAuth,
      products: repository,
      parties,
      inventory,
      sales,
      databaseStatus: () => 'connected'
    });
    const listedThroughApi = await request(api).get('/api/v1/products')
      .set('Authorization', 'Bearer postgres-catalogue-test')
      .expect(200);
    expect(listedThroughApi.body.data.some((product: { id: string }) => product.id === created.id)).toBe(true);
    const updatedThroughApi = await request(api).put(`/api/v1/products/${created.id}`)
      .set('Authorization', 'Bearer postgres-catalogue-test')
      .send({ name: 'Updated through API route' })
      .expect(200);
    expect(updatedThroughApi.body.data).toMatchObject({
      id: created.id,
      businessId: businessA,
      name: 'Updated through API route'
    });
  }, 30_000);

  it('runs PostgreSQL inventory with precision, idempotency, count reconciliation, audit and branch isolation', async () => {
    const app = appPool;
    const admin = adminPool;
    if (!app || !admin) throw new Error('PostgreSQL test pools were not initialized.');
    const productRepository = new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema);
    const inventory = new PostgresInventoryRepository(app, authenticatedUserA, branchA1, testSchema);
    const product = await productRepository.create(businessA, {
      name: `Fractional inventory ${randomUUID().slice(0, 6)}`,
      priceMinor: 101,
      currency: 'KES',
      quantityPrecision: 3,
      unitOfMeasure: 'kg'
    });
    expect(product.unitOfMeasure).toBe('kg');
    await expect(productRepository.update(businessA, product.id, { quantityPrecision: 2 }))
      .rejects.toThrow('Quantity precision cannot be reduced after product creation.');

    const firstAdjustment = await inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: 0.125,
      reason: 'Opening counted stock',
      idempotencyKey: `opening-${randomUUID()}`
    });
    expect(firstAdjustment.balance).toBe(0.125);
    const replay = await inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: 0.125,
      reason: 'Opening counted stock',
      idempotencyKey: firstAdjustment.movement.idempotencyKey
    });
    expect(replay).toEqual(firstAdjustment);
    await expect(inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: 0.25,
      reason: 'Different payload',
      idempotencyKey: firstAdjustment.movement.idempotencyKey
    })).rejects.toMatchObject({ name: 'IdempotencyConflictError' });

    const concurrentPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_URL,
      options: `-c search_path=${testSchema}`,
      max: 4
    });
    try {
      const concurrentRepositories = Array.from({ length: 12 }, () =>
        new PostgresInventoryRepository(concurrentPool, authenticatedUserA, branchA1, testSchema)
      );
      await Promise.all(concurrentRepositories.map((repository, index) => repository.adjust({
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        productId: product.id,
        quantityDelta: 0.1,
        reason: 'Concurrent stock addition',
        idempotencyKey: `concurrent-${randomUUID()}-${index}`
      })));
      const duplicateCommand = {
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        productId: product.id,
        quantityDelta: 0.001,
        reason: 'Concurrent idempotent adjustment',
        idempotencyKey: `concurrent-duplicate-${randomUUID()}`
      };
      const duplicateResults = await Promise.all([
        concurrentRepositories[0]!.adjust(duplicateCommand),
        concurrentRepositories[1]!.adjust(duplicateCommand)
      ]);
      expect(duplicateResults[0]).toEqual(duplicateResults[1]);
    } finally {
      await concurrentPool.end();
    }

    const afterConcurrent = await inventory.listBalances(businessA, branchA1);
    expect(afterConcurrent.find(balance => balance.productId === product.id)).toMatchObject({
      onHand: 1.326,
      unitOfMeasure: 'kg'
    });
    await expect(inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: -2,
      reason: 'Insufficient stock probe',
      idempotencyKey: `insufficient-${randomUUID()}`
    })).rejects.toMatchObject({ name: 'InsufficientStockError' });
    await expect(inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: 0.0001,
      reason: 'Beyond configured precision',
      idempotencyKey: `scale-${randomUUID()}`
    })).rejects.toMatchObject({ name: 'InventoryQuantityPrecisionError' });

    await withAuthenticatedPostgresBusinessTransaction(admin, authenticatedUserA, branchA1, async client => {
      await client.query(`
        INSERT INTO parties (id, business_id, kind, name)
        VALUES ($1, $2, 'supplier', 'Inventory Integration Supplier')
      `, [randomUUID(), businessA]);
    }, { schemaName: testSchema });
    const supplier = await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const result = await client.query<{ id: string }>(`
        SELECT id FROM parties WHERE business_id = $1 AND kind = 'supplier'
          AND name = 'Inventory Integration Supplier'
      `, [businessA]);
      return result.rows[0]?.id;
    }, { schemaName: testSchema });
    if (!supplier) throw new Error('Inventory test supplier was not created.');

    const receivingCommand = {
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier,
      documentNumber: `INV-${randomUUID().slice(0, 8)}`,
      currency: 'KES',
      idempotencyKey: `receiving-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 0.125, unitCostMinor: 101 }]
    };
    const receiving = await inventory.receive(receivingCommand);
    expect(receiving.receiving.totalCostMinor).toBe(13);
    expect(receiving.movements[0]?.balanceAfter).toBe(1.451);
    const receivingReplay = await inventory.receive(receivingCommand);
    expect(receivingReplay.receiving.id).toBe(receiving.receiving.id);
    expect(receivingReplay.movements).toEqual(receiving.movements);

    const beforeRollback = (await inventory.listBalances(businessA, branchA1))
      .find(balance => balance.productId === product.id)?.onHand;
    const triggerName = `fail_inventory_${randomUUID().replaceAll('-', '')}`;
    const functionName = `${triggerName}_fn`;
    await admin.query(`
      CREATE FUNCTION "${testSchema}"."${functionName}"() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.movement_type = 'receiving' THEN
          RAISE EXCEPTION 'test-only movement failure';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await admin.query(`
      CREATE TRIGGER "${triggerName}" BEFORE INSERT ON "${testSchema}".stock_movements
      FOR EACH ROW EXECUTE FUNCTION "${testSchema}"."${functionName}"()
    `);
    try {
      await expect(inventory.receive({
        ...receivingCommand,
        documentNumber: `ROLLBACK-${randomUUID().slice(0, 8)}`,
        idempotencyKey: `rollback-${randomUUID()}`
      })).rejects.toThrow('test-only movement failure');
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON "${testSchema}".stock_movements`);
      await admin.query(`DROP FUNCTION IF EXISTS "${testSchema}"."${functionName}"()`);
    }
    expect((await inventory.listBalances(businessA, branchA1))
      .find(balance => balance.productId === product.id)?.onHand).toBe(beforeRollback);

    const count = await inventory.startInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      idempotencyKey: `count-${randomUUID()}`
    });
    const incompleteCount = await inventory.startInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      idempotencyKey: `count-incomplete-${randomUUID()}`
    });
    await expect(inventory.submitInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: incompleteCount.id,
      actorId: userA
    })).rejects.toMatchObject({ name: 'InventoryCountStateError' });
    await inventory.cancelInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: incompleteCount.id,
      actorId: userA
    });
    const countReplay = await inventory.startInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      idempotencyKey: count.idempotencyKey
    });
    expect(countReplay.id).toBe(count.id);
    for (const line of count.lines) {
      await inventory.recordInventoryCountLine({
        businessId: businessA,
        branchId: branchA1,
        countId: count.id,
        productId: line.productId,
        actorId: userA,
        countedOnHand: line.productId === product.id ? 1.4 : line.expectedOnHand
      });
    }
    await expect(inventory.submitInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: count.id,
      actorId: userA
    })).resolves.toMatchObject({ status: 'submitted', submittedBy: userA });
    await expect(inventory.reconcileInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: count.id,
      actorId: userA
    })).rejects.toMatchObject({ name: 'InventoryCountStateError' });
    const inventoryOfficerIdentity = await verifyTestIdentity({
      ...identityA,
      id: randomUUID(),
      role: 'inventory_officer'
    });
    const inventoryOfficerRepository = new PostgresInventoryRepository(
      app,
      inventoryOfficerIdentity,
      branchA1,
      testSchema
    );
    await expect(inventoryOfficerRepository.approveInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: count.id,
      actorId: inventoryOfficerIdentity.id
    })).rejects.toMatchObject({ name: 'InventoryCountApprovalError' });
    await expect(inventory.approveInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: count.id,
      actorId: userA
    })).resolves.toMatchObject({ status: 'approved', approvedBy: userA });
    await inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: 0.2,
      reason: 'Movement during count',
      idempotencyKey: `during-count-${randomUUID()}`
    });
    const reconciled = await inventory.reconcileInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: count.id,
      actorId: userA
    });
    expect(reconciled.status).toBe('reconciled');
    expect(reconciled.lines.find(line => line.productId === product.id)).toMatchObject({
      expectedOnHand: 1.451,
      countedOnHand: 1.4,
      appliedDelta: -0.051
    });
    expect((await inventory.listBalances(businessA, branchA1))
      .find(balance => balance.productId === product.id)?.onHand).toBe(1.6);
    await expect(inventory.reconcileInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      countId: count.id,
      actorId: userA
    })).resolves.toMatchObject({ status: 'reconciled' });

    await inventory.setLowStockThreshold({
      businessId: businessA,
      branchId: branchA1,
      productId: product.id,
      threshold: 1.6,
      actorId: userA
    });
    expect((await inventory.listLowStock(businessA, branchA1))
      .some(balance => balance.productId === product.id)).toBe(true);

    const otherBranch = new PostgresInventoryRepository(app, authenticatedUserA, branchA2, testSchema);
    expect((await otherBranch.listBalances(businessA, branchA2))
      .find(balance => balance.productId === product.id)?.onHand).toBe(0);
    await expect(inventory.listBalances(businessB, branchB1))
      .rejects.toThrow('does not match the authenticated PostgreSQL identity');
    expect(() => new PostgresInventoryRepository(app, authenticatedUserA, branchB1, testSchema))
      .toThrow('not assigned to the selected branch');

    const evidence = await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const audit = await client.query<{ count: number }>(`
        SELECT count(*)::integer AS count FROM audit_logs
        WHERE business_id = $1 AND branch_id = $2 AND entity_type = 'inventory'
      `, [businessA, branchA1]);
      const movements = await client.query<{ movement_type: string }>(`
        SELECT movement_type FROM stock_movements
        WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
      `, [businessA, branchA1, product.id]);
      const constraints = await client.query<{ valid: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'inventory_count_lines_business_id_product_id_fkey'
            AND connamespace = current_schema()::regnamespace
        ) AS valid
      `);
      return { auditCount: audit.rows[0]?.count, movementTypes: movements.rows.map(row => row.movement_type), fk: constraints.rows[0]?.valid };
    }, { schemaName: testSchema });
    expect(evidence.auditCount).toBeGreaterThan(0);
    expect(evidence.movementTypes).toContain('count_reconciliation');
    expect(evidence.fk).toBe(true);
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query(
        'UPDATE stock_movements SET reason = $1 WHERE business_id = $2 AND product_id = $3',
        ['tampering attempt', businessA, product.id]
      ),
      { schemaName: testSchema }
    ));
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query(
        'DELETE FROM audit_logs WHERE business_id = $1 AND entity_id = $2',
        [businessA, product.id]
      ),
      { schemaName: testSchema }
    ));
    const appendOnlyPrivileges = await admin.query<{
      movement_update: boolean;
      movement_delete: boolean;
      audit_update: boolean;
      audit_delete: boolean;
      payment_update: boolean;
      payment_delete: boolean;
      refund_update: boolean;
      refund_delete: boolean;
      sale_delete: boolean;
      sale_line_delete: boolean;
      held_line_update: boolean;
      held_line_delete: boolean;
    }>(`
      SELECT has_table_privilege('biashara_test_app', $1, 'UPDATE') AS movement_update,
             has_table_privilege('biashara_test_app', $1, 'DELETE') AS movement_delete,
             has_table_privilege('biashara_test_app', $2, 'UPDATE') AS audit_update,
             has_table_privilege('biashara_test_app', $2, 'DELETE') AS audit_delete,
             has_table_privilege('biashara_test_app', $3, 'UPDATE') AS payment_update,
             has_table_privilege('biashara_test_app', $3, 'DELETE') AS payment_delete,
             has_table_privilege('biashara_test_app', $4, 'UPDATE') AS refund_update,
             has_table_privilege('biashara_test_app', $4, 'DELETE') AS refund_delete,
             has_table_privilege('biashara_test_app', $5, 'DELETE') AS sale_delete,
             has_table_privilege('biashara_test_app', $6, 'DELETE') AS sale_line_delete,
             has_table_privilege('biashara_test_app', $7, 'UPDATE') AS held_line_update,
             has_table_privilege('biashara_test_app', $7, 'DELETE') AS held_line_delete
    `, [
      `${testSchema}.stock_movements`,
      `${testSchema}.audit_logs`,
      `${testSchema}.sale_payments`,
      `${testSchema}.sale_refunds`,
      `${testSchema}.sales`,
      `${testSchema}.sale_lines`,
      `${testSchema}.held_sale_lines`
    ]);
    expect(appendOnlyPrivileges.rows[0]).toEqual({
      movement_update: false,
      movement_delete: false,
      audit_update: false,
      audit_delete: false,
      payment_update: true,
      payment_delete: false,
      refund_update: false,
      refund_delete: false,
      sale_delete: false,
      sale_line_delete: false,
      held_line_update: false,
      held_line_delete: false
    });

    const apiAuth: AuthService = {
      async isSetupRequired() { return false; },
      async setupOwner() { throw new Error('Not used in the inventory API integration test.'); },
      async registerBusiness() { throw new Error('Not used in the inventory API integration test.'); },
      async login() { throw new Error('Not used in the inventory API integration test.'); },
      async authenticate(token) { return token === 'postgres-inventory-test' ? identityA : null; },
      async logout() {}
    };
    const unsupported = async (): Promise<never> => {
      throw new Error('Not used in the inventory API integration test.');
    };
    const parties: PartyRepository = {
      async assignLegacyBusinessId() {},
      async list() { return []; },
      async getById() { return null; },
      create: unsupported,
      async update() { return null; }
    };
    const sales: SalesRepository = {
      async ensureIndexes() {},
      getTaxPolicy: unsupported,
      setTaxPolicy: unsupported,
      async clearTaxPolicy() {},
      getCurrentShift: unsupported,
      openShift: unsupported,
      closeShift: unsupported,
      listSales: unsupported,
      listSaleRefunds: unsupported,
      listHeldSales: unsupported,
      holdSale: unsupported,
      cancelHeldSale: unsupported,
      checkout: unsupported,
      refundSale: unsupported
    };
    const api = createApp({
      auth: apiAuth,
      products: productRepository,
      parties,
      inventory,
      inventoryControls: inventory,
      sales,
      databaseStatus: () => 'connected'
    });
    const inventoryThroughApi = await request(api).get('/api/v1/inventory')
      .set('Authorization', 'Bearer postgres-inventory-test')
      .set('X-Branch-Id', branchA1)
      .expect(200);
    expect(inventoryThroughApi.body.data.some((balance: { productId: string }) => balance.productId === product.id)).toBe(true);
    const countsThroughApi = await request(api).get('/api/v1/inventory/counts')
      .set('Authorization', 'Bearer postgres-inventory-test')
      .set('X-Branch-Id', branchA1)
      .expect(200);
    expect(countsThroughApi.body.data.some((record: { id: string }) => record.id === count.id)).toBe(true);

    await withAuthenticatedPostgresBusinessTransaction(admin, authenticatedUserA, branchA1, async client => {
      await client.query(`
        DELETE FROM audit_logs
        WHERE business_id = $1 AND branch_id = $2 AND entity_type = 'inventory'
          AND (
            entity_id = $3 OR entity_id = $4 OR entity_id = $5 OR entity_id = $6
            OR entity_id IN (
              SELECT id FROM stock_movements
              WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
            )
          )
      `, [businessA, branchA1, product.id, count.id, receiving.receiving.id, incompleteCount.id]);
      await client.query(
        'DELETE FROM inventory_thresholds WHERE business_id = $1 AND branch_id = $2 AND product_id = $3',
        [businessA, branchA1, product.id]
      );
      await client.query(
        'DELETE FROM inventory_count_lines WHERE business_id = $1 AND branch_id = $2 AND count_id = ANY($3::text[])',
        [businessA, branchA1, [count.id, incompleteCount.id]]
      );
      await client.query(
        'DELETE FROM inventory_counts WHERE business_id = $1 AND branch_id = $2 AND id = ANY($3::text[])',
        [businessA, branchA1, [count.id, incompleteCount.id]]
      );
      await client.query(
        'DELETE FROM receiving_lines WHERE business_id = $1 AND branch_id = $2 AND receiving_id = $3',
        [businessA, branchA1, receiving.receiving.id]
      );
      await client.query(
        'DELETE FROM receivings WHERE business_id = $1 AND branch_id = $2 AND id = $3',
        [businessA, branchA1, receiving.receiving.id]
      );
      await client.query(
        'DELETE FROM stock_movements WHERE business_id = $1 AND branch_id = $2 AND product_id = $3',
        [businessA, branchA1, product.id]
      );
      await client.query(
        'DELETE FROM inventory_balances WHERE business_id = $1 AND branch_id = $2 AND product_id = $3',
        [businessA, branchA1, product.id]
      );
      await client.query(
        'DELETE FROM supplier_payables WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3',
        [businessA, branchA1, supplier]
      );
      await client.query('DELETE FROM products WHERE business_id = $1 AND id = $2', [businessA, product.id]);
      await client.query('DELETE FROM parties WHERE business_id = $1 AND id = $2', [businessA, supplier]);
    }, { schemaName: testSchema });
  }, 60_000);

  it('runs PostgreSQL POS checkout, held bills, refunds, receipt snapshots, and rollback through the restricted API', async () => {
    const app = appPool;
    const admin = adminPool;
    if (!app || !admin) throw new Error('PostgreSQL test pools were not initialized.');
    const products = new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema);
    const parties = new PostgresPartyRepository(app, authenticatedUserA, branchA1, testSchema);
    const inventory = new PostgresInventoryRepository(app, authenticatedUserA, branchA1, testSchema);
    const sales = new PostgresSalesRepository(app, authenticatedUserA, branchA1, testSchema);
    const product = await products.create(businessA, {
      name: `POS snapshot ${randomUUID().slice(0, 6)}`,
      categoryName: 'Staples',
      priceMinor: 12500,
      currency: 'KES'
    });
    const customer = await parties.create(businessA, {
      kind: 'customer',
      name: `POS customer ${randomUUID().slice(0, 6)}`,
      phone: '+254700000000',
      email: 'pos-customer@example.invalid',
      creditLimitMinor: 20000
    });
    expect(await parties.getById(businessA, customer.id)).toMatchObject({
      customerBalanceMinor: 0,
      creditLimitMinor: 20000
    });
    const opening = await inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: 3,
      reason: 'POS integration opening stock',
      idempotencyKey: `pos-opening-${randomUUID()}`
    });
    const apiAuth: AuthService = {
      async isSetupRequired() { return false; },
      async setupOwner() { throw new Error('Setup is outside this POS integration test.'); },
      async registerBusiness() { throw new Error('Registration is outside this POS integration test.'); },
      async login() { throw new Error('Login is outside this POS integration test.'); },
      async authenticate(token) { return token === 'postgres-pos-test' ? identityA : null; },
      async logout() {}
    };
    const api = createApp({
      auth: apiAuth,
      products,
      parties,
      inventory,
      sales,
      databaseStatus: () => 'connected'
    });
    const auth = {
      Authorization: 'Bearer postgres-pos-test',
      'X-Branch-Id': branchA1
    };
    let shiftId: string | undefined;
    let taxPolicyId: string | undefined;
    let heldSaleId: string | undefined;
    let completedHeldSaleId: string | undefined;
    let saleId: string | undefined;
    let completedSaleId: string | undefined;
    const advancedSaleIds: string[] = [];
    const additionalRefundIds: string[] = [];
    let refundId: string | undefined;
    let rollbackTriggerCreated = false;
    const rollbackFunction = `"${testSchema}".fail_pos_stock_movement`;
    try {
      const workspaceDraftKey = `autosave.test-${randomUUID()}`;
      const firstDraft = await request(api).put(`/api/v1/workspace-drafts/${workspaceDraftKey}`)
        .set(auth).send({
          expectedRevision: 0,
          payload: { cart: [{ productId: product.id, quantity: 1 }] }
        }).expect(201);
      expect(firstDraft.body.data).toMatchObject({ revision: 1 });
      expect((await request(api).get(`/api/v1/workspace-drafts/${workspaceDraftKey}`)
        .set(auth).expect(200)).body.data.payload)
        .toEqual({ cart: [{ productId: product.id, quantity: 1 }] });
      const revisedDraft = await request(api).put(`/api/v1/workspace-drafts/${workspaceDraftKey}`)
        .set(auth).send({
          expectedRevision: 1,
          payload: { cart: [{ productId: product.id, quantity: 2 }] }
        }).expect(200);
      expect(revisedDraft.body.data.revision).toBe(2);
      const staleDraft = await request(api).put(`/api/v1/workspace-drafts/${workspaceDraftKey}`)
        .set(auth).send({
          expectedRevision: 1,
          payload: { cart: [] }
        }).expect(409);
      expect(staleDraft.body.error.code).toBe('WORKSPACE_DRAFT_CONFLICT');
      await request(api).get(`/api/v1/workspace-drafts/${workspaceDraftKey}`)
        .set(auth).set('X-Branch-Id', branchB1).expect(403);
      await request(api).get(`/api/v1/workspace-drafts/${workspaceDraftKey}`).expect(401);
      await request(api).delete(`/api/v1/workspace-drafts/${workspaceDraftKey}`)
        .set(auth).send({ expectedRevision: 2 }).expect(204);
      await request(api).get(`/api/v1/workspace-drafts/${workspaceDraftKey}`)
        .set(auth).expect(200).expect(response => expect(response.body.data).toBeNull());

      const taxPolicyResponse = await request(api).put('/api/v1/tax/policy').set(auth).send({
        name: 'POS integration tax',
        rateBps: 800,
        priceIncludesTax: false
      }).expect(200);
      taxPolicyId = taxPolicyResponse.body.data.id as string;
      const shiftResponse = await request(api).post('/api/v1/registers/open')
        .set(auth).send({ openingFloatMinor: 50000 }).expect(201);
      shiftId = shiftResponse.body.data.id as string;
      expect(shiftResponse.body.data.openingFloatMinor).toBe(50000);

      const holdResponse = await request(api).post('/api/v1/sales/holds')
        .set(auth)
        .send({
          idempotencyKey: `pos-hold-${randomUUID()}`,
          label: 'No stock reservation',
          customerId: customer.id,
          lines: [{ productId: product.id, quantity: 2 }]
        })
        .expect(201);
      heldSaleId = holdResponse.body.data.id as string;
      expect(holdResponse.body.data.status).toBe('held');
      expect((await inventory.listBalances(businessA, branchA1))
        .find(balance => balance.productId === product.id)?.onHand).toBe(3);
      const cancelledHold = await request(api).post(`/api/v1/sales/holds/${heldSaleId}/cancel`)
        .set(auth).send({}).expect(200);
      expect(cancelledHold.body.data.status).toBe('cancelled');

      const checkoutBody = {
        submissionKey: `pos-checkout-${randomUUID()}`,
        lines: [{ productId: product.id, quantity: 2 }],
        customerId: customer.id,
        cashTenderedMinor: 30000
      };
      const checkoutResponses = await Promise.all([
        request(api).post('/api/v1/sales').set(auth).send(checkoutBody),
        request(api).post('/api/v1/sales').set(auth).send(checkoutBody)
      ]);
      for (const response of checkoutResponses) expect(response.status).toBe(201);
      const checkout = checkoutResponses[0]!.body.data;
      saleId = checkout.sale.id as string;
      expect(checkoutResponses[1]!.body.data.sale.id).toBe(saleId);
      expect(checkout.sale).toMatchObject({
        saleNumber: expect.any(String),
        customerId: customer.id,
        subtotalMinor: 25000,
        taxMinor: 2000,
        totalMinor: 27000,
        taxPolicy: { name: 'POS integration tax', rateBps: 800, priceIncludesTax: false }
      });
      expect(checkout.payment).toMatchObject({
        tender: 'cash',
        amountMinor: 27000,
        cashTenderedMinor: 30000,
        changeMinor: 3000,
        status: 'confirmed'
      });
      expect(checkout.sale.receiptSnapshot).toMatchObject({
        saleNumber: checkout.sale.saleNumber,
        business: { id: businessA, name: 'Business A' },
        branch: { id: branchA1 },
        cashier: { id: userA },
        customer: { id: customer.id },
        taxPolicy: { rateBps: 800 },
        lines: [{
          productId: product.id,
          description: product.name,
          unitPriceMinor: 12500,
          quantity: 2,
          subtotalMinor: 25000,
          taxMinor: 2000,
          totalMinor: 27000
        }],
        payments: [{
          tender: 'cash',
          amountMinor: 27000,
          cashTenderedMinor: 30000,
          changeMinor: 3000,
          status: 'confirmed'
        }]
      });
      expect(checkout.movements).toHaveLength(1);
      expect(checkout.movements[0]).toMatchObject({
        productId: product.id,
        quantityDelta: -2,
        type: 'sale',
        sourceDocumentId: saleId
      });
      expect((await inventory.listBalances(businessA, branchA1))
        .find(balance => balance.productId === product.id)?.onHand).toBe(1);

      await inventory.adjust({
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        productId: product.id,
        quantityDelta: 2,
        reason: 'Advanced POS test opening stock',
        idempotencyKey: `pos-advanced-opening-${randomUUID()}`
      });
      const taxClass = await sales.upsertTaxClass?.(businessA, userA, {
        name: 'POS standard',
        code: `STD-${randomUUID().slice(0, 6)}`,
        rateBps: 1600,
        priceIncludesTax: false,
        active: true
      });
      expect(taxClass).toMatchObject({ name: 'POS standard', rateBps: 1600 });

      const splitSubmission = `pos-split-${randomUUID()}`;
      const splitCommand: Parameters<typeof sales.checkout>[0] = {
        submissionKey: splitSubmission,
        lines: [{
          productId: product.id,
          quantity: 1,
          discount: { type: 'fixed', amountMinor: 500 },
          taxClassId: taxClass?.id
        }],
        saleDiscount: { type: 'percentage', basisPoints: 100 },
        payments: [
          { tender: 'cash', amountMinor: 5000, cashTenderedMinor: 5000, idempotencyKey: `cash-${splitSubmission}` },
          { tender: 'mpesa', amountMinor: 6500, provider: 'mpesa', providerReference: `MPESA-${randomUUID()}`, idempotencyKey: `mpesa-${splitSubmission}` }
        ],
        businessId: businessA,
        branchId: branchA1,
        actorId: userA
      };
      const splitCheckout = await sales.checkout(splitCommand);
      advancedSaleIds.push(splitCheckout.sale.id);
      expect(splitCheckout.sale.paymentStatus).toBe('partial');
      expect(splitCheckout.payments).toHaveLength(2);
      const splitRetry = await sales.checkout(splitCommand);
      expect(splitRetry.sale.id).toBe(splitCheckout.sale.id);
      expect(splitRetry.payments?.map(payment => payment.id).sort())
        .toEqual(splitCheckout.payments?.map(payment => payment.id).sort());
      const mpesaPayment = splitCheckout.payments?.find(payment => payment.tender === 'mpesa');
      expect(mpesaPayment?.status).toBe('pending');

      const callbackRaw = JSON.stringify({ status: 'confirmed', providerReference: mpesaPayment?.providerReference });
      const callbackSignature = createHmac('sha256', 'biasharaone-simulated-provider-secret')
        .update(callbackRaw)
        .digest('hex');
      const callbackId = `callback-${randomUUID()}`;
      const confirmedPayment = await sales.confirmPaymentCallback?.({
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        saleId: splitCheckout.sale.id,
        paymentId: mpesaPayment!.id,
        provider: 'mpesa',
        providerReference: mpesaPayment!.providerReference!,
        status: 'confirmed',
        callbackId,
        rawBody: callbackRaw,
        signature: callbackSignature
      });
      expect(confirmedPayment?.status).toBe('confirmed');
      const duplicateCallback = await sales.confirmPaymentCallback?.({
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        saleId: splitCheckout.sale.id,
        paymentId: mpesaPayment!.id,
        provider: 'mpesa',
        providerReference: mpesaPayment!.providerReference!,
        status: 'confirmed',
        callbackId,
        rawBody: callbackRaw,
        signature: callbackSignature
      });
      expect(duplicateCallback?.status).toBe('confirmed');
      const reversal = await sales.reversePayment?.({
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        saleId: splitCheckout.sale.id,
        paymentId: mpesaPayment!.id,
        amountMinor: 1000,
        reason: 'Provider confirmed too much',
        idempotencyKey: `payment-reversal-${randomUUID()}`
      });
      expect(reversal).toMatchObject({ amountMinor: 1000, status: 'confirmed' });

      const creditCheckoutResponse = await request(api).post('/api/v1/sales').set(auth).send({
        submissionKey: `pos-credit-${randomUUID()}`,
        customerId: customer.id,
        lines: [{ productId: product.id, quantity: 1 }],
        payments: [{ tender: 'credit', amountMinor: 13500, idempotencyKey: `credit-${randomUUID()}` }]
      }).expect(201);
      const creditCheckout = creditCheckoutResponse.body.data as Awaited<ReturnType<typeof sales.checkout>>;
      advancedSaleIds.push(creditCheckout.sale.id);
      expect(creditCheckout.sale).toMatchObject({
        customerId: customer.id,
        paymentStatus: 'credit',
        creditMinor: 13500,
        paidMinor: 0,
        outstandingMinor: 0
      });
      expect(await parties.getById(businessA, customer.id)).toMatchObject({
        customerBalanceMinor: 13500,
        creditLimitMinor: 20000
      });
      await request(api).post('/api/v1/sales').set(auth).send({
        submissionKey: `pos-credit-over-limit-${randomUUID()}`,
        customerId: customer.id,
        lines: [{ productId: product.id, quantity: 1 }],
        payments: [{ tender: 'credit', amountMinor: 13500 }]
      }).expect(409);
      const repaymentResponse = await request(api).post('/api/v1/customers/repayments').set(auth).send({
        customerId: customer.id,
        amountMinor: 2500,
        tender: 'cash',
        reference: 'COUNTER-PART-PAYMENT',
        idempotencyKey: `customer-repayment-${randomUUID()}`
      }).expect(201);
      const repayment = repaymentResponse.body.data as { customerId: string; balanceAfterMinor: number };
      expect(repayment).toMatchObject({ customerId: customer.id, balanceAfterMinor: 11000 });
      expect(await parties.getById(businessA, customer.id)).toMatchObject({
        customerBalanceMinor: 11000,
        creditLimitMinor: 20000
      });
      const creditRefundResponse = await request(api).post(`/api/v1/sales/${creditCheckout.sale.id}/refunds`)
        .set(auth).send({
          reason: 'Customer returned the account-sale item',
          idempotencyKey: `pos-credit-refund-${randomUUID()}`,
          lines: [{ productId: product.id, quantity: 1 }]
        }).expect(201);
      additionalRefundIds.push(creditRefundResponse.body.data.refund.id as string);
      expect(creditRefundResponse.body.data).toMatchObject({
        refund: { totalRefundMinor: 13500 },
        sale: { status: 'refunded', refundedMinor: 13500 }
      });
      expect(await parties.getById(businessA, customer.id)).toMatchObject({
        customerBalanceMinor: 0,
        creditLimitMinor: 20000
      });
      expect(await sales.getCurrentShift(businessA, branchA1)).toMatchObject({
        cashRefundsMinor: 2500
      });
      const summary = await sales.getFinancialSummary?.(
        businessA, branchA1,
        new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      );
      expect(summary).toMatchObject({
        businessId: businessA,
        branchId: branchA1,
        pendingPaymentMinor: 0,
        outstandingCustomerMinor: 0
      });
      const auditLogs = await sales.listAuditLogs?.(
        businessA,
        branchA1,
        new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        100
      );
      expect(auditLogs?.length).toBeGreaterThan(0);

      const idempotentReplay = await request(api).post('/api/v1/sales')
        .set(auth).send(checkoutBody).expect(201);
      expect(idempotentReplay.body.data.sale).toEqual(checkout.sale);
      await request(api).post('/api/v1/sales').set(auth).send({
        ...checkoutBody,
        cashTenderedMinor: 31000
      }).expect(409);
      await request(api).post('/api/v1/sales').set(auth).send({
        submissionKey: `pos-insufficient-${randomUUID()}`,
        lines: [{ productId: product.id, quantity: 3 }],
        cashTenderedMinor: 30000
      }).expect(409);

      await products.update(businessA, product.id, {
        name: 'Edited product after sale',
        priceMinor: 99999
      });
      await request(api).put('/api/v1/tax/policy').set(auth).send({
        name: 'Changed future tax policy',
        rateBps: 0,
        priceIncludesTax: false
      }).expect(200);
      const historicalSales = await request(api).get('/api/v1/sales').set(auth).expect(200);
      const historicalSale = historicalSales.body.data.find((item: { id: string }) => item.id === saleId);
      expect(historicalSale).toMatchObject({
        totalMinor: 27000,
        taxPolicy: { name: 'POS integration tax', rateBps: 800 },
        lines: [{ productName: product.name, unitPriceMinor: 12500 }],
        receiptSnapshot: { lines: [{ description: product.name, unitPriceMinor: 12500 }] }
      });
      await products.update(businessA, product.id, {
        name: product.name,
        priceMinor: 12500
      });
      await expect(products.list(businessB)).rejects.toThrow();
      await expect(sales.listSales(businessB, branchB1)).rejects.toThrow();
      await expect(sales.listSales(businessA, branchA2)).rejects.toThrow();

      const refundBody = {
        reason: 'Customer returned one item',
        idempotencyKey: `pos-refund-${randomUUID()}`,
        lines: [{ productId: product.id, quantity: 1 }]
      };
      const reportPeriodStart = '2000-01-01T00:00:00.000Z';
      const reportPeriodEnd = '2100-01-01T00:00:00.000Z';
      const summaryBeforeRefund = await sales.getFinancialSummary(
        businessA, branchA1, reportPeriodStart, reportPeriodEnd
      );
      expect(summaryBeforeRefund.grossSalesMinor)
        .toBe(summaryBeforeRefund.totalSalesMinor + summaryBeforeRefund.discountsMinor);
      expect(summaryBeforeRefund.netSalesMinor)
        .toBe(summaryBeforeRefund.totalSalesMinor - summaryBeforeRefund.refundsMinor);
      const refundResponse = await request(api).post(`/api/v1/sales/${saleId}/refunds`)
        .set(auth).send(refundBody).expect(201);
      refundId = refundResponse.body.data.refund.id as string;
      expect(refundResponse.body.data).toMatchObject({
        refund: { totalRefundMinor: 13500 },
        sale: { status: 'partially_refunded', refundedMinor: 13500 }
      });
      const refundReplay = await request(api).post(`/api/v1/sales/${saleId}/refunds`)
        .set(auth).send(refundBody).expect(201);
      expect(refundReplay.body.data.refund.id).toBe(refundId);
      expect(refundReplay.body.data.movements).toHaveLength(1);
      expect((await inventory.listBalances(businessA, branchA1))
        .find(balance => balance.productId === product.id)?.onHand).toBe(3);
      const refunds = await request(api).get('/api/v1/sale-refunds').set(auth).expect(200);
      expect(refunds.body.data.some((item: { id: string }) => item.id === refundId)).toBe(true);
      const summaryAfterRefund = await sales.getFinancialSummary(
        businessA, branchA1, reportPeriodStart, reportPeriodEnd
      );
      expect(summaryAfterRefund.netSalesMinor).toBe(summaryBeforeRefund.netSalesMinor - 13500);
      expect(summaryAfterRefund.confirmedSalesMinor).toBe(summaryBeforeRefund.confirmedSalesMinor - 13500);
      expect(summaryAfterRefund.refundsMinor).toBe(summaryBeforeRefund.refundsMinor + 13500);
      const reportResponse = await request(api).get('/api/v1/reports/financial-summary')
        .set(auth)
        .query({ from: reportPeriodStart, to: reportPeriodEnd })
        .expect(200);
      expect(reportResponse.body.data).toMatchObject({
        netSalesMinor: summaryAfterRefund.netSalesMinor,
        confirmedSalesMinor: summaryAfterRefund.confirmedSalesMinor,
        refundsMinor: summaryAfterRefund.refundsMinor
      });
      const analyticsFrom = new Date(Date.UTC(new Date().getUTCFullYear() - 2, 0, 1)).toISOString();
      const analyticsTo = new Date(Date.UTC(new Date().getUTCFullYear() + 2, 0, 1)).toISOString();
      const analyticsResponse = await request(api).get('/api/v1/reports/analytics')
        .set(auth)
        .query({
          from: analyticsFrom,
          to: analyticsTo,
          granularity: 'day',
          search: product.name,
          category: 'Staples'
        })
        .expect(200);
      expect(analyticsResponse.body.data.products).toContainEqual(expect.objectContaining({
        productId: product.id,
        categoryName: 'Staples',
        quantitySold: 4,
        quantityReturned: 2,
        netQuantity: 2,
        grossSalesMinor: 54920,
        discountsMinor: 620,
        refundsMinor: 27000,
        netSalesMinor: 27300,
        averageSellingPriceMinor: 13575,
        grossMarginMinor: null,
        performance: 'high'
      }));
      expect(analyticsResponse.body.data.categories).toContainEqual(expect.objectContaining({
        categoryName: 'Staples',
        quantitySold: 4,
        quantityReturned: 2,
        discountsMinor: 620,
        netSalesMinor: 27300
      }));
      expect(analyticsResponse.body.data.trends).toHaveLength(1);
      expect(analyticsResponse.body.data.trends[0]).toMatchObject({
        transactionCount: 3,
        quantitySold: 4,
        quantityReturned: 2,
        grossSalesMinor: 54920,
        discountsMinor: 620,
        refundsMinor: 27000,
        netSalesMinor: 27300,
        cashCollectedMinor: 32000,
        mpesaCollectedMinor: 5500
      });
      expect(analyticsResponse.body.data.comparison.growthPercent).toBeNull();
      await request(api).get('/api/v1/reports/analytics')
        .set(auth)
        .set('X-Branch-Id', branchB1)
        .query({ from: analyticsFrom, to: analyticsTo })
        .expect(403);
      const emptyAnalytics = await sales.getSalesAnalytics(
        businessA, branchA1, '2001-01-01T00:00:00.000Z', '2001-01-02T00:00:00.000Z', 'day'
      );
      expect(emptyAnalytics.trends).toHaveLength(0);
      expect(emptyAnalytics.comparison.growthPercent).toBeNull();
      expect(emptyAnalytics.products.find(item => item.productId === product.id)?.performance).toBe('no_sales');

      const recallHoldResponse = await request(api).post('/api/v1/sales/holds')
        .set(auth)
        .send({
          idempotencyKey: `pos-recall-hold-${randomUUID()}`,
          label: 'Recall and complete',
          lines: [{ productId: product.id, quantity: 1 }]
        })
        .expect(201);
      completedHeldSaleId = recallHoldResponse.body.data.id as string;
      const heldCheckoutBody = {
        submissionKey: `pos-recalled-checkout-${randomUUID()}`,
        holdId: completedHeldSaleId,
        lines: [{ productId: product.id, quantity: 1 }],
        cashTenderedMinor: 15000
      };
      const heldCheckout = await request(api).post('/api/v1/sales')
        .set(auth).send(heldCheckoutBody);
      expect(heldCheckout.status, JSON.stringify(heldCheckout.body)).toBe(201);
      completedSaleId = heldCheckout.body.data.sale.id as string;
      expect(heldCheckout.body.data.sale).toMatchObject({
        heldSaleId: completedHeldSaleId,
        subtotalMinor: 12500,
        taxMinor: 0,
        totalMinor: 12500
      });
      const heldReplay = await request(api).post('/api/v1/sales')
        .set(auth).send(heldCheckoutBody).expect(201);
      expect(heldReplay.body.data.sale.id).toBe(completedSaleId);
      await request(api).post('/api/v1/sales').set(auth).send({
        ...heldCheckoutBody,
        submissionKey: `pos-recalled-conflict-${randomUUID()}`
      }).expect(409);
      const heldState = await withAuthenticatedPostgresBusinessTransaction(
        app, authenticatedUserA, branchA1,
        client => client.query<{ status: string; completed_sale_id: string }>(
          'SELECT status, completed_sale_id FROM held_sales WHERE business_id = $1 AND id = $2',
          [businessA, completedHeldSaleId]
        ),
        { schemaName: testSchema }
      );
      expect(heldState.rows[0]).toEqual({ status: 'completed', completed_sale_id: completedSaleId });
      expect((await inventory.listBalances(businessA, branchA1))
        .find(balance => balance.productId === product.id)?.onHand).toBe(2);

      const appClient = await app.connect();
      try {
        await expectPermissionDenied(() => appClient.query(
          `DELETE FROM "${testSchema}".sales WHERE business_id = $1 AND id = $2`,
          [businessA, saleId]
        ));
        await expectPermissionDenied(() => appClient.query(
          `DELETE FROM "${testSchema}".sale_payments WHERE business_id = $1 AND sale_id = $2`,
          [businessA, saleId]
        ));
      } finally {
        appClient.release();
      }
      await expect(withAuthenticatedPostgresBusinessTransaction(
        app, authenticatedUserA, branchA1,
        client => client.query(
          `UPDATE "${testSchema}".sales SET receipt_snapshot = '{}'::jsonb WHERE business_id = $1 AND id = $2`,
          [businessA, saleId]
        ),
        { schemaName: testSchema }
      )).rejects.toThrow('Completed sale snapshots are immutable');
      await expect(withAuthenticatedPostgresBusinessTransaction(
        app, authenticatedUserA, branchA1,
        client => client.query(
          `UPDATE "${testSchema}".sale_lines SET product_name = 'Tampered' WHERE business_id = $1 AND sale_id = $2`,
          [businessA, saleId]
        ),
        { schemaName: testSchema }
      )).rejects.toThrow('Sale line snapshots are immutable');

      await admin.query(`
        CREATE FUNCTION ${rollbackFunction}() RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
          IF NEW.movement_type = 'sale' THEN
            RAISE EXCEPTION 'Injected POS movement failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await admin.query(`
        CREATE TRIGGER fail_pos_stock_movement
        BEFORE INSERT ON "${testSchema}".stock_movements
        FOR EACH ROW EXECUTE FUNCTION ${rollbackFunction}()
      `);
      rollbackTriggerCreated = true;
      const beforeFailedCheckout = await sales.getCurrentShift(businessA, branchA1);
      const failedCheckout = await request(api).post('/api/v1/sales').set(auth).send({
        submissionKey: `pos-rollback-${randomUUID()}`,
        lines: [{ productId: product.id, quantity: 1 }],
        cashTenderedMinor: 200000
      });
      expect(failedCheckout.status).toBe(500);
      expect((await inventory.listBalances(businessA, branchA1))
        .find(balance => balance.productId === product.id)?.onHand).toBe(2);
      expect(await sales.getCurrentShift(businessA, branchA1)).toMatchObject({
        cashSalesMinor: beforeFailedCheckout?.cashSalesMinor
      });
      expect((await sales.listSales(businessA, branchA1))
        .some(item => item.submissionKey.startsWith('pos-rollback-'))).toBe(false);
      await admin.query(`DROP TRIGGER fail_pos_stock_movement ON "${testSchema}".stock_movements`);
      await admin.query(`DROP FUNCTION ${rollbackFunction}()`);
      rollbackTriggerCreated = false;

      const closeResponse = await request(api).post('/api/v1/registers/close')
        .set(auth).send({ countedCashMinor: 78500 }).expect(200);
      expect(closeResponse.body.data).toMatchObject({
        expectedCashMinor: 78500,
        varianceMinor: 0,
        status: 'closed'
      });
      expect(opening.balance).toBe(3);
    } finally {
      if (rollbackTriggerCreated) {
        await admin.query(`DROP TRIGGER IF EXISTS fail_pos_stock_movement ON "${testSchema}".stock_movements`);
        await admin.query(`DROP FUNCTION IF EXISTS ${rollbackFunction}()`);
      }
      await withAuthenticatedPostgresBusinessTransaction(admin, authenticatedUserA, branchA1, async client => {
        const saleIds = [saleId, completedSaleId, ...advancedSaleIds].filter((id): id is string => Boolean(id));
        const heldIds = [heldSaleId, completedHeldSaleId].filter((id): id is string => Boolean(id));
        await client.query(
          `DELETE FROM audit_logs
           WHERE business_id = $1 AND branch_id = $2
             AND (
               entity_id = ANY($3::text[])
               OR entity_id IN (
                 SELECT id FROM stock_movements
                 WHERE business_id = $1 AND branch_id = $2 AND product_id = $4
               )
             )`,
          [
            businessA, branchA1,
            [
              ...saleIds,
              ...heldIds,
              ...(refundId ? [refundId] : []),
              ...additionalRefundIds,
              ...(shiftId ? [shiftId] : []),
              ...(taxPolicyId ? [taxPolicyId] : []),
              product.id,
              customer.id
            ],
            product.id
          ]
        );
        const refundIds = [...additionalRefundIds, ...(refundId ? [refundId] : [])];
        if (refundIds.length) {
          await client.query('DELETE FROM sale_refund_lines WHERE business_id = $1 AND refund_id = ANY($2::text[])', [businessA, refundIds]);
          await client.query('DELETE FROM sale_refunds WHERE business_id = $1 AND id = ANY($2::text[])', [businessA, refundIds]);
        }
        if (completedHeldSaleId) {
          await client.query(
            'UPDATE held_sales SET completed_sale_id = NULL WHERE business_id = $1 AND id = $2',
            [businessA, completedHeldSaleId]
          );
        }
        if (saleIds.length) {
          await client.query(
            'DELETE FROM payment_events WHERE business_id = $1 AND branch_id = $2 AND sale_id = ANY($3::text[])',
            [businessA, branchA1, saleIds]
          );
          await client.query(
            'DELETE FROM payment_reversals WHERE business_id = $1 AND branch_id = $2 AND sale_id = ANY($3::text[])',
            [businessA, branchA1, saleIds]
          );
          await client.query(
            'DELETE FROM customer_account_movements WHERE business_id = $1 AND branch_id = $2',
            [businessA, branchA1]
          );
          await client.query(
            'DELETE FROM customer_account_balances WHERE business_id = $1 AND branch_id = $2',
            [businessA, branchA1]
          );
          await client.query('DELETE FROM sale_lines WHERE business_id = $1 AND sale_id = ANY($2::text[])', [businessA, saleIds]);
          await client.query('DELETE FROM sale_payments WHERE business_id = $1 AND sale_id = ANY($2::text[])', [businessA, saleIds]);
          await client.query('DELETE FROM sales WHERE business_id = $1 AND id = ANY($2::text[])', [businessA, saleIds]);
        }
        if (heldIds.length) {
          await client.query('DELETE FROM held_sale_lines WHERE business_id = $1 AND held_sale_id = ANY($2::text[])', [businessA, heldIds]);
          await client.query('DELETE FROM held_sales WHERE business_id = $1 AND id = ANY($2::text[])', [businessA, heldIds]);
        }
        if (shiftId) {
          await client.query(
            `DELETE FROM sale_refund_lines
             WHERE business_id = $1 AND refund_id IN (
               SELECT id FROM sale_refunds WHERE business_id = $1 AND register_shift_id = $2
             )`,
            [businessA, shiftId]
          );
          await client.query(
            'DELETE FROM sale_refunds WHERE business_id = $1 AND register_shift_id = $2',
            [businessA, shiftId]
          );
          await client.query(
            `DELETE FROM payment_events
             WHERE business_id = $1 AND sale_id IN (
               SELECT id FROM sales WHERE business_id = $1 AND register_shift_id = $2
             )`,
            [businessA, shiftId]
          );
          await client.query(
            `DELETE FROM payment_reversals
             WHERE business_id = $1 AND sale_id IN (
               SELECT id FROM sales WHERE business_id = $1 AND register_shift_id = $2
             )`,
            [businessA, shiftId]
          );
          await client.query(
            `DELETE FROM sale_lines
             WHERE business_id = $1 AND sale_id IN (
               SELECT id FROM sales WHERE business_id = $1 AND register_shift_id = $2
             )`,
            [businessA, shiftId]
          );
          await client.query(
            `DELETE FROM sale_payments
             WHERE business_id = $1 AND sale_id IN (
               SELECT id FROM sales WHERE business_id = $1 AND register_shift_id = $2
             )`,
            [businessA, shiftId]
          );
          await client.query(
            'DELETE FROM sales WHERE business_id = $1 AND register_shift_id = $2',
            [businessA, shiftId]
          );
        }
        await client.query(
          'DELETE FROM stock_movements WHERE business_id = $1 AND branch_id = $2 AND product_id = $3',
          [businessA, branchA1, product.id]
        );
        await client.query(
          'DELETE FROM inventory_balances WHERE business_id = $1 AND branch_id = $2 AND product_id = $3',
          [businessA, branchA1, product.id]
        );
        if (shiftId) await client.query('DELETE FROM register_shifts WHERE business_id = $1 AND id = $2', [businessA, shiftId]);
        if (taxPolicyId) await client.query(
          'DELETE FROM tax_policies WHERE business_id = $1 AND id = $2',
          [businessA, taxPolicyId]
        );
        await client.query('DELETE FROM tax_classes WHERE business_id = $1', [businessA]);
        await client.query('DELETE FROM products WHERE business_id = $1 AND id = $2', [businessA, product.id]);
        await client.query('DELETE FROM parties WHERE business_id = $1 AND id = $2', [businessA, customer.id]);
      }, { schemaName: testSchema });
    }
  }, 60_000);

  it('integrates suppliers, purchase orders, converted receiving, returns, and count reversal under the restricted role', async () => {
    const app = appPool;
    const admin = adminPool;
    if (!app || !admin) throw new Error('PostgreSQL test pools were not initialized.');
    const parties = new PostgresPartyRepository(app, authenticatedUserA, branchA1, testSchema);
    const inventory = new PostgresInventoryRepository(app, authenticatedUserA, branchA1, testSchema);
    const productRepository = new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema);
    const supplier = await parties.create(businessA, {
      kind: 'supplier',
      name: `PostgreSQL supplier ${randomUUID().slice(0, 6)}`,
      phone: '+254700000000',
      email: 'supplier@example.invalid',
      address: 'Nairobi',
      notes: 'Initial supplier record'
    });
    const updatedSupplier = await parties.update(businessA, supplier.id, { notes: 'Reviewed supplier' });
    expect(updatedSupplier).toMatchObject({ id: supplier.id, active: true, notes: 'Reviewed supplier' });
    expect(await parties.list(businessA, 'supplier')).toContainEqual(updatedSupplier);
    await expect(parties.list(businessB, 'supplier')).rejects.toThrow('does not match the authenticated PostgreSQL identity');

    const product = await productRepository.create(businessA, {
      name: `Unit conversion product ${randomUUID().slice(0, 6)}`,
      priceMinor: 500,
      currency: 'KES',
      quantityPrecision: 3,
      unitOfMeasure: 'each'
    });
    const supplierProduct = await parties.linkSupplierProduct?.(
      businessA,
      supplier.id,
      product.id,
      { active: true },
      userA
    );
    expect(supplierProduct).toMatchObject({
      supplierId: supplier.id,
      productId: product.id,
      active: true
    });
    expect(await parties.listSupplierProducts?.(businessA, supplier.id))
      .toContainEqual(supplierProduct);
    await expect(parties.listPaged?.(businessA, 'supplier', {
      page: 1,
      pageSize: 10,
      search: supplier.name,
      active: true
    })).resolves.toMatchObject({ total: 1, data: [expect.objectContaining({ id: supplier.id })] });
    const conversion = await inventory.setProductUnitConversion({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      unitOfMeasure: 'carton',
      baseUnitsPerUnit: 12
    });
    expect(conversion).toEqual({ productId: product.id, unitOfMeasure: 'carton', baseUnitsPerUnit: 12 });
    expect(await inventory.listProductUnitConversions(businessA, branchA1, product.id))
      .toContainEqual(conversion);
    await expect(inventory.setProductUnitConversion({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      unitOfMeasure: 'broken-unit',
      baseUnitsPerUnit: 0.333
    })).resolves.toMatchObject({ baseUnitsPerUnit: 0.333 });
    await expect(inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: `po-invalid-unit-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 0.001, unitOfMeasure: 'broken-unit', unitCostMinor: 100 }]
    })).rejects.toMatchObject({ name: 'InventoryUnitConversionError' });

    const order = await inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: `po-unit-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 2.5, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    const retryKey = `po-unit-retry-${randomUUID()}`;
    const firstRetry = await inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: retryKey,
      lines: [{ productId: product.id, quantity: 2.5, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    const duplicateRetry = await inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: retryKey,
      lines: [{ productId: product.id, quantity: 2.5, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    expect(duplicateRetry.id).toBe(firstRetry.id);
    const concurrentRetryKey = `po-concurrent-retry-${randomUUID()}`;
    const concurrentRetryCommand = {
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: concurrentRetryKey,
      lines: [{ productId: product.id, quantity: 2.5, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    };
    const concurrentRetries = await Promise.all([
      inventory.createPurchaseOrder(concurrentRetryCommand),
      inventory.createPurchaseOrder(concurrentRetryCommand)
    ]);
    expect(concurrentRetries[0].id).toBe(concurrentRetries[1].id);
    await expect(inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: retryKey,
      lines: [{ productId: product.id, quantity: 3.5, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    })).rejects.toMatchObject({ name: 'IdempotencyConflictError' });
    expect(order).toMatchObject({
      status: 'draft',
      totalCostMinor: 2_500,
      lines: [{ quantity: 2.5, unitOfMeasure: 'carton', baseUnitsPerUnit: 12 }]
    });
    const editedOrder = await inventory.updatePurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: order.id,
      supplierId: supplier.id,
      currency: 'KES',
      lines: [{ productId: product.id, quantity: 2, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    expect(editedOrder.totalCostMinor).toBe(2_000);
    await expect(inventory.approvePurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: order.id
    })).resolves.toMatchObject({ status: 'approved' });
    await expect(inventory.updatePurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: order.id,
      supplierId: supplier.id,
      currency: 'KES',
      lines: [{ productId: product.id, quantity: 1, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    })).rejects.toMatchObject({ name: 'PurchaseOrderStateError' });

    const receive = (
      quantity: number,
      documentNumber: string,
      idempotencyKey: string,
      rejectedQuantity = 0
    ) => inventory.receive({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      purchaseOrderId: order.id,
      documentNumber,
      deliveryReference: `SUP-${documentNumber}`,
      notes: 'Goods checked at receiving bay',
      currency: 'KES',
      idempotencyKey,
      lines: [{
        productId: product.id,
        quantity,
        rejectedQuantity,
        unitOfMeasure: 'carton',
        unitCostMinor: 1_000
      }]
    });
    const firstReceiveCommand = {
      quantity: 1,
      documentNumber: `DEL-${randomUUID().slice(0, 8)}`,
      idempotencyKey: `receive-${randomUUID()}`
    };
    const firstDelivery = await receive(
      firstReceiveCommand.quantity,
      firstReceiveCommand.documentNumber,
      firstReceiveCommand.idempotencyKey,
      0.25
    );
    expect(firstDelivery.receiving).toMatchObject({
      purchaseOrderId: order.id,
      deliveryReference: `SUP-${firstReceiveCommand.documentNumber}`,
      notes: 'Goods checked at receiving bay',
      totalCostMinor: 1_000,
      lines: [{ quantity: 1, rejectedQuantity: 0.25, baseQuantity: 12, unitOfMeasure: 'carton' }]
    });
    expect(firstDelivery.movements[0]?.quantityDelta).toBe(12);
    const replay = await receive(
      firstReceiveCommand.quantity,
      firstReceiveCommand.documentNumber,
      firstReceiveCommand.idempotencyKey,
      0.25
    );
    expect(replay.receiving.id).toBe(firstDelivery.receiving.id);
    expect(replay.movements).toEqual(firstDelivery.movements);
    await expect(inventory.listPurchaseOrders(businessA, branchA1))
      .resolves.toEqual(expect.arrayContaining([expect.objectContaining({ id: order.id, status: 'partially_received' })]));
    await receive(0.5, `DEL-${randomUUID().slice(0, 8)}`, `receive-${randomUUID()}`);
    await receive(0.5, `DEL-${randomUUID().slice(0, 8)}`, `receive-${randomUUID()}`);
    await expect(inventory.listPurchaseOrders(businessA, branchA1))
      .resolves.toEqual(expect.arrayContaining([expect.objectContaining({ id: order.id, status: 'received' })]));
    await expect(inventory.listReceivings(businessA, branchA1))
      .resolves.toEqual(expect.arrayContaining([expect.objectContaining({
        id: firstDelivery.receiving.id,
        deliveryReference: `SUP-${firstReceiveCommand.documentNumber}`
      })]));
    await expect(inventory.listSupplierPurchaseHistory?.(
      businessA, branchA1, supplier.id, { page: 1, pageSize: 10 }
    )).resolves.toMatchObject({
      total: 6,
      data: expect.arrayContaining([
        expect.objectContaining({ documentType: 'purchase_order', id: order.id }),
        expect.objectContaining({ documentType: 'receiving', id: firstDelivery.receiving.id })
      ])
    });
    await expect(inventory.getSupplierAccountStatement?.(
      businessA, branchA1, supplier.id, { page: 1, pageSize: 10 }
    )).resolves.toMatchObject({
      balanceMinor: 2_000,
      transactions: expect.arrayContaining([
        expect.objectContaining({ creditMinor: 1_000 }),
        expect.objectContaining({ creditMinor: 500 })
      ])
    });

    const returnCommand = {
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      receivingId: firstDelivery.receiving.id,
      reason: 'Damaged outer packaging',
      idempotencyKey: `return-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 0.25 }]
    };
    const returned = await inventory.returnGoods(returnCommand);
    expect(returned).toMatchObject({
      supplierReturn: { receivingId: firstDelivery.receiving.id, totalCostMinor: 250 },
      movements: [{ quantityDelta: -3, type: 'supplier_return' }]
    });
    await expect(inventory.returnGoods(returnCommand))
      .resolves.toMatchObject({ supplierReturn: { id: returned.supplierReturn.id } });
    await expect(inventory.returnGoods({
      ...returnCommand,
      idempotencyKey: `return-excess-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 0.8 }]
    })).rejects.toMatchObject({ name: 'SupplierReturnQuantityExceededError' });
    const approvedReturn = await inventory.approveSupplierReturn?.({
      businessId: businessA,
      branchId: branchA1,
      supplierReturnId: returned.supplierReturn.id,
      actorId: userA
    });
    expect(approvedReturn).toMatchObject({ approvalStatus: 'approved', settledMinor: 0 });
    await expect(parties.getById(businessA, supplier.id))
      .resolves.toMatchObject({ supplierBalanceMinor: 2_000 });
    const returnSettlement = await inventory.settleSupplierReturn?.({
      businessId: businessA,
      branchId: branchA1,
      supplierReturnId: returned.supplierReturn.id,
      method: 'supplier_credit',
      amountMinor: 250,
      idempotencyKey: `return-settle-${randomUUID()}`,
      actorId: userA
    });
    expect(returnSettlement).toMatchObject({ amountMinor: 250, status: 'posted' });
    const returnSettlementReplay = await inventory.settleSupplierReturn?.({
      businessId: businessA,
      branchId: branchA1,
      supplierReturnId: returned.supplierReturn.id,
      method: 'supplier_credit',
      amountMinor: 250,
      idempotencyKey: returnSettlement!.idempotencyKey,
      actorId: userA
    });
    expect(returnSettlementReplay?.id).toBe(returnSettlement?.id);
    const returnReversalKey = `return-settlement-reversal-${randomUUID()}`;
    await expect(inventory.reverseSupplierReturnSettlement?.({
      businessId: businessA,
      branchId: branchA1,
      settlementId: returnSettlement!.id,
      actorId: userA,
      reason: 'Supplier credit was entered against the wrong invoice',
      idempotencyKey: returnReversalKey
    })).resolves.toMatchObject({ status: 'reversed', reversedBy: userA });
    await expect(inventory.reverseSupplierReturnSettlement?.({
      businessId: businessA,
      branchId: branchA1,
      settlementId: returnSettlement!.id,
      actorId: userA,
      reason: 'Supplier credit was entered against the wrong invoice',
      idempotencyKey: returnReversalKey
    })).resolves.toMatchObject({ status: 'reversed', reversedBy: userA });
    await expect(inventory.listSupplierReturnSettlements?.(
      businessA, branchA1, returned.supplierReturn.id, { page: 1, pageSize: 10 }
    )).resolves.toMatchObject({
      total: 1,
      data: [expect.objectContaining({ status: 'reversed', reversalReason: 'Supplier credit was entered against the wrong invoice' })]
    });
    await expect(parties.getById(businessA, supplier.id))
      .resolves.toMatchObject({ supplierBalanceMinor: 2_000 });
    await expect(inventory.listSupplierReturns(businessA, branchA1))
      .resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ id: returned.supplierReturn.id, settledMinor: 0, settlementStatus: 'unsettled' })
      ]));

    const balance = (await inventory.listBalances(businessA, branchA1))
      .find(record => record.productId === product.id);
    expect(balance?.onHand).toBe(21);
    const valuation = await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const result = await client.query<{ average_unit_cost_minor: string }>(`
        SELECT average_unit_cost_minor::text
        FROM inventory_balances
        WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
      `, [businessA, branchA1, product.id]);
      return result.rows[0]?.average_unit_cost_minor;
    }, { schemaName: testSchema });
    expect(Number(valuation)).toBeCloseTo(83.333333, 6);
    await expect(parties.getById(businessA, supplier.id))
      .resolves.toMatchObject({ supplierBalanceMinor: 2_000 });
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query(
        'UPDATE supplier_payables SET credit_minor = credit_minor + 1 WHERE business_id = $1 AND supplier_id = $2',
        [businessA, supplier.id]
      ),
      { schemaName: testSchema }
    ));

    const cancelledOrder = await inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: `po-cancel-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 1, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    await expect(inventory.cancelPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: cancelledOrder.id
    })).resolves.toMatchObject({ status: 'cancelled', cancelledBy: userA });
    await expect(inventory.approvePurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: cancelledOrder.id
    })).rejects.toMatchObject({ name: 'PurchaseOrderStateError' });

    const count = await inventory.startInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      idempotencyKey: `count-reversal-${randomUUID()}`
    });
    for (const line of count.lines) {
      await inventory.recordInventoryCountLine({
        businessId: businessA,
        branchId: branchA1,
        countId: count.id,
        productId: line.productId,
        actorId: userA,
        countedOnHand: line.productId === product.id ? line.expectedOnHand + 1 : line.expectedOnHand
      });
    }
    await inventory.submitInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      countId: count.id
    });
    await inventory.approveInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      countId: count.id
    });
    await expect(inventory.reconcileInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      countId: count.id
    })).resolves.toMatchObject({ status: 'reconciled' });
    await expect(inventory.reverseInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      countId: count.id
    })).resolves.toMatchObject({ status: 'reversed', reversedBy: userA });
    expect((await inventory.listBalances(businessA, branchA1))
      .find(record => record.productId === product.id)?.onHand).toBe(21);

    const openCount = await inventory.startInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      idempotencyKey: `count-cancel-${randomUUID()}`
    });
    await expect(inventory.cancelInventoryCount({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      countId: openCount.id
    })).resolves.toMatchObject({ status: 'cancelled', cancelledBy: userA });

    const concurrentOrder = await inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: `po-concurrent-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 1, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    await inventory.approvePurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: concurrentOrder.id
    });
    const concurrentCommands = [0, 1].map(() => ({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      purchaseOrderId: concurrentOrder.id,
      documentNumber: `CONCURRENT-${randomUUID().slice(0, 8)}`,
      currency: 'KES',
      idempotencyKey: `concurrent-receive-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 0.75, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    }));
    const concurrentResults = await Promise.allSettled(concurrentCommands.map(command => inventory.receive(command)));
    expect(concurrentResults.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(concurrentResults.filter(result => result.status === 'rejected')).toHaveLength(1);
    const failure = concurrentResults.find(result => result.status === 'rejected');
    expect(failure).toMatchObject({
      status: 'rejected',
      reason: { name: 'PurchaseOrderQuantityExceededError' }
    });
    await expect(parties.getById(businessA, supplier.id))
      .resolves.toMatchObject({ supplierBalanceMinor: 2_750 });

    const rollbackOrder = await inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: `po-rollback-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 0.5, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    await inventory.approvePurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: rollbackOrder.id
    });
    const triggerName = `fail_purchasing_${randomUUID().replaceAll('-', '')}`;
    const functionName = `${triggerName}_fn`;
    await admin.query(`
      CREATE FUNCTION "${testSchema}"."${functionName}"() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.movement_type = 'receiving' THEN
          RAISE EXCEPTION 'test-only purchasing movement failure';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await admin.query(`
      CREATE TRIGGER "${triggerName}" BEFORE INSERT ON "${testSchema}".stock_movements
      FOR EACH ROW EXECUTE FUNCTION "${testSchema}"."${functionName}"()
    `);
    const rollbackDocument = `ROLLBACK-${randomUUID().slice(0, 8)}`;
    try {
      await expect(inventory.receive({
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        supplierId: supplier.id,
        purchaseOrderId: rollbackOrder.id,
        documentNumber: rollbackDocument,
        currency: 'KES',
        idempotencyKey: `rollback-${randomUUID()}`,
        lines: [{ productId: product.id, quantity: 0.5, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
      })).rejects.toThrow('test-only purchasing movement failure');
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON "${testSchema}".stock_movements`);
      await admin.query(`DROP FUNCTION IF EXISTS "${testSchema}"."${functionName}"()`);
    }
    await expect(inventory.listPurchaseOrders(businessA, branchA1))
      .resolves.toEqual(expect.arrayContaining([expect.objectContaining({ id: rollbackOrder.id, status: 'approved' })]));
    await expect(inventory.listReceivings(businessA, branchA1))
      .resolves.not.toEqual(expect.arrayContaining([expect.objectContaining({ documentNumber: rollbackDocument })]));

    const audit = await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      return client.query<{ action: string }>(`
        SELECT action FROM audit_logs
        WHERE business_id = $1 AND branch_id = $2
          AND entity_id = ANY($3::text[])
      `, [businessA, branchA1, [supplier.id, order.id, returned.supplierReturn.id, count.id]]);
    }, { schemaName: testSchema });
    expect(audit.rows.map(row => row.action)).toEqual(expect.arrayContaining([
      'supplier.created',
      'supplier.updated',
      'purchasing.purchase_order_created',
      'purchasing.purchase_order_approved',
      'purchasing.supplier_return_created',
      'inventory.count_reversed'
    ]));
    const overReceiptOrder = await inventory.createPurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      currency: 'KES',
      idempotencyKey: `po-over-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 1, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    });
    await inventory.approvePurchaseOrder({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: overReceiptOrder.id
    });
    const overReceiptCommand = {
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      supplierId: supplier.id,
      purchaseOrderId: overReceiptOrder.id,
      documentNumber: `OVER-${randomUUID().slice(0, 8)}`,
      currency: 'KES',
      idempotencyKey: `over-receipt-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 1.25, unitOfMeasure: 'carton', unitCostMinor: 1_000 }]
    };
    await expect(inventory.receive(overReceiptCommand))
      .rejects.toMatchObject({ name: 'PurchaseOrderQuantityExceededError' });
    const overReceiptApproval = {
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      purchaseOrderId: overReceiptOrder.id,
      reason: 'Supplier delivered an extra quarter carton under the approved invoice',
      idempotencyKey: `over-receipt-approval-${randomUUID()}`,
      lines: [{ productId: product.id, additionalQuantity: 0.25 }]
    };
    await expect(inventory.approvePurchaseOrderOverReceipt?.(overReceiptApproval))
      .resolves.toMatchObject({
        purchaseOrder: { id: overReceiptOrder.id },
        approvals: [expect.objectContaining({
          productId: product.id, additionalQuantity: 0.25, actorId: userA
        })]
      });
    await expect(inventory.approvePurchaseOrderOverReceipt?.(overReceiptApproval))
      .resolves.toMatchObject({ approvals: [expect.objectContaining({ id: expect.any(String) })] });
    const overReceipt = await inventory.receive(overReceiptCommand);
    expect(overReceipt.receiving).toMatchObject({
      purchaseOrderId: overReceiptOrder.id,
      totalCostMinor: 1_250
    });
    await expect(inventory.listPurchaseOrders(businessA, branchA1))
      .resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ id: overReceiptOrder.id, status: 'received' })
      ]));
    const orderIds = [order.id, firstRetry.id, concurrentRetries[0].id, cancelledOrder.id, concurrentOrder.id, rollbackOrder.id, overReceiptOrder.id];
    const countIds = [count.id, openCount.id];
    await withAuthenticatedPostgresBusinessTransaction(admin, authenticatedUserA, branchA1, async client => {
      const receivingIds = await client.query<{ id: string }>(`
        SELECT id FROM receivings
        WHERE business_id = $1 AND branch_id = $2 AND purchase_order_id = ANY($3::text[])
      `, [businessA, branchA1, orderIds]);
      const ids = receivingIds.rows.map(row => row.id);
      const returns = await client.query<{ id: string }>(`
        SELECT id FROM supplier_returns
        WHERE business_id = $1 AND branch_id = $2 AND receiving_id = ANY($3::text[])
      `, [businessA, branchA1, ids]);
      const entityIds = [
        supplier.id, product.id, ...orderIds, ...countIds, ...ids,
        ...returns.rows.map(row => row.id),
        ...(returnSettlement ? [returnSettlement.id] : [])
      ];
      await client.query(
        'DELETE FROM audit_logs WHERE business_id = $1 AND branch_id = $2 AND entity_id = ANY($3::text[])',
        [businessA, branchA1, entityIds]
      );
      await client.query(
        'DELETE FROM stock_movements WHERE business_id = $1 AND branch_id = $2 AND product_id = $3',
        [businessA, branchA1, product.id]
      );
      await client.query(
        'DELETE FROM supplier_return_lines WHERE business_id = $1 AND branch_id = $2 AND supplier_return_id = ANY($3::text[])',
        [businessA, branchA1, returns.rows.map(row => row.id)]
      );
      await client.query(
        'DELETE FROM supplier_return_settlement_reversals WHERE business_id = $1 AND branch_id = $2 AND settlement_id = ANY(SELECT id FROM supplier_return_settlements WHERE supplier_return_id = ANY($3::text[]))',
        [businessA, branchA1, returns.rows.map(row => row.id)]
      );
      await client.query(
        'DELETE FROM supplier_return_settlements WHERE business_id = $1 AND branch_id = $2 AND supplier_return_id = ANY($3::text[])',
        [businessA, branchA1, returns.rows.map(row => row.id)]
      );
      await client.query(
        'DELETE FROM supplier_returns WHERE business_id = $1 AND branch_id = $2 AND id = ANY($3::text[])',
        [businessA, branchA1, returns.rows.map(row => row.id)]
      );
      await client.query(
        'DELETE FROM receiving_lines WHERE business_id = $1 AND branch_id = $2 AND receiving_id = ANY($3::text[])',
        [businessA, branchA1, ids]
      );
      await client.query(
        'DELETE FROM receivings WHERE business_id = $1 AND branch_id = $2 AND id = ANY($3::text[])',
        [businessA, branchA1, ids]
      );
      await client.query(
        'DELETE FROM purchase_order_over_receipt_approvals WHERE business_id = $1 AND branch_id = $2 AND purchase_order_id = ANY($3::text[])',
        [businessA, branchA1, orderIds]
      );
      await client.query(
        'DELETE FROM purchase_order_lines WHERE business_id = $1 AND branch_id = $2 AND purchase_order_id = ANY($3::text[])',
        [businessA, branchA1, orderIds]
      );
      await client.query(
        'DELETE FROM purchase_orders WHERE business_id = $1 AND branch_id = $2 AND id = ANY($3::text[])',
        [businessA, branchA1, orderIds]
      );
      await client.query(
        'DELETE FROM inventory_count_lines WHERE business_id = $1 AND branch_id = $2 AND count_id = ANY($3::text[])',
        [businessA, branchA1, countIds]
      );
      await client.query(
        'DELETE FROM inventory_counts WHERE business_id = $1 AND branch_id = $2 AND id = ANY($3::text[])',
        [businessA, branchA1, countIds]
      );
      await client.query(
        'DELETE FROM inventory_balances WHERE business_id = $1 AND branch_id = $2 AND product_id = $3',
        [businessA, branchA1, product.id]
      );
      await client.query(
        'DELETE FROM product_unit_conversions WHERE business_id = $1 AND product_id = $2',
        [businessA, product.id]
      );
      await client.query(
        'DELETE FROM supplier_payables WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3',
        [businessA, branchA1, supplier.id]
      );
      await client.query(
        'DELETE FROM supplier_products WHERE business_id = $1 AND supplier_id = $2 AND product_id = $3',
        [businessA, supplier.id, product.id]
      );
      await client.query('DELETE FROM parties WHERE business_id = $1 AND id = $2', [businessA, supplier.id]);
      await client.query('DELETE FROM products WHERE business_id = $1 AND id = $2', [businessA, product.id]);
    }, { schemaName: testSchema });
  }, 60_000);

  it('creates draft/settlement workflows under the restricted role', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const inventory = new PostgresInventoryRepository(app, authenticatedUserA, branchA1, testSchema);
    const parties = new PostgresPartyRepository(app, authenticatedUserA, branchA1, testSchema);
    const products = new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema);
    const supplier = await parties.create(businessA, {
      kind: 'supplier',
      name: `Settlement supplier ${randomUUID().slice(0, 6)}`
    });
    const product = await products.create(businessA, {
      name: `Transfer product ${randomUUID().slice(0, 6)}`,
      priceMinor: 1000,
      currency: 'KES'
    });
    await inventory.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: product.id,
      quantityDelta: 10,
      reason: 'Transfer test opening stock',
      idempotencyKey: `transfer-opening-${randomUUID()}`
    });
    const transfer = await inventory.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-draft-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 3 }]
    });
    expect(transfer.transfer).toMatchObject({
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      status: 'draft',
      lines: [{ productId: product.id, quantity: 3 }]
    });
    await expect(inventory.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchB1,
      actorId: userA,
      idempotencyKey: `transfer-cross-business-${randomUUID()}`,
      lines: [{ productId: product.id, quantity: 1 }]
    })).rejects.toThrow();

    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      await client.query(
        'INSERT INTO supplier_payables (id, business_id, branch_id, supplier_id, source_document_id, debit_minor, credit_minor, balance_minor, idempotency_key) VALUES ($1,$2,$3,$4,$5,0,10000,10000,$6)',
        [randomUUID(), businessA, branchA1, supplier.id, 'test-purchase', `payable-${randomUUID()}`]
      );
    }, { schemaName: testSchema });
    const settlement = await inventory.settleSupplierPayable?.({
      businessId: businessA,
      branchId: branchA1,
      supplierId: supplier.id,
      method: 'bank',
      amountMinor: 4000,
      reference: 'BANK-REF-001',
      reason: 'Partial supplier invoice settlement',
      idempotencyKey: `payable-settle-${randomUUID()}`,
      actorId: userA
    });
    expect(settlement).toMatchObject({
      supplierId: supplier.id,
      method: 'bank',
      amountMinor: 4000,
      status: 'posted'
    });
    const replay = await inventory.settleSupplierPayable?.({
      businessId: businessA,
      branchId: branchA1,
      supplierId: supplier.id,
      method: 'bank',
      amountMinor: 4000,
      reference: 'BANK-REF-001',
      reason: 'Partial supplier invoice settlement',
      idempotencyKey: settlement!.idempotencyKey,
      actorId: userA
    });
    expect(replay?.id).toBe(settlement!.id);
    await expect(parties.getById(businessA, supplier.id))
      .resolves.toMatchObject({ supplierBalanceMinor: 6_000 });
    await expect(inventory.settleSupplierPayable?.({
      businessId: businessA,
      branchId: branchA1,
      supplierId: supplier.id,
      method: 'cash',
      amountMinor: 7000,
      idempotencyKey: `payable-excess-${randomUUID()}`,
      actorId: userA
    })).rejects.toThrow();
    const payableReversalKey = `payable-reversal-${randomUUID()}`;
    const payableReversal = await inventory.reverseSupplierPayableSettlement?.({
      businessId: businessA,
      branchId: branchA1,
      settlementId: settlement!.id,
      actorId: userA,
      reason: 'Bank payment was applied to the wrong invoice',
      idempotencyKey: payableReversalKey
    });
    expect(payableReversal).toMatchObject({
      id: settlement!.id,
      status: 'reversed',
      reversedBy: userA
    });
    await expect(inventory.reverseSupplierPayableSettlement?.({
      businessId: businessA,
      branchId: branchA1,
      settlementId: settlement!.id,
      actorId: userA,
      reason: 'Bank payment was applied to the wrong invoice',
      idempotencyKey: payableReversalKey
    })).resolves.toMatchObject({ status: 'reversed', reversedBy: userA });
    await expect(inventory.listSupplierPayableSettlements?.(businessA, branchA1, supplier.id))
      .resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ id: settlement!.id, status: 'reversed' })
      ]));
    await expect(inventory.getSupplierAccountStatement?.(
      businessA, branchA1, supplier.id, { page: 1, pageSize: 10 }
    )).resolves.toMatchObject({ balanceMinor: 10_000 });
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query(
        'UPDATE supplier_payable_settlements SET status = status WHERE business_id = $1 AND id = $2',
        [businessA, settlement!.id]
      ),
      { schemaName: testSchema }
    ));
  }, 60_000);

  it('preserves stock and immutable history across transfer receipt, rejection, replay, and concurrent dispatch', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const source = new PostgresInventoryRepository(app, authenticatedUserA, branchA1, testSchema);
    const destination = new PostgresInventoryRepository(app, authenticatedUserA, branchA2, testSchema);
    const products = new PostgresProductRepository(app, authenticatedUserA, branchA1, testSchema);
    const first = await products.create(businessA, {
      name: `Transfer lifecycle A ${randomUUID().slice(0, 6)}`,
      priceMinor: 100,
      currency: 'KES',
      quantityPrecision: 3
    });
    const second = await products.create(businessA, {
      name: `Transfer lifecycle B ${randomUUID().slice(0, 6)}`,
      priceMinor: 200,
      currency: 'KES',
      quantityPrecision: 3
    });
    for (const [productId, quantity] of [[first.id, 10], [second.id, 5]] as const) {
      await source.adjust({
        businessId: businessA,
        branchId: branchA1,
        actorId: userA,
        productId,
        quantityDelta: quantity,
        reason: 'Opening transfer test stock',
        idempotencyKey: `transfer-stock-${randomUUID()}`
      });
    }

    const created = await source.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-lifecycle-${randomUUID()}`,
      lines: [
        { productId: first.id, quantity: 5 },
        { productId: second.id, quantity: 2 }
      ]
    });
    expect(created.transfer.status).toBe('draft');
    expect((await source.listBalances(businessA, branchA1))
      .find(balance => balance.productId === first.id)?.onHand).toBe(10);
    await source.submitStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: created.transfer.id, actorId: userA
    });
    await source.approveStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: created.transfer.id, actorId: userA
    });
    await source.dispatchStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: created.transfer.id, actorId: userA
    });
    await expect(source.dispatchStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: created.transfer.id, actorId: userA
    })).rejects.toMatchObject({ name: 'StockTransferStateError' });
    expect((await source.listBalances(businessA, branchA1))
      .find(balance => balance.productId === first.id)?.onHand).toBe(5);

    const inTransitAfterDispatch = await withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query<{ product_id: string; quantity: string }>(`
        SELECT product_id, quantity::text FROM stock_in_transit
        WHERE business_id = $1 AND branch_id = $2
      `, [businessA, branchA1]),
      { schemaName: testSchema }
    );
    expect(inTransitAfterDispatch.rows).toEqual(expect.arrayContaining([
      { product_id: first.id, quantity: '5.000' },
      { product_id: second.id, quantity: '2.000' }
    ]));

    await expect(destination.receiveStockTransfer({
      businessId: businessA,
      branchId: branchA2,
      transferId: created.transfer.id,
      actorId: userA,
      idempotencyKey: `transfer-no-reason-${randomUUID()}`,
      lines: [{ productId: first.id, acceptedQuantity: 0, rejectedQuantity: 1 }]
    })).rejects.toMatchObject({ name: 'StockTransferStateError' });

    const firstReceiptCommand = {
      businessId: businessA,
      branchId: branchA2,
      transferId: created.transfer.id,
      actorId: userA,
      idempotencyKey: `transfer-receipt-${randomUUID()}`,
      rejectionReason: 'Damaged in transit',
      lines: [
        { productId: first.id, acceptedQuantity: 1, rejectedQuantity: 1 },
        { productId: second.id, acceptedQuantity: 1, rejectedQuantity: 0 }
      ]
    };
    const firstReceipt = await destination.receiveStockTransfer(firstReceiptCommand);
    expect(firstReceipt.transfer.status).toBe('partially_received');
    expect((await source.listBalances(businessA, branchA1))
      .find(balance => balance.productId === first.id)?.onHand).toBe(6);
    expect((await destination.listBalances(businessA, branchA2))
      .find(balance => balance.productId === first.id)?.onHand).toBe(1);
    const inTransitAfterPartial = await withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query<{ product_id: string; quantity: string }>(`
        SELECT product_id, quantity::text FROM stock_in_transit
        WHERE business_id = $1 AND branch_id = $2
      `, [businessA, branchA1]),
      { schemaName: testSchema }
    );
    expect(inTransitAfterPartial.rows).toEqual(expect.arrayContaining([
      { product_id: first.id, quantity: '3.000' },
      { product_id: second.id, quantity: '1.000' }
    ]));

    const secondReceipt = await destination.receiveStockTransfer({
      businessId: businessA,
      branchId: branchA2,
      transferId: created.transfer.id,
      actorId: userA,
      idempotencyKey: `transfer-receipt-${randomUUID()}`,
      rejectionReason: 'One more damaged unit',
      lines: [
        { productId: first.id, acceptedQuantity: 2, rejectedQuantity: 1 },
        { productId: second.id, acceptedQuantity: 1, rejectedQuantity: 0 }
      ]
    });
    expect(secondReceipt.transfer.status).toBe('completed');
    expect(secondReceipt.transfer.receipts).toHaveLength(2);
    expect((await source.listBalances(businessA, branchA1))
      .find(balance => balance.productId === first.id)?.onHand).toBe(7);
    expect((await destination.listBalances(businessA, branchA2))
      .find(balance => balance.productId === first.id)?.onHand).toBe(3);
    const inTransitAfterCompletion = await withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query<{ quantity: string }>(`
        SELECT quantity::text FROM stock_in_transit
        WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
      `, [businessA, branchA1, first.id]),
      { schemaName: testSchema }
    );
    expect(inTransitAfterCompletion.rows[0]?.quantity).toBe('0.000');
    const replay = await destination.receiveStockTransfer(firstReceiptCommand);
    expect(replay.receipt.id).toBe(firstReceipt.receipt.id);
    expect(replay.receipt.createdAt).toBe(firstReceipt.receipt.createdAt);
    await expect(destination.receiveStockTransfer({
      ...firstReceiptCommand,
      idempotencyKey: `transfer-duplicate-accept-${randomUUID()}`,
      rejectionReason: undefined,
      lines: [{ productId: first.id, acceptedQuantity: 1, rejectedQuantity: 0 }]
    })).rejects.toMatchObject({ name: 'StockTransferStateError' });
    await expect(withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA2,
      client => client.query(
        'UPDATE stock_transfer_lines SET product_name = product_name WHERE business_id = $1 AND transfer_id = $2',
        [businessA, created.transfer.id]
      ),
      { schemaName: testSchema }
    )).rejects.toThrow();

    const nextTransfer = await source.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-concurrent-${randomUUID()}`,
      lines: [{ productId: first.id, quantity: 2 }]
    });
    await source.submitStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: nextTransfer.transfer.id, actorId: userA
    });
    await source.approveStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: nextTransfer.transfer.id, actorId: userA
    });
    const concurrentDispatches = await Promise.allSettled([
      source.dispatchStockTransfer?.({
        businessId: businessA, branchId: branchA1, transferId: nextTransfer.transfer.id, actorId: userA
      }),
      source.dispatchStockTransfer?.({
        businessId: businessA, branchId: branchA1, transferId: nextTransfer.transfer.id, actorId: userA
      })
    ]);
    expect(concurrentDispatches.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(concurrentDispatches.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect((await source.listBalances(businessA, branchA1))
      .find(balance => balance.productId === first.id)?.onHand).toBe(5);
    const branchRestrictedPrincipal = await authenticateTrustedUser({
      authenticate: async () => ({ ...identityA, branchIds: [branchA1] })
    }, 'test-token');
    if (!branchRestrictedPrincipal) throw new Error('The restricted transfer identity was not verified.');
    const sourceOnlyRepository = new PostgresInventoryRepository(
      app, branchRestrictedPrincipal, branchA1, testSchema
    );
    await expect(sourceOnlyRepository.receiveStockTransfer({
      businessId: businessA,
      branchId: branchA1,
      transferId: nextTransfer.transfer.id,
      actorId: userA,
      idempotencyKey: `unauthorized-transfer-receipt-${randomUUID()}`,
      lines: [{ productId: first.id, acceptedQuantity: 1, rejectedQuantity: 0 }]
    })).rejects.toMatchObject({ name: 'StockTransferBranchMismatchError' });

    const insufficientTransfer = await source.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-insufficient-${randomUUID()}`,
      lines: [{ productId: first.id, quantity: 100 }]
    });
    await source.submitStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: insufficientTransfer.transfer.id, actorId: userA
    });
    await source.approveStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: insufficientTransfer.transfer.id, actorId: userA
    });
    await expect(source.dispatchStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: insufficientTransfer.transfer.id, actorId: userA
    })).rejects.toMatchObject({ name: 'InsufficientStockError' });

    const rejectedTransfer = await source.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-full-rejection-${randomUUID()}`,
      lines: [{ productId: first.id, quantity: 1 }]
    });
    await source.submitStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: rejectedTransfer.transfer.id, actorId: userA
    });
    await source.approveStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: rejectedTransfer.transfer.id, actorId: userA
    });
    await source.dispatchStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: rejectedTransfer.transfer.id, actorId: userA
    });
    const destinationBeforeRejection = (await destination.listBalances(businessA, branchA2))
      .find(balance => balance.productId === first.id)?.onHand;
    const fullyRejected = await destination.receiveStockTransfer({
      businessId: businessA,
      branchId: branchA2,
      transferId: rejectedTransfer.transfer.id,
      actorId: userA,
      idempotencyKey: `transfer-full-rejection-receipt-${randomUUID()}`,
      rejectionReason: 'The entire shipment was damaged',
      lines: [{ productId: first.id, acceptedQuantity: 0, rejectedQuantity: 1 }]
    });
    expect(fullyRejected.transfer.status).toBe('completed');
    expect((await source.listBalances(businessA, branchA1))
      .find(balance => balance.productId === first.id)?.onHand).toBe(5);
    expect((await destination.listBalances(businessA, branchA2))
      .find(balance => balance.productId === first.id)?.onHand).toBe(destinationBeforeRejection);

    const concurrentReceiptTransfer = await source.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-concurrent-receipt-${randomUUID()}`,
      lines: [{ productId: first.id, quantity: 1 }]
    });
    await source.submitStockTransfer?.({
      businessId: businessA, branchId: branchA1,
      transferId: concurrentReceiptTransfer.transfer.id, actorId: userA
    });
    await source.approveStockTransfer?.({
      businessId: businessA, branchId: branchA1,
      transferId: concurrentReceiptTransfer.transfer.id, actorId: userA
    });
    await source.dispatchStockTransfer?.({
      businessId: businessA, branchId: branchA1,
      transferId: concurrentReceiptTransfer.transfer.id, actorId: userA
    });
    const concurrentReceiptCommand = {
      businessId: businessA,
      branchId: branchA2,
      transferId: concurrentReceiptTransfer.transfer.id,
      actorId: userA,
      idempotencyKey: `transfer-concurrent-accept-${randomUUID()}`,
      lines: [{ productId: first.id, acceptedQuantity: 1, rejectedQuantity: 0 }]
    };
    const concurrentReceipts = await Promise.all([
      destination.receiveStockTransfer(concurrentReceiptCommand),
      destination.receiveStockTransfer(concurrentReceiptCommand)
    ]);
    expect(concurrentReceipts[0]?.receipt.id).toBe(concurrentReceipts[1]?.receipt.id);
    expect((await destination.listBalances(businessA, branchA2))
      .find(balance => balance.productId === first.id)?.onHand).toBe((destinationBeforeRejection ?? 0) + 1);

    const cancellableTransfer = await source.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-cancel-draft-${randomUUID()}`,
      lines: [{ productId: first.id, quantity: 1 }]
    });
    await expect(source.cancelStockTransfer?.({
      businessId: businessA,
      branchId: branchA1,
      transferId: cancellableTransfer.transfer.id,
      actorId: userA,
      reason: 'The request was entered in error'
    })).resolves.toMatchObject({ status: 'cancelled' });

    const rollbackProducts = await Promise.all([0, 1].map(index => products.create(businessA, {
      name: `Transfer rollback ${index} ${randomUUID().slice(0, 6)}`,
      priceMinor: 100,
      currency: 'KES'
    })));
    const orderedRollbackProducts = rollbackProducts.sort((left, right) => left.id.localeCompare(right.id));
    const stockedProduct = orderedRollbackProducts[0];
    if (!stockedProduct) throw new Error('The transfer rollback product was not created.');
    await source.adjust({
      businessId: businessA,
      branchId: branchA1,
      actorId: userA,
      productId: stockedProduct.id,
      quantityDelta: 1,
      reason: 'Opening rollback stock',
      idempotencyKey: `transfer-rollback-stock-${randomUUID()}`
    });
    const rollbackTransfer = await source.createStockTransfer({
      businessId: businessA,
      sourceBranchId: branchA1,
      destinationBranchId: branchA2,
      actorId: userA,
      idempotencyKey: `transfer-rollback-${randomUUID()}`,
      lines: orderedRollbackProducts.map(product => ({ productId: product.id, quantity: 1 }))
    });
    await source.submitStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: rollbackTransfer.transfer.id, actorId: userA
    });
    await source.approveStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: rollbackTransfer.transfer.id, actorId: userA
    });
    await expect(source.dispatchStockTransfer?.({
      businessId: businessA, branchId: branchA1, transferId: rollbackTransfer.transfer.id, actorId: userA
    })).rejects.toThrow();
    expect((await source.listBalances(businessA, branchA1))
      .find(balance => balance.productId === stockedProduct.id)?.onHand).toBe(1);
    const rolledBackMovements = await withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query<{ count: string }>(`
        SELECT count(*)::text AS count FROM stock_movements
        WHERE business_id = $1 AND source_document_id = $2
          AND movement_type = 'transfer_dispatch'
      `, [businessA, rollbackTransfer.transfer.id]),
      { schemaName: testSchema }
    );
    expect(rolledBackMovements.rows[0]?.count).toBe('0');
  }, 60_000);

  it('blocks cross-branch reads and writes', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');

    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const ownBranch = await client.query('SELECT branch_id FROM inventory_balances');
      expect(ownBranch.rowCount).toBeGreaterThan(0);
      expect(ownBranch.rows.every(row => row.branch_id === branchA1)).toBe(true);

      const crossBranch = await client.query(
        'SELECT branch_id FROM inventory_balances WHERE branch_id = $1',
        [branchA2]
      );
      expect(crossBranch.rowCount).toBe(0);
    }, { schemaName: testSchema });
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query(
        'INSERT INTO inventory_balances (business_id, branch_id, product_id, on_hand) VALUES ($1, $2, $3, 1)',
        [businessA, branchA2, productA]
      ),
      { schemaName: testSchema }
    ));
    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const crossUpdate = await client.query(
        'UPDATE inventory_balances SET on_hand = on_hand + 1 WHERE branch_id = $1',
        [branchA2]
      );
      expect(crossUpdate.rowCount).toBe(0);
    }, { schemaName: testSchema });
  }, 30_000);

  it('isolates nullable-branch categories and sync rows without permissive-policy overlap', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const tables = {
      categories: {
        update: 'UPDATE categories SET name = name WHERE branch_id = $1',
        insert: 'INSERT INTO categories (id, business_id, branch_id, name) VALUES ($1, $2, $3, $4)'
      },
      audit_logs: {
        update: 'UPDATE audit_logs SET action = action WHERE branch_id = $1',
        insert: `INSERT INTO audit_logs (id, business_id, branch_id, actor_id, action, entity_type, outcome)
                 VALUES ($1, $2, $3, $4, 'test', 'record', 'success')`
      },
      sync_outbox: {
        update: 'UPDATE sync_outbox SET state = state WHERE branch_id = $1',
        insert: `INSERT INTO sync_outbox (id, business_id, branch_id, event_id, event_type, payload, payload_hash)
                 VALUES ($1, $2, $3, $4, 'branch.event', '{}'::jsonb, repeat('1', 64))`
      },
      sync_inbox: {
        update: 'UPDATE sync_inbox SET status = status WHERE branch_id = $1',
        insert: `INSERT INTO sync_inbox (id, business_id, branch_id, event_id, event_type, payload, payload_hash)
                 VALUES ($1, $2, $3, $4, 'branch.event', '{}'::jsonb, repeat('2', 64))`
      }
    };

    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      for (const [table, statements] of Object.entries(tables)) {
        const visible = await client.query<{ branch_id: string | null }>(
          `SELECT branch_id FROM ${table} ORDER BY branch_id NULLS FIRST`
        );
        expect(visible.rows.some(row => row.branch_id === null)).toBe(true);
        expect(visible.rows.some(row => row.branch_id === branchA1)).toBe(true);
        expect(visible.rows.every(row =>
          row.branch_id === null || row.branch_id === branchA1
        )).toBe(true);

        const crossBranch = await client.query(
          `SELECT id FROM ${table} WHERE branch_id = $1`,
          [branchA2]
        );
        expect(crossBranch.rowCount).toBe(0);

        const crossBusiness = await client.query(
          `SELECT id FROM ${table} WHERE business_id = $1`,
          [businessB]
        );
        expect(crossBusiness.rowCount).toBe(0);

        if (table !== 'audit_logs') {
          expect((await client.query(statements.update, [branchA2])).rowCount).toBe(0);
        }
      }
    }, { schemaName: testSchema });

    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query('UPDATE audit_logs SET action = action WHERE business_id = $1', [businessA]),
      { schemaName: testSchema }
    ));
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query('DELETE FROM audit_logs WHERE business_id = $1', [businessA]),
      { schemaName: testSchema }
    ));

    for (const [table, statements] of Object.entries(tables)) {
      const values = table === 'categories'
        ? [randomUUID(), businessA, branchA2, 'Denied branch category']
        : table === 'audit_logs'
          ? [randomUUID(), businessA, branchA2, userA]
        : [randomUUID(), businessA, branchA2, randomUUID()];
      await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
        app,
        authenticatedUserA,
        branchA1,
        client => client.query(statements.insert, values),
        { schemaName: testSchema }
      ));
    }
  }, 30_000);

  it('does not leak tenant context across pooled connections', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');

    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserA, branchA1, async client => {
      const rows = await client.query<{ id: string }>('SELECT id FROM businesses');
      expect(rows.rows).toEqual([{ id: businessA }]);
    }, { schemaName: testSchema });

    await withAuthenticatedPostgresBusinessTransaction(app, authenticatedUserB, branchB1, async client => {
      const rows = await client.query<{ id: string }>('SELECT id FROM businesses');
      expect(rows.rows).toEqual([{ id: businessB }]);
    }, { schemaName: testSchema });

    const missingContext = await app.query<{ id: string }>('SELECT id FROM businesses');
    expect(missingContext.rowCount).toBe(0);
  }, 30_000);

  it('does not allow the restricted application role to create schema objects', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    await expect(app.query('CREATE TABLE app_role_ddl_must_be_denied (id integer)'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT migration_id FROM _biasharaone_schema_migrations'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT branch_id FROM user_branch_assignments'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT branch_id FROM business_membership_role_branches'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT token_hash FROM identity_invitations'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT token_hash FROM password_recovery_requests'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT key_hash FROM password_recovery_rate_limits'))
      .rejects.toMatchObject({ code: '42501' });
    const admin = adminPool;
    if (!admin) throw new Error('PostgreSQL admin pool was not initialized.');
    const membershipPrivileges = await admin.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(`
      SELECT has_table_privilege('biashara_test_app', $1, 'SELECT') AS can_select,
             has_table_privilege('biashara_test_app', $1, 'INSERT') AS can_insert,
             has_table_privilege('biashara_test_app', $1, 'UPDATE') AS can_update,
             has_table_privilege('biashara_test_app', $1, 'DELETE') AS can_delete
    `, [`${testSchema}.user_branch_assignments`]);
    expect(membershipPrivileges.rows[0]).toEqual({
      can_select: false,
      can_insert: false,
      can_update: false,
      can_delete: false
    });
    await expectPermissionDenied(() => withAuthenticatedPostgresBusinessTransaction(
      app,
      authenticatedUserA,
      branchA1,
      client => client.query(
        'INSERT INTO user_branch_assignments (business_id, user_id, branch_id) VALUES ($1, $2, $3)',
        [businessA, userA, branchA2]
      ),
      { schemaName: testSchema }
    ));
  }, 60_000);

  it('exposes no views or set-returning security-definer functions to bypass RLS', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const admin = adminPool;
    if (!admin) throw new Error('PostgreSQL admin pool was not initialized.');

    const views = await app.query<{ viewname: string }>(
      'SELECT viewname FROM pg_views WHERE schemaname = $1',
      [testSchema]
    );
    expect(views.rows).toEqual([]);

    const functions = await app.query<{ proname: string; returns_set: boolean }>(`
      SELECT p.proname, p.proretset AS returns_set
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND p.prosecdef
    `, [testSchema]);
    expect(functions.rows.map(functionInfo => functionInfo.proname).sort()).toEqual([
      'accept_biasharaone_invitation',
      'authenticate_biasharaone_login',
      'can_biasharaone_assign_invitation_role',
      'can_biasharaone_invite_branches',
      'complete_biasharaone_password_recovery',
      'create_biasharaone_business_owner',
      'create_biasharaone_invitation',
      'fail_biasharaone_invitation_delivery',
      'finalize_biasharaone_invitation_delivery',
      'get_biasharaone_login_salt',
      'has_biasharaone_branch_access',
      'has_biasharaone_business_access',
      'has_biasharaone_user_assignment',
      'is_biasharaone_setup_required',
      'list_biasharaone_branches',
      'list_biasharaone_custom_roles',
      'list_biasharaone_invitation_branches',
      'list_biasharaone_invitation_roles',
      'list_biasharaone_invitations',
      'list_biasharaone_member_role_assignment',
      'list_biasharaone_members',
      'manage_biasharaone_branch',
      'manage_biasharaone_custom_role',
      'manage_biasharaone_member',
      'manage_biasharaone_member_role_assignment',
      'prepare_biasharaone_invitation_resend',
      'request_biasharaone_password_recovery',
      'resolve_biasharaone_authorization',
      'resolve_biasharaone_session',
      'revoke_biasharaone_invitation',
      'revoke_biasharaone_session',
      'set_biasharaone_context',
      'sync_biasharaone_business_membership',
      'update_biasharaone_recovery_delivery',
      'update_biasharaone_recovery_notification',
      'verify_biasharaone_migration_state'
    ]);
    expect(functions.rows.every(functionInfo => !functionInfo.returns_set)).toBe(true);

    const securityDefinerAudit = await admin.query<{
      name: string;
      owner: string;
      function_config: string[] | null;
      public_execute: boolean;
      app_execute: boolean;
      definition: string;
    }>(`
      SELECT p.proname AS name,
             pg_get_userbyid(p.proowner) AS owner,
             p.proconfig AS function_config,
             EXISTS (
               SELECT 1
               FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) privilege
               WHERE privilege.grantee = 0 AND privilege.privilege_type = 'EXECUTE'
             ) AS public_execute,
             has_function_privilege('biashara_test_app', p.oid, 'EXECUTE') AS app_execute,
             pg_get_functiondef(p.oid) AS definition
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND p.prosecdef
    `, [testSchema]);
    expect(securityDefinerAudit.rows).toHaveLength(36);
    for (const fn of securityDefinerAudit.rows) {
      expect(fn.owner).toBe('biashara_test_admin');
      expect(fn.public_execute).toBe(false);
      expect(fn.app_execute).toBe(![
        'sync_biasharaone_business_membership',
        'can_biasharaone_assign_invitation_role',
        'can_biasharaone_invite_branches'
      ].includes(fn.name));
      expect(fn.function_config?.some(setting =>
        setting.includes(testSchema) && setting.includes('pg_catalog')
      )).toBe(true);
      expect(fn.definition).not.toMatch(/\bEXECUTE\b/i);
    }
  });

  it('authenticates, scopes, expires and revokes sessions through restricted-role functions', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    const admin = adminPool;
    if (!admin) throw new Error('PostgreSQL admin pool was not initialized.');

    const auth = new PostgresAuthService(app, testSchema);
    const ownerInput = {
      businessName: 'Authentication Test Business',
      fullName: 'Authentication Owner',
      email: `postgres-auth-${randomUUID()}@test.invalid`,
      password: 'a-strong-integration-password'
    };

    expect(await auth.isSetupRequired()).toBe(true);
    const setup = await auth.setupOwner(ownerInput);
    expect(setup).toEqual({
      status: 'accepted',
      message: 'Registration request received. You can now try signing in.'
    });
    expect(await auth.isSetupRequired()).toBe(false);
    await expect(auth.setupOwner({
      ...ownerInput,
      email: `second-setup-${randomUUID()}@test.invalid`
    })).rejects.toMatchObject({ name: 'ResourceConflictError' });

    const setupIdentity = await admin.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [ownerInput.email]
    );
    expect(setupIdentity.rows).toHaveLength(1);
    const setupSessions = await admin.query<{ session_count: number }>(
      'SELECT count(*)::integer AS session_count FROM sessions WHERE user_id = $1',
      [setupIdentity.rows[0]?.id]
    );
    expect(setupSessions.rows[0]?.session_count).toBe(0);

    const setupLogin = await auth.login(ownerInput);
    expect(setupLogin.user.email).toBe(ownerInput.email);
    expect(setupLogin.user.role).toBe('owner');
    expect(setupLogin.user.branchIds).toHaveLength(1);
    expect(await auth.authenticate(setupLogin.token)).toEqual(setupLogin.user);
    await auth.logout(setupLogin.token);
    expect(await auth.authenticate(setupLogin.token)).toBeNull();

    const loginSession = await auth.login(ownerInput);
    expect(loginSession.user).toEqual(setupLogin.user);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(auth.login(
          { ...ownerInput, password: 'incorrect-password' },
          { clientIp: '203.0.113.17' }
        )).rejects.toMatchObject({
          name: 'AuthenticationError',
          message: 'Email or password is incorrect.'
        });
      }
      const event = JSON.parse(String(warning.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(event).toMatchObject({ event: 'postgres_auth_login_failed' });
      expect(JSON.stringify(event)).not.toContain(ownerInput.email);
      expect(JSON.stringify(event)).not.toContain('incorrect-password');
      expect(JSON.stringify(event)).not.toContain(loginSession.token);
    } finally {
      warning.mockRestore();
    }

    const throttleState = await admin.query<{ failed_attempts: number; delay_seconds: number }>(
      `SELECT failed_attempts,
              EXTRACT(EPOCH FROM (next_allowed_at - last_seen_at))::float8 AS delay_seconds
       FROM auth_login_attempts WHERE email = $1`,
      [ownerInput.email]
    );
    expect(throttleState.rows[0]?.failed_attempts).toBe(3);
    expect(throttleState.rows[0]?.delay_seconds).toBeGreaterThanOrEqual(1.9);
    await expect(auth.login(ownerInput, { clientIp: '198.51.100.10' }))
      .rejects.toMatchObject({ name: 'AuthenticationError', message: 'Email or password is incorrect.' });
    await new Promise(resolve => setTimeout(resolve, 2_100));
    await expect(auth.login(
      { ...ownerInput, password: 'incorrect-password' },
      { clientIp: '198.51.100.10' }
    )).rejects.toMatchObject({ name: 'AuthenticationError', message: 'Email or password is incorrect.' });
    const progressiveDelay = await admin.query<{ failed_attempts: number; delay_seconds: number }>(
      `SELECT failed_attempts,
              EXTRACT(EPOCH FROM (next_allowed_at - last_seen_at))::float8 AS delay_seconds
       FROM auth_login_attempts WHERE email = $1`,
      [ownerInput.email]
    );
    expect(progressiveDelay.rows[0]?.failed_attempts).toBe(4);
    expect(progressiveDelay.rows[0]?.delay_seconds).toBeGreaterThanOrEqual(1.9);
    await expect(auth.login(ownerInput, { clientIp: '198.51.100.10' }))
      .rejects.toMatchObject({ name: 'AuthenticationError', message: 'Email or password is incorrect.' });
    await new Promise(resolve => setTimeout(resolve, 2_100));
    await expect(auth.login(
      { ...ownerInput, password: 'incorrect-password' },
      { clientIp: '198.51.100.10' }
    )).rejects.toMatchObject({ name: 'AuthenticationError', message: 'Email or password is incorrect.' });
    const laterProgressiveDelay = await admin.query<{ failed_attempts: number; delay_seconds: number }>(
      `SELECT failed_attempts,
              EXTRACT(EPOCH FROM (next_allowed_at - last_seen_at))::float8 AS delay_seconds
       FROM auth_login_attempts WHERE email = $1`,
      [ownerInput.email]
    );
    expect(laterProgressiveDelay.rows[0]?.failed_attempts).toBe(5);
    expect(laterProgressiveDelay.rows[0]?.delay_seconds).toBeGreaterThanOrEqual(3.9);
    await expect(auth.login(ownerInput, { clientIp: '198.51.100.10' }))
      .rejects.toMatchObject({ name: 'AuthenticationError', message: 'Email or password is incorrect.' });
    await new Promise(resolve => setTimeout(resolve, 4_100));
    const recoveredSession = await auth.login(ownerInput, { clientIp: '198.51.100.10' });
    expect(recoveredSession.user).toEqual(setupLogin.user);
    const resetAttempts = await admin.query<{ failed_attempts: number; delayed: boolean }>(
      'SELECT failed_attempts, COALESCE(next_allowed_at > now(), false) AS delayed FROM auth_login_attempts WHERE email = $1',
      [ownerInput.email]
    );
    expect(resetAttempts.rows[0]).toEqual({ failed_attempts: 0, delayed: false });

    const loginTokenHash = createHash('sha256').update(recoveredSession.token).digest('hex');
    await admin.query(
      'UPDATE sessions SET expires_at = now() - interval \'1 second\' WHERE token_hash = $1',
      [loginTokenHash]
    );
    expect(await auth.authenticate(recoveredSession.token)).toBeNull();

    const registrationInput = {
      ...ownerInput,
      email: `postgres-register-${randomUUID()}@test.invalid`
    };
    const registration = await auth.registerBusiness(registrationInput);
    expect(registration).toEqual({
      status: 'accepted',
      message: 'Registration request received. You can now try signing in.'
    });

    const duplicateRegistration = await auth.registerBusiness({
      ...registrationInput,
      businessName: 'Duplicate Registration Business',
      password: 'a-different-strong-password'
    });
    expect(duplicateRegistration).toEqual(registration);

    const registeredIdentity = await admin.query<{ id: string; business_id: string }>(
      'SELECT id, business_id FROM users WHERE email = $1',
      [registrationInput.email]
    );
    expect(registeredIdentity.rows).toHaveLength(1);
    expect(registeredIdentity.rows[0]?.business_id).not.toBe(setupLogin.user.businessId);
    const duplicateBusinesses = await admin.query<{ business_count: number }>(
      'SELECT count(*)::integer AS business_count FROM businesses WHERE name = $1',
      ['Duplicate Registration Business']
    );
    expect(duplicateBusinesses.rows[0]?.business_count).toBe(0);
    const registrationSessions = await admin.query<{ session_count: number }>(
      'SELECT count(*)::integer AS session_count FROM sessions WHERE user_id = $1',
      [registeredIdentity.rows[0]?.id]
    );
    expect(registrationSessions.rows[0]?.session_count).toBe(0);

    const registeredLogin = await auth.login(registrationInput);
    expect(registeredLogin.user.email).toBe(registrationInput.email);
    await expect(auth.login({
      ...registrationInput,
      password: 'a-different-strong-password'
    })).rejects.toMatchObject({ name: 'AuthenticationError' });

    await admin.query(
      'DELETE FROM user_branch_assignments WHERE business_id = $1 AND user_id = $2',
      [registeredLogin.user.businessId, registeredLogin.user.id]
    );
    expect(await auth.authenticate(registeredLogin.token)).toBeNull();

    const identityPrivileges = await admin.query<{
      users_select: boolean;
      sessions_select: boolean;
      login_attempts_select: boolean;
      login_attempts_insert: boolean;
      ip_attempts_select: boolean;
    }>(`
      SELECT has_table_privilege('biashara_test_app', $1, 'SELECT') AS users_select,
             has_table_privilege('biashara_test_app', $2, 'SELECT') AS sessions_select,
             has_table_privilege('biashara_test_app', $3, 'SELECT') AS login_attempts_select,
             has_table_privilege('biashara_test_app', $3, 'INSERT') AS login_attempts_insert,
             has_table_privilege('biashara_test_app', $4, 'SELECT') AS ip_attempts_select
    `, [
      `${testSchema}.users`,
      `${testSchema}.sessions`,
      `${testSchema}.auth_login_attempts`,
      `${testSchema}.auth_login_ip_attempts`
    ]);
    expect(identityPrivileges.rows[0]).toEqual({
      users_select: false,
      sessions_select: false,
      login_attempts_select: false,
      login_attempts_insert: false,
      ip_attempts_select: false
    });
  }, 60_000);

  it('shares IP throttling across restricted API pools and concurrent login attempts', async () => {
    const app = appPool;
    if (!app) throw new Error('PostgreSQL application pool was not initialized.');
    if (!process.env.POSTGRES_TEST_URL) {
      throw new Error('POSTGRES_TEST_URL is required for restricted application assertions.');
    }

    const secondaryAppPool = new Pool({
      connectionString: process.env.POSTGRES_TEST_URL,
      options: `-c search_path=${testSchema}`,
      max: 3
    });
    try {
      const results = await Promise.all(Array.from({ length: 25 }, async (_, index) => {
        const pool = index % 2 === 0 ? app : secondaryAppPool;
        const challenge = await pool.query<{ login_challenge: { rateLimited: boolean } }>(
          `SELECT "${testSchema}".get_biasharaone_login_salt($1, $2::inet) AS login_challenge`,
          [`parallel-${randomUUID()}@test.invalid`, '198.51.100.44']
        );
        return challenge.rows[0]?.login_challenge.rateLimited;
      }));
      expect(results.filter(rateLimited => rateLimited === false)).toHaveLength(20);
      expect(results.filter(rateLimited => rateLimited === true)).toHaveLength(5);

      const admin = adminPool;
      if (!admin) throw new Error('PostgreSQL admin pool was not initialized.');
      const savedLimit = await admin.query<{ attempt_count: number; blocked: boolean }>(
        'SELECT attempt_count, blocked_until > now() AS blocked FROM auth_login_ip_attempts WHERE client_ip = $1::inet',
        ['198.51.100.44']
      );
      expect(savedLimit.rows[0]).toMatchObject({ attempt_count: 21, blocked: true });
    } finally {
      await secondaryAppPool.end();
    }
  }, 30_000);

  it('creates, rotates and consumes restricted invitations and one-time recovery tokens using the runtime role', async () => {
    const app = appPool;
    const admin = adminPool;
    if (!app || !admin) throw new Error('PostgreSQL test pools were not initialized.');
    const email = `identity-${randomUUID()}@test.invalid`;
    const provider = new CapturingEmailDeliveryProvider();
    const workflows = new PostgresIdentityWorkflowService(app, provider, {
      schemaName: testSchema,
      rateLimitSecret: 'integration-rate-limit-secret-long-enough'
    });
    const role = await new PostgresCustomRoleRepository(
      app,
      authenticatedUserA,
      branchA1,
      testSchema
    ).create(userA, {
      name: `Invitation role ${randomUUID().slice(0, 8)}`,
      description: 'Restricted integration invitation role',
      permissions: ['catalogue:read']
    });

    const first = await workflows.createInvitation(authenticatedUserA, branchA1, {
      email,
      fullName: 'Invited Test Member',
      roleId: role.id,
      branchIds: [branchA1]
    });
    const firstToken = first.previewToken;
    expect(firstToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const persistedInvite = await admin.query<{ token_hash: string; status: string }>(
      `SELECT token_hash,status FROM "${testSchema}".identity_invitations WHERE id=$1`,
      [first.invitation.id]
    );
    expect(persistedInvite.rows[0]).toMatchObject({
      token_hash: createHash('sha256').update(firstToken!).digest('hex'),
      status: 'pending'
    });
    expect(persistedInvite.rows[0]?.token_hash).not.toBe(firstToken);

    const resent = await workflows.resendInvitation(authenticatedUserA, branchA1, first.invitation.id);
    expect(resent.previewToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(resent.previewToken).not.toBe(firstToken);
    await expect(workflows.acceptInvitation(firstToken!, undefined, 'an-invitation-password'))
      .rejects.toBeInstanceOf(IdentityInvitationError);
    await expect(workflows.acceptInvitation(resent.previewToken!, authenticatedUserA))
      .rejects.toBeInstanceOf(IdentityInvitationError);

    const accepted = await workflows.acceptInvitation(resent.previewToken!, undefined, 'an-invitation-password');
    expect(accepted.user).toMatchObject({
      email,
      fullName: 'Invited Test Member',
      role: 'member',
      branchIds: [branchA1]
    });
    expect(accepted.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(workflows.acceptInvitation(resent.previewToken!, undefined, 'an-invitation-password'))
      .rejects.toBeInstanceOf(IdentityInvitationError);
    const auth = new PostgresAuthService(app, testSchema);
    const acceptedSession = await auth.authenticate(accepted.token!);
    expect(acceptedSession).toMatchObject({ email, branchIds: [branchA1] });
    const acceptedPrincipal = await verifyTestIdentity(acceptedSession!);
    await expect(withAuthenticatedPostgresBusinessTransaction(
      app,
      acceptedPrincipal,
      branchA2,
      client => client.query('SELECT id FROM businesses'),
      { schemaName: testSchema }
    )).rejects.toThrow();

    const expiredInvitation = await workflows.createInvitation(authenticatedUserA, branchA1, {
      email: `expired-${randomUUID()}@test.invalid`,
      fullName: 'Expired Test Member',
      roleId: role.id,
      branchIds: [branchA1]
    });
    await admin.query(
      `UPDATE "${testSchema}".identity_invitations SET status='expired',expires_at=now()-interval '1 minute' WHERE id=$1`,
      [expiredInvitation.invitation.id]
    );
    await expect(workflows.acceptInvitation(expiredInvitation.previewToken!, undefined, 'an-expired-password'))
      .rejects.toBeInstanceOf(IdentityInvitationError);

    const recoveryMessageStart = provider.getCapturedMessages().length;
    await workflows.requestPasswordRecovery(email, '198.51.100.27');
    const recoveryMessage = provider.getCapturedMessages().slice(recoveryMessageStart)
      .find(message => message.subject === 'Reset your BiasharaOne password');
    expect(recoveryMessage).toBeDefined();
    if (!recoveryMessage) throw new Error('Password recovery email was not captured.');
    let recoveryToken = extractRecoveryToken(recoveryMessage.text);
    expect(recoveryToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const firstRecovery = await admin.query<{ id: string; token_hash: string; status: string }>(
      `SELECT id,token_hash,status FROM "${testSchema}".password_recovery_requests WHERE user_id=$1 AND status='pending'`,
      [accepted.user.id]
    );
    expect(firstRecovery.rows).toHaveLength(1);
    expect(firstRecovery.rows[0]?.token_hash).toBe(createHash('sha256').update(recoveryToken!).digest('hex'));
    expect(firstRecovery.rows[0]?.token_hash).not.toBe(recoveryToken);

    await workflows.requestPasswordRecovery(email, '198.51.100.28');
    const rotatedRecoveryMessage = provider.getCapturedMessages().slice(recoveryMessageStart + 1)
      .find(message => message.subject === 'Reset your BiasharaOne password');
    expect(rotatedRecoveryMessage).toBeDefined();
    if (!rotatedRecoveryMessage) throw new Error('Rotated password recovery email was not captured.');
    const rotatedRecoveryToken = extractRecoveryToken(rotatedRecoveryMessage.text);
    expect(rotatedRecoveryToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rotatedRecoveryToken).not.toBe(recoveryToken);
    const recoveryStates = await admin.query<{ id: string; status: string }>(
      `SELECT id,status FROM "${testSchema}".password_recovery_requests WHERE user_id=$1 ORDER BY requested_at`,
      [accepted.user.id]
    );
    expect(recoveryStates.rows).toContainEqual({ id: firstRecovery.rows[0]!.id, status: 'revoked' });
    expect(recoveryStates.rows.filter(row => row.status === 'pending')).toHaveLength(1);
    await expect(workflows.confirmPasswordRecovery(recoveryToken!, 'a-replacement-password'))
      .rejects.toThrow();
    recoveryToken = rotatedRecoveryToken;

    const secondSession = await auth.login({ email, password: 'an-invitation-password' });
    const originalCredential = await admin.query<{ password_hash: string }>(
      `SELECT password_hash FROM "${testSchema}".users WHERE id=$1`,
      [accepted.user.id]
    );
    const failRecoveryAuditFunction = `"${testSchema}".reject_password_recovery_audit`;
    const failRecoveryAuditTrigger = 'reject_password_recovery_audit';
    await admin.query(`
      CREATE FUNCTION ${failRecoveryAuditFunction}() RETURNS trigger
      LANGUAGE plpgsql
      SET search_path = pg_catalog
      AS $function$
      BEGIN
        IF NEW.action = 'password_recovery.completed' THEN
          RAISE EXCEPTION 'forced recovery audit failure';
        END IF;
        RETURN NEW;
      END
      $function$
    `);
    await admin.query(`
      CREATE TRIGGER ${failRecoveryAuditTrigger}
      BEFORE INSERT ON "${testSchema}".audit_logs
      FOR EACH ROW EXECUTE FUNCTION ${failRecoveryAuditFunction}()
    `);
    try {
      await expect(workflows.confirmPasswordRecovery(recoveryToken!, 'a-replacement-password'))
        .rejects.toThrow('forced recovery audit failure');
      const rolledBackRecovery = await admin.query<{
        status: string;
        password_hash: string;
        session_count: number;
      }>(`
        SELECT recovery.status,user_record.password_hash,
          (SELECT count(*)::integer FROM "${testSchema}".sessions session
           WHERE session.business_id=recovery.business_id AND session.user_id=recovery.user_id) AS session_count
        FROM "${testSchema}".password_recovery_requests recovery
        JOIN "${testSchema}".users user_record
          ON user_record.business_id=recovery.business_id AND user_record.id=recovery.user_id
        WHERE recovery.token_hash=$1
      `, [createHash('sha256').update(recoveryToken!).digest('hex')]);
      expect(rolledBackRecovery.rows[0]).toMatchObject({
        status: 'pending',
        password_hash: originalCredential.rows[0]?.password_hash,
        session_count: 2
      });
      expect(await auth.authenticate(accepted.token!)).not.toBeNull();
      expect(await auth.authenticate(secondSession.token)).not.toBeNull();
    } finally {
      await admin.query(`DROP TRIGGER ${failRecoveryAuditTrigger} ON "${testSchema}".audit_logs`);
      await admin.query(`DROP FUNCTION ${failRecoveryAuditFunction}()`);
    }

    const resetAttempts = await Promise.allSettled([
      workflows.confirmPasswordRecovery(recoveryToken!, 'a-replacement-password'),
      workflows.confirmPasswordRecovery(recoveryToken!, 'another-replacement-password')
    ]);
    expect(resetAttempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(resetAttempts.filter(result => result.status === 'rejected')).toHaveLength(1);
    const replacementPassword = resetAttempts[0]?.status === 'fulfilled'
      ? 'a-replacement-password'
      : 'another-replacement-password';
    await expect(workflows.confirmPasswordRecovery('A'.repeat(43), 'invalid-recovery-password'))
      .rejects.toThrow();
    await expect(workflows.confirmPasswordRecovery(recoveryToken!, 'another-replacement-password'))
      .rejects.toThrow();
    await expect(auth.authenticate(accepted.token!)).resolves.toBeNull();
    await expect(auth.authenticate(secondSession.token)).resolves.toBeNull();
    await expect(auth.login({ email, password: 'an-invitation-password' })).rejects.toThrow();
    await expect(auth.login({ email, password: replacementPassword })).resolves.toMatchObject({
      user: { email, branchIds: [branchA1] }
    });
    const messageCountBeforeRateLimit = provider.getCapturedMessages().length;
    await Promise.all(Array.from({ length: 5 }, () =>
      workflows.requestPasswordRecovery(email, '198.51.100.27')
    ));
    expect(provider.getCapturedMessages()).toHaveLength(messageCountBeforeRateLimit + 3);
    const latestRecoveryMessage = provider.getCapturedMessages()
      .filter(message => message.subject === 'Reset your BiasharaOne password')
      .at(-1);
    expect(latestRecoveryMessage).toBeDefined();
    if (!latestRecoveryMessage) throw new Error('Latest password recovery email was not captured.');
    const latestRecoveryToken = extractRecoveryToken(latestRecoveryMessage.text);
    expect(latestRecoveryToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await admin.query(
      `UPDATE "${testSchema}".password_recovery_requests SET expires_at=now()-interval '1 minute' WHERE token_hash=$1`,
      [createHash('sha256').update(latestRecoveryToken!).digest('hex')]
    );
    await expect(workflows.confirmPasswordRecovery(latestRecoveryToken!, 'expired-recovery-password'))
      .rejects.toThrow();

    const unknownEmail = `unknown-recovery-${randomUUID()}@test.invalid`;
    const unknownMessageStart = provider.getCapturedMessages().length;
    await workflows.requestPasswordRecovery(unknownEmail, '198.51.100.120');
    const unknownRecoveryMessages = provider.getCapturedMessages().slice(unknownMessageStart);
    expect(unknownRecoveryMessages).toHaveLength(1);
    expect(unknownRecoveryMessages[0]).toMatchObject({
      to: unknownEmail,
      subject: 'Reset your BiasharaOne password'
    });
    expect(extractRecoveryToken(unknownRecoveryMessages[0]?.text ?? '')).toBeUndefined();
    const unknownRecoveryRows = await admin.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM "${testSchema}".password_recovery_requests WHERE email=$1`,
      [unknownEmail]
    );
    expect(unknownRecoveryRows.rows[0]?.count).toBe(0);

    const emailLimitStart = provider.getCapturedMessages().length;
    const limitedUnknownEmail = `limited-unknown-${randomUUID()}@test.invalid`;
    await Promise.all(Array.from({ length: 6 }, (_, index) =>
      workflows.requestPasswordRecovery(limitedUnknownEmail, `198.51.100.${130 + index}`)
    ));
    expect(provider.getCapturedMessages()).toHaveLength(emailLimitStart + 5);

    const ipLimitStart = provider.getCapturedMessages().length;
    await Promise.all(Array.from({ length: 21 }, (_, index) =>
      workflows.requestPasswordRecovery(
        `ip-limited-${index}-${randomUUID()}@test.invalid`,
        '198.51.100.160'
      )
    ));
    expect(provider.getCapturedMessages()).toHaveLength(ipLimitStart + 20);

    const unavailableWorkflows = new PostgresIdentityWorkflowService(
      app,
      new UnavailableEmailDeliveryProvider(),
      { schemaName: testSchema, rateLimitSecret: 'integration-rate-limit-secret-long-enough' }
    );
    const undeliverableInvitationEmail = `delivery-failure-${randomUUID()}@test.invalid`;
    await expect(unavailableWorkflows.createInvitation(authenticatedUserA, branchA1, {
      email: undeliverableInvitationEmail,
      fullName: 'Undeliverable Member',
      roleId: role.id,
      branchIds: [branchA1]
    })).rejects.toThrow();
    const failedInvitation = await admin.query<{ id: string; status: string; delivery_status: string }>(
      `SELECT id,status,delivery_status FROM "${testSchema}".identity_invitations WHERE email=$1`,
      [undeliverableInvitationEmail]
    );
    expect(failedInvitation.rows[0]).toMatchObject({ status: 'delivery_failed', delivery_status: 'failed' });
    const retriedInvitation = await workflows.resendInvitation(
      authenticatedUserA,
      branchA1,
      failedInvitation.rows[0]!.id
    );
    expect(retriedInvitation.previewToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(unavailableWorkflows.requestPasswordRecovery('user-a@test.invalid', '198.51.100.91'))
      .resolves.toBeUndefined();
    const failedRecoveryDelivery = await admin.query<{ status: string; delivery_status: string }>(
      `SELECT status,delivery_status FROM "${testSchema}".password_recovery_requests WHERE email='user-a@test.invalid' ORDER BY requested_at DESC LIMIT 1`
    );
    expect(failedRecoveryDelivery.rows[0]).toEqual({ status: 'revoked', delivery_status: 'failed' });

    const completedRecovery = await admin.query<{ id: string; token_hash: string }>(`
      SELECT id,token_hash
      FROM "${testSchema}".password_recovery_requests
      WHERE user_id=$1 AND status='used'
    `, [accepted.user.id]);
    expect(completedRecovery.rows).toHaveLength(1);
    expect(completedRecovery.rows[0]?.token_hash).toBe(createHash('sha256').update(recoveryToken!).digest('hex'));
    expect(completedRecovery.rows[0]?.token_hash).not.toBe(recoveryToken);
    const completionAudit = await withAuthenticatedPostgresBusinessTransaction(
      app,
      acceptedPrincipal,
      branchA1,
      client => client.query<{ action: string; entity_id: string | null; details: unknown }>(`
        SELECT action,entity_id,details FROM audit_logs
        WHERE action='password_recovery.completed' AND actor_id=$1
      `, [accepted.user.id]),
      { schemaName: testSchema }
    );
    expect(completionAudit.rows).toHaveLength(1);
    expect(completionAudit.rows[0]?.entity_id).not.toContain(recoveryToken);
    expect(JSON.stringify(completionAudit.rows[0]?.details)).not.toContain(recoveryToken);

    const membership = await admin.query<{ status: string; role_id: string; role_name: string }>(
      `SELECT status,role_id,role_name FROM "${testSchema}".business_memberships WHERE business_id=$1 AND user_id=$2`,
      [businessA, accepted.user.id]
    );
    expect(membership.rows[0]).toEqual({ status: 'active', role_id: role.id, role_name: 'member' });
  }, 30_000);

  async function insertTestIdentity(client: PoolClient): Promise<void> {
    await client.query(
      'INSERT INTO businesses (id, name) VALUES ($1, $2), ($3, $4)',
      [businessA, 'Business A', businessB, 'Business B']
    );
    await client.query(
      'INSERT INTO branches (id, business_id, name, code) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8), ($9, $10, $11, $12)',
      [branchA1, businessA, 'Branch A1', 'A1', branchA2, businessA, 'Branch A2', 'A2', branchB1, businessB, 'Branch B1', 'B1']
    );
    await client.query(
      `INSERT INTO users (id, business_id, full_name, email, role, password_hash)
       VALUES ($1, $2, 'User A', 'user-a@test.invalid', 'owner', 'test-only'),
              ($3, $4, 'User B', 'user-b@test.invalid', 'owner', 'test-only')`,
      [userA, businessA, userB, businessB]
    );
    await client.query(
      'INSERT INTO user_branch_assignments (business_id, user_id, branch_id) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)',
      [businessA, userA, branchA1, businessA, userA, branchA2, businessB, userB, branchB1]
    );
    await client.query(
      'INSERT INTO products (id, business_id, name, price_minor, currency) VALUES ($1, $2, $3, 100, $4), ($5, $6, $7, 200, $8)',
      [productA, businessA, 'Product A', 'KES', productB, businessB, 'Product B', 'KES']
    );
    await client.query(
      'INSERT INTO inventory_balances (business_id, branch_id, product_id, on_hand) VALUES ($1, $2, $3, 5), ($4, $5, $6, 7)',
      [businessA, branchA1, productA, businessB, branchB1, productB]
    );
    await client.query(
      'INSERT INTO categories (id, business_id, branch_id, name) VALUES ($1, $2, NULL, $3), ($4, $5, $6, $7), ($8, $9, $10, $11)',
      [
        randomUUID(), businessA, 'Business-wide category',
        randomUUID(), businessA, branchA1, 'Branch A1 category',
        randomUUID(), businessA, branchA2, 'Branch A2 category'
      ]
    );
    await client.query(
      `INSERT INTO audit_logs (id, business_id, branch_id, actor_id, action, entity_type, outcome)
       VALUES ($1, $2, NULL, $3, 'business_action', 'business', 'success'),
              ($4, $5, $6, $7, 'branch_action', 'inventory', 'success'),
              ($8, $9, $10, $11, 'branch_action', 'inventory', 'success')`,
      [
        randomUUID(), businessA, userA,
        randomUUID(), businessA, branchA1, userA,
        randomUUID(), businessA, branchA2, userA
      ]
    );
    await client.query(
      `INSERT INTO sync_outbox (id, business_id, branch_id, event_id, event_type, payload, payload_hash)
       VALUES ($1, $2, NULL, $3, 'business.event', '{}'::jsonb, repeat('a', 64)),
              ($4, $5, $6, $7, 'branch.event', '{}'::jsonb, repeat('b', 64)),
              ($8, $9, $10, $11, 'branch.event', '{}'::jsonb, repeat('c', 64))`,
      [
        randomUUID(), businessA, randomUUID(),
        randomUUID(), businessA, branchA1, randomUUID(),
        randomUUID(), businessA, branchA2, randomUUID()
      ]
    );
    await client.query(
      `INSERT INTO sync_inbox (id, business_id, branch_id, event_id, event_type, payload, payload_hash)
       VALUES ($1, $2, NULL, $3, 'business.event', '{}'::jsonb, repeat('d', 64)),
              ($4, $5, $6, $7, 'branch.event', '{}'::jsonb, repeat('e', 64)),
              ($8, $9, $10, $11, 'branch.event', '{}'::jsonb, repeat('f', 64))`,
      [
        randomUUID(), businessA, randomUUID(),
        randomUUID(), businessA, branchA1, randomUUID(),
        randomUUID(), businessA, branchA2, randomUUID()
      ]
    );
  }
});

async function expectPermissionDenied(operation: () => Promise<unknown>): Promise<void> {
  let actualError: unknown;
  try {
    await operation();
  } catch (error) {
    actualError = error;
  }
  expect(actualError).toMatchObject({ code: '42501' });
}

async function verifyTestIdentity(user: AuthenticatedUser): Promise<VerifiedAuthenticatedUser> {
  const principal = await authenticateTrustedUser({
    authenticate: async token => token === 'integration-test-token' ? user : null
  }, 'integration-test-token');
  if (!principal) throw new Error('The PostgreSQL integration test identity was not accepted.');
  return principal;
}

function findPostgresTool(name: 'pg_dump' | 'pg_restore'): string {
  const binDirectory = process.env.PG_BIN_DIR ??
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL', '18', 'bin');
  const candidate = join(binDirectory, `${name}.exe`);
  return existsSync(candidate) ? candidate : name;
}

function runPostgresTool(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, {
      env,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) {
        const toolName = executable.split(/[\\/]/).pop() ?? executable;
        reject(new Error(`${toolName} failed: ${stderr || error.message}`, { cause: error }));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function waitForPostgresTool(child: ReturnType<typeof spawn>): Promise<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}> {
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-16_000);
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stderr }));
  });
}

function assertPostgresToolSucceeded(
  result: { code: number | null; signal: NodeJS.Signals | null; stderr: string },
  toolName: string
): void {
  if (result.code !== 0) {
    throw new Error(`${toolName} failed: ${result.stderr || `exit code ${result.code ?? result.signal ?? 'unknown'}`}`);
  }
}

async function disableRls(client: PoolClient, tables: string[]): Promise<void> {
  for (const table of tables) {
    await client.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
  }
}

async function enableRls(client: PoolClient, tables: string[]): Promise<void> {
  for (const table of tables) {
    await client.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    await client.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  }
}

async function grantRestrictedAppAccess(admin: Pool, schemaName: string): Promise<void> {
  const client = await admin.connect();
  try {
    await client.query(`GRANT USAGE ON SCHEMA "${schemaName}" TO biashara_test_app`);
    const tables = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename <> '_biasharaone_schema_migrations'`,
      [schemaName]
    );
    const identityTables = new Set([
      'users', 'user_branch_assignments', 'sessions', 'local_setup',
      'auth_login_attempts', 'auth_login_ip_attempts',
      'custom_roles', 'custom_permissions', 'custom_role_permissions',
      'business_memberships', 'business_membership_role_branches',
      'identity_invitations', 'identity_invitation_branches',
      'password_recovery_requests', 'password_recovery_rate_limits'
    ]);
    for (const { tablename } of tables.rows) {
      if (identityTables.has(tablename)) continue;
      const qualifiedTable = `"${schemaName}"."${tablename.replaceAll('"', '""')}"`;
      if (
        tablename === 'stock_movements' ||
        tablename === 'supplier_payables' ||
        tablename === 'supplier_payable_settlements' ||
        tablename === 'supplier_return_settlements' ||
        tablename === 'supplier_payable_settlement_reversals' ||
        tablename === 'supplier_return_settlement_reversals' ||
        tablename === 'purchase_order_over_receipt_approvals' ||
        tablename === 'sale_refunds' ||
        tablename === 'sale_refund_lines' ||
        tablename === 'held_sale_lines' ||
        tablename === 'payment_events' ||
        tablename === 'payment_reversals' ||
        tablename === 'audit_logs'
      ) {
        await client.query(`GRANT SELECT, INSERT ON TABLE ${qualifiedTable} TO biashara_test_app`);
      } else {
        await client.query(`GRANT SELECT, INSERT, UPDATE ON TABLE ${qualifiedTable} TO biashara_test_app`);
      }
    }
    await client.query(`GRANT DELETE ON TABLE "${schemaName}".product_images TO biashara_test_app`);
    await client.query(`GRANT DELETE ON TABLE "${schemaName}".workspace_drafts TO biashara_test_app`);
    await client.query(`REVOKE ALL ON TABLE "${schemaName}"."_biasharaone_schema_migrations" FROM biashara_test_app`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${schemaName}" TO biashara_test_app`);
    await client.query(`
      GRANT EXECUTE ON FUNCTION
        "${schemaName}".set_biasharaone_context(text, text, text),
        "${schemaName}".has_biasharaone_business_access(text, text),
        "${schemaName}".has_biasharaone_user_assignment(text, text, text),
        "${schemaName}".has_biasharaone_branch_access(text, text, text),
        "${schemaName}".is_biasharaone_setup_required(),
        "${schemaName}".create_biasharaone_business_owner(text, text, text, text, text, text, text, text, boolean),
        "${schemaName}".get_biasharaone_login_salt(text, inet),
        "${schemaName}".authenticate_biasharaone_login(text, text, text, inet),
        "${schemaName}".resolve_biasharaone_session(text),
        "${schemaName}".revoke_biasharaone_session(text),
        "${schemaName}".list_biasharaone_branches(text),
        "${schemaName}".manage_biasharaone_branch(text, text, text, text, text, text, boolean),
        "${schemaName}".list_biasharaone_members(text),
        "${schemaName}".manage_biasharaone_member(text, text, text, text, text, text, boolean, text[], boolean),
        "${schemaName}".verify_biasharaone_migration_state(),
        "${schemaName}".list_biasharaone_custom_roles(text),
        "${schemaName}".manage_biasharaone_custom_role(text,text,text,text,boolean,text[],boolean),
        "${schemaName}".list_biasharaone_member_role_assignment(text,text),
        "${schemaName}".manage_biasharaone_member_role_assignment(text,text,text,text[],boolean),
        "${schemaName}".list_biasharaone_invitation_roles(text),
        "${schemaName}".list_biasharaone_invitation_branches(text),
        "${schemaName}".create_biasharaone_invitation(text,text,text,text,text,text,timestamptz,text[]),
        "${schemaName}".list_biasharaone_invitations(text),
        "${schemaName}".finalize_biasharaone_invitation_delivery(text,text,text),
        "${schemaName}".fail_biasharaone_invitation_delivery(text,text,text),
        "${schemaName}".prepare_biasharaone_invitation_resend(text,text,text,text,timestamptz),
        "${schemaName}".revoke_biasharaone_invitation(text,text),
        "${schemaName}".accept_biasharaone_invitation(text,text,text,text,text),
        "${schemaName}".request_biasharaone_password_recovery(text,text,timestamptz,text,text),
        "${schemaName}".update_biasharaone_recovery_delivery(text,text,text),
        "${schemaName}".complete_biasharaone_password_recovery(text,text),
        "${schemaName}".update_biasharaone_recovery_notification(text,text),
        "${schemaName}".resolve_biasharaone_authorization()
      TO biashara_test_app
    `);
  } finally {
    client.release();
  }
}
