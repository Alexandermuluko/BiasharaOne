DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'categories',
    'expenses',
    'cash_movements',
    'customer_account_movements',
    'supplier_payables',
    'audit_logs',
    'sync_outbox',
    'sync_inbox',
    'subscriptions',
    'licences'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;

  FOREACH table_name IN ARRAY ARRAY['categories', 'audit_logs', 'sync_outbox', 'sync_inbox'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS branch_scope ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY branch_scope ON %I
       USING (
         business_id = current_setting(''app.business_id'', true)
         AND (branch_id IS NULL OR branch_id = current_setting(''app.branch_id'', true))
         AND has_biasharaone_branch_access(
           business_id,
           current_setting(''app.branch_id'', true),
           current_setting(''app.user_id'', true)
         )
       )
       WITH CHECK (
         business_id = current_setting(''app.business_id'', true)
         AND (branch_id IS NULL OR branch_id = current_setting(''app.branch_id'', true))
         AND has_biasharaone_branch_access(
           business_id,
           current_setting(''app.branch_id'', true),
           current_setting(''app.user_id'', true)
         )
       )',
      table_name
    );
  END LOOP;
END $$;
