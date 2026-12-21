import type { Pool } from 'pg';

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

export async function configureRuntimeApplicationAccess(
  grantPool: Pool,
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
  if (!migrationRole || !runtimeRole) throw new Error('PostgreSQL migration and runtime role identities could not be resolved.');
  if (migrationRole === runtimeRole) throw new Error('PostgreSQL migration and runtime roles must be separate.');

  const schema = quoteIdentifier(schemaName);
  const runtimeRoleQuoted = quoteIdentifier(runtimeRole);
  const migrationRoleQuoted = quoteIdentifier(migrationRole);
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
  const identityTableNames = tableNames.filter(name => identityTables.has(name));
  const appendOnlyTableNames = tableNames.filter(name => appendOnlyTables.has(name));
  const applicationTableNames = tableNames.filter(name => !identityTables.has(name) && !appendOnlyTables.has(name));
  const qualifyTables = (names: string[]) => names.map(name => `${schema}.${quoteIdentifier(name)}`).join(',\n      ');

  await grantPool.query(`GRANT USAGE ON SCHEMA ${schema} TO ${runtimeRoleQuoted}, ${migrationRoleQuoted}`);
  await grantPool.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${runtimeRoleQuoted}`);
  await grantPool.query(`GRANT SELECT ON TABLE ${schema}."_biasharaone_schema_migrations" TO ${migrationRoleQuoted}`);
  if (identityTableNames.length > 0) {
    await grantPool.query(`REVOKE ALL ON TABLE ${qualifyTables(identityTableNames)} FROM ${runtimeRoleQuoted}`);
  }
  await grantPool.query(`REVOKE ALL ON TABLE ${schema}."_biasharaone_schema_migrations" FROM ${runtimeRoleQuoted}`);
  if (applicationTableNames.length > 0) {
    await grantPool.query(`GRANT SELECT, INSERT, UPDATE ON TABLE ${qualifyTables(applicationTableNames)} TO ${runtimeRoleQuoted}`);
  }
  if (appendOnlyTableNames.length > 0) {
    await grantPool.query(`REVOKE UPDATE, DELETE ON TABLE ${qualifyTables(appendOnlyTableNames)} FROM ${runtimeRoleQuoted}`);
    await grantPool.query(`GRANT SELECT, INSERT ON TABLE ${qualifyTables(appendOnlyTableNames)} TO ${runtimeRoleQuoted}`);
  }
  const deletableTables = ['product_images', 'workspace_drafts'].filter(name => tableNames.includes(name));
  if (deletableTables.length > 0) {
    await grantPool.query(`GRANT DELETE ON TABLE ${qualifyTables(deletableTables)} TO ${runtimeRoleQuoted}`);
  }
  if (['sales', 'sale_lines', 'held_sales'].some(name => tableNames.includes(name))) {
    const salesTables = ['sales', 'sale_lines', 'held_sales'].filter(name => tableNames.includes(name));
    await grantPool.query(`REVOKE DELETE ON TABLE ${qualifyTables(salesTables)} FROM ${runtimeRoleQuoted}`);
  }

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
    WHERE schema_info.nspname = $1 AND procedure_info.prosecdef
  `, [schemaName]);
  const functionSignatures = functionResult.rows
    .filter(({ name }) => !restrictedFunctions.has(name))
    .map(({ signature }) => signature);
  if (functionSignatures.length > 0) {
    await grantPool.query(`GRANT EXECUTE ON FUNCTION ${functionSignatures.join(',\n        ')} TO ${runtimeRoleQuoted}`);
  }
}
