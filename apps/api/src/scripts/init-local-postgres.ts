import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { loadLocalPostgresEnvironment, requireLocalPostgresUrls } from '../database/local-postgres-environment.js';
import { createPostgresPool } from '../database/postgres.js';
import { runPostgresMigrations } from '../database/migrate.js';
import { verifyPostgresRuntimeReadiness } from '../database/readiness.js';

loadLocalPostgresEnvironment(import.meta.url);

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function databaseName(url: string): string {
  const parsed = new URL(url);
  return decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
}

async function grantRuntimeApplicationAccess(
  migrationPool: Pool,
  runtimePool: Pool,
  schemaName: string
): Promise<void> {
  const [migrationIdentity, runtimeIdentity] = await Promise.all([
    migrationPool.query<{ role: string }>('SELECT current_user AS role'),
    runtimePool.query<{ role: string }>('SELECT current_user AS role')
  ]);
  const migrationRole = migrationIdentity.rows[0]?.role;
  const runtimeRole = runtimeIdentity.rows[0]?.role;
  if (!migrationRole || !runtimeRole) {
    throw new Error('PostgreSQL migration and runtime role identities could not be resolved.');
  }
  if (migrationRole === runtimeRole) {
    throw new Error('PostgreSQL migration and runtime roles must be separate.');
  }

  const schema = quoteIdentifier(schemaName);
  const role = quoteIdentifier(runtimeRole);
  const tableResult = await migrationPool.query<{ tablename: string }>(
    'SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename <> $2',
    [schemaName, '_biasharaone_schema_migrations']
  );
  const identityTables = new Set([
    'users', 'user_branch_assignments', 'sessions', 'local_setup',
    'auth_login_attempts', 'auth_login_ip_attempts',
    'custom_roles', 'custom_permissions', 'custom_role_permissions',
    'business_memberships', 'business_membership_role_branches',
    'identity_invitations', 'identity_invitation_branches',
    'password_recovery_requests', 'password_recovery_rate_limits'
  ]);
  const appendOnlyTables = new Set([
    'stock_movements', 'supplier_payables', 'supplier_payable_settlements',
    'supplier_return_settlements', 'supplier_payable_settlement_reversals',
    'supplier_return_settlement_reversals', 'purchase_order_over_receipt_approvals',
    'sale_refunds', 'sale_refund_lines', 'held_sale_lines',
    'payment_events', 'payment_reversals', 'audit_logs'
  ]);
  const tableNames = tableResult.rows.map(({ tablename }) => tablename);
  const identityTableNames = tableNames.filter(tablename => identityTables.has(tablename));
  const appendOnlyTableNames = tableNames.filter(tablename => appendOnlyTables.has(tablename));
  const applicationTableNames = tableNames.filter(tablename =>
    !identityTables.has(tablename) && !appendOnlyTables.has(tablename)
  );
  const qualifyTables = (names: string[]) =>
    names.map(name => `${schema}.${quoteIdentifier(name)}`).join(',\n      ');

  await migrationPool.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
  if (identityTableNames.length > 0) {
    await migrationPool.query(`REVOKE ALL ON TABLE ${qualifyTables(identityTableNames)} FROM ${role}`);
  }
  await migrationPool.query(`REVOKE ALL ON TABLE ${schema}."_biasharaone_schema_migrations" FROM ${role}`);
  if (applicationTableNames.length > 0) {
    await migrationPool.query(`
      GRANT SELECT, INSERT, UPDATE ON TABLE ${qualifyTables(applicationTableNames)} TO ${role}
    `);
  }
  if (appendOnlyTableNames.length > 0) {
    await migrationPool.query(`
      REVOKE UPDATE, DELETE ON TABLE ${qualifyTables(appendOnlyTableNames)} FROM ${role}
    `);
    await migrationPool.query(`
      GRANT SELECT, INSERT ON TABLE ${qualifyTables(appendOnlyTableNames)} TO ${role}
    `);
  }
  const deletableTables = ['product_images', 'workspace_drafts']
    .filter(tableName => tableNames.includes(tableName));
  if (deletableTables.length > 0) {
    await migrationPool.query(`GRANT DELETE ON TABLE ${qualifyTables(deletableTables)} TO ${role}`);
  }
  if (['sales', 'sale_lines', 'held_sales'].some(tableName => tableNames.includes(tableName))) {
    const salesTables = ['sales', 'sale_lines', 'held_sales'].filter(tableName => tableNames.includes(tableName));
    await migrationPool.query(`REVOKE DELETE ON TABLE ${qualifyTables(salesTables)} FROM ${role}`);
  }
  await migrationPool.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`);

  const restrictedFunctions = new Set([
    'sync_biasharaone_business_membership',
    'can_biasharaone_assign_invitation_role',
    'can_biasharaone_invite_branches'
  ]);
  const functionResult = await migrationPool.query<{ name: string; signature: string }>(`
    SELECT procedure_info.proname AS name,
           procedure_info.oid::regprocedure::text AS signature
    FROM pg_proc procedure_info
    JOIN pg_namespace schema_info ON schema_info.oid = procedure_info.pronamespace
    WHERE schema_info.nspname = $1
      AND procedure_info.prosecdef
  `, [schemaName]);
  const functionSignatures = functionResult.rows
    .filter(({ name }) => !restrictedFunctions.has(name))
    .map(({ signature }) => signature);
  if (functionSignatures.length > 0) {
    await migrationPool.query(`
      GRANT EXECUTE ON FUNCTION ${functionSignatures.join(',\n        ')} TO ${role}
    `);
  }

  const expectedTablePrivileges = [
    ...applicationTableNames.flatMap(name => [
      { name, privilege: 'SELECT' },
      { name, privilege: 'INSERT' },
      { name, privilege: 'UPDATE' }
    ]),
    ...appendOnlyTableNames.flatMap(name => [
      { name, privilege: 'SELECT' },
      { name, privilege: 'INSERT' }
    ]),
    ...deletableTables.map(name => ({ name, privilege: 'DELETE' }))
  ];
  const tableVerification = await runtimePool.query<{ all_granted: boolean }>(
    `SELECT bool_and(has_table_privilege(current_user, format('%I.%I', $1::text, name), privilege)) AS all_granted
     FROM unnest($2::text[], $3::text[]) AS expected(name, privilege)`,
    [
      schemaName,
      expectedTablePrivileges.map(({ name }) => name),
      expectedTablePrivileges.map(({ privilege }) => privilege)
    ]
  );
  const functionVerification = await runtimePool.query<{ all_granted: boolean }>(
    `SELECT bool_and(has_function_privilege(current_user, signature, 'EXECUTE')) AS all_granted
     FROM unnest($1::text[]) AS functions(signature)`,
    [functionSignatures]
  );
  if (tableVerification.rows[0]?.all_granted !== true || functionVerification.rows[0]?.all_granted !== true) {
    throw new Error('The PostgreSQL runtime role is missing required application access.');
  }
}

async function initializeLocalPostgres(): Promise<void> {
  const { migrationUrl, runtimeUrl } = requireLocalPostgresUrls();
  if (databaseName(migrationUrl) !== databaseName(runtimeUrl)) {
    throw new Error('Local PostgreSQL migration and runtime URLs must target the same database.');
  }
  const sslMode = process.env.POSTGRES_SSL_MODE;
  if (sslMode !== undefined && !['disable', 'prefer', 'require'].includes(sslMode)) {
    throw new Error('POSTGRES_SSL_MODE must be disable, prefer or require.');
  }
  const schemaName = process.env.POSTGRES_SCHEMA ?? 'public';
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('POSTGRES_SCHEMA contains invalid PostgreSQL identifier characters.');
  }
  const poolOptions = {
    sslMode: (sslMode ?? 'prefer') as 'disable' | 'prefer' | 'require',
    searchPath: schemaName,
    ...(process.env.POSTGRES_CA_CERT ? { caCertificate: process.env.POSTGRES_CA_CERT } : {})
  };
  const migrationPool = createPostgresPool(migrationUrl, poolOptions);
  const runtimePool = createPostgresPool(runtimeUrl, poolOptions);
  try {
    const applied = await runPostgresMigrations(migrationPool);
    await grantRuntimeApplicationAccess(migrationPool, runtimePool, schemaName);
    const readiness = await verifyPostgresRuntimeReadiness(
      runtimePool,
      {
        migrationDirectory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
        schemaName,
        ...(process.env.POSTGRES_EXPECTED_DATABASE
          ? { expectedDatabase: process.env.POSTGRES_EXPECTED_DATABASE }
          : { expectedDatabase: databaseName(runtimeUrl) })
      }
    );
    console.log(JSON.stringify({
      status: 'ready',
      database: readiness.database,
      role: readiness.role,
      migrationsAppliedNow: applied,
      migrationCount: readiness.migrationCount
    }));
  } finally {
    await runtimePool.end();
    await migrationPool.end();
  }
}

initializeLocalPostgres().catch(error => {
  console.error('Unable to initialize the local PostgreSQL database.');
  console.error(error instanceof Error ? error.message : 'Unknown PostgreSQL initialization error.');
  process.exitCode = 1;
});
