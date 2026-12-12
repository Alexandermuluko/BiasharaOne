\set ON_ERROR_STOP on
\prompt 'Type the exact current database name to confirm role provisioning: ' confirmed_database
SELECT current_database() = :'confirmed_database' AS target_confirmed \gset
\if :target_confirmed
\else
\echo 'Database confirmation did not match; no roles were provisioned.'
\quit 3
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'biasharaone_migration_admin') AS role_exists \gset
\if :role_exists
ALTER ROLE biasharaone_migration_admin LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
\else
CREATE ROLE biasharaone_migration_admin LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'biasharaone_runtime') AS role_exists \gset
\if :role_exists
ALTER ROLE biasharaone_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
\else
CREATE ROLE biasharaone_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'biasharaone_backup') AS role_exists \gset
\if :role_exists
ALTER ROLE biasharaone_backup LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
\else
CREATE ROLE biasharaone_backup LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
\endif

DO $membership_check$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members membership
    JOIN pg_roles member_role ON member_role.oid = membership.member
    JOIN pg_roles granted_role ON granted_role.oid = membership.roleid
    WHERE member_role.rolname IN (
      'biasharaone_migration_admin', 'biasharaone_runtime', 'biasharaone_backup'
    )
    OR granted_role.rolname IN (
      'biasharaone_migration_admin', 'biasharaone_runtime', 'biasharaone_backup'
    )
  ) THEN
    RAISE EXCEPTION 'Unexpected role membership exists; inspect and remove it before provisioning.';
  END IF;
END
$membership_check$;

SELECT format('GRANT CONNECT ON DATABASE %I TO biasharaone_migration_admin, biasharaone_runtime, biasharaone_backup', current_database())
\gexec

GRANT CREATE, USAGE ON SCHEMA public TO biasharaone_migration_admin;
GRANT USAGE ON SCHEMA public TO biasharaone_runtime, biasharaone_backup;

DO $provision$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'businesses', 'branches', 'products', 'product_images',
    'parties', 'inventory_balances', 'stock_movements', 'purchase_orders',
    'purchase_order_lines', 'receivings', 'receiving_lines', 'supplier_returns',
    'supplier_return_lines', 'stock_transfers', 'stock_transfer_lines',
    'stock_transfer_receipts', 'stock_transfer_receipt_lines', 'tax_policies',
    'tax_classes', 'payment_events', 'payment_reversals',
    'customer_account_balances', 'cash_variance_records',
    'stock_in_transit', 'supplier_payable_settlements',
    'supplier_return_settlements', 'supplier_products',
    'inventory_thresholds', 'inventory_counts', 'inventory_count_lines',
    'product_unit_conversions',
    'register_shifts', 'held_sales', 'held_sale_lines', 'sales', 'sale_lines',
    'sale_payments', 'sale_refunds', 'sale_refund_lines', 'categories', 'expenses',
    'cash_movements', 'customer_account_movements', 'supplier_payables',
    'supplier_payable_settlement_reversals',
    'supplier_return_settlement_reversals',
    'purchase_order_over_receipt_approvals',
    'audit_logs', 'sync_outbox', 'sync_inbox', 'subscriptions', 'licences'
  ]
  LOOP
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO biasharaone_runtime',
      table_name
    );
    EXECUTE format(
      'GRANT SELECT ON TABLE public.%I TO biasharaone_backup',
      table_name
    );
  END LOOP;

  EXECUTE 'GRANT DELETE ON TABLE public.product_images TO biasharaone_runtime';
  EXECUTE 'GRANT SELECT ON TABLE public.users, public.user_branch_assignments, public.sessions, public.local_setup TO biasharaone_backup';
  EXECUTE 'GRANT SELECT ON TABLE public._biasharaone_schema_migrations TO biasharaone_backup';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO biasharaone_backup';
END
$provision$;

REVOKE UPDATE, DELETE ON TABLE
  public.stock_movements,
  public.supplier_payables,
  public.sale_refunds,
  public.sale_refund_lines,
  public.held_sale_lines,
  public.payment_events,
  public.payment_reversals,
  public.cash_variance_records,
  public.supplier_payable_settlement_reversals,
  public.supplier_return_settlement_reversals,
  public.purchase_order_over_receipt_approvals,
  public.supplier_payable_settlements,
  public.supplier_return_settlements,
  public.audit_logs
FROM biasharaone_runtime;
REVOKE DELETE ON TABLE
  public.sales,
  public.sale_lines,
  public.held_sales
FROM biasharaone_runtime;

GRANT EXECUTE ON FUNCTION public.set_biasharaone_context(text, text, text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.has_biasharaone_business_access(text, text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.has_biasharaone_user_assignment(text, text, text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.has_biasharaone_branch_access(text, text, text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.is_biasharaone_setup_required() TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.create_biasharaone_business_owner(text, text, text, text, text, text, text, text, boolean) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.get_biasharaone_login_salt(text, inet) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.authenticate_biasharaone_login(text, text, text, inet) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.resolve_biasharaone_session(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.revoke_biasharaone_session(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.list_biasharaone_branches(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.manage_biasharaone_branch(text, text, text, text, text, text, boolean) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.list_biasharaone_members(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.manage_biasharaone_member(text, text, text, text, text, text, boolean, text[], boolean) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.verify_biasharaone_migration_state() TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.list_biasharaone_custom_roles(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.manage_biasharaone_custom_role(text,text,text,text,boolean,text[],boolean) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.list_biasharaone_member_role_assignment(text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.manage_biasharaone_member_role_assignment(text,text,text,text[],boolean) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.resolve_biasharaone_authorization() TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.list_biasharaone_invitation_roles(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.list_biasharaone_invitation_branches(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.create_biasharaone_invitation(text,text,text,text,text,text,timestamptz,text[]) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.list_biasharaone_invitations(text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.finalize_biasharaone_invitation_delivery(text,text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.fail_biasharaone_invitation_delivery(text,text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.prepare_biasharaone_invitation_resend(text,text,text,text,timestamptz) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.revoke_biasharaone_invitation(text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.accept_biasharaone_invitation(text,text,text,text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.request_biasharaone_password_recovery(text,text,timestamptz,text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.update_biasharaone_recovery_delivery(text,text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.complete_biasharaone_password_recovery(text,text) TO biasharaone_runtime;
GRANT EXECUTE ON FUNCTION public.update_biasharaone_recovery_notification(text,text) TO biasharaone_runtime;

REVOKE ALL ON TABLE public.users, public.user_branch_assignments, public.sessions, public.local_setup FROM biasharaone_runtime;
REVOKE ALL ON TABLE public.business_memberships, public.business_membership_role_branches FROM biasharaone_runtime;
REVOKE ALL ON TABLE
  public.custom_roles,
  public.custom_permissions,
  public.custom_role_permissions,
  public.identity_invitations,
  public.identity_invitation_branches,
  public.password_recovery_requests,
  public.password_recovery_rate_limits
FROM biasharaone_runtime;
REVOKE ALL ON TABLE public._biasharaone_schema_migrations FROM biasharaone_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, biasharaone_runtime, biasharaone_backup;
REVOKE ALL ON FUNCTION public.set_biasharaone_context(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_biasharaone_business_access(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_biasharaone_user_assignment(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_biasharaone_branch_access(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_biasharaone_setup_required() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_biasharaone_business_owner(text, text, text, text, text, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_biasharaone_login_salt(text, inet) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.authenticate_biasharaone_login(text, text, text, inet) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_biasharaone_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_biasharaone_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_biasharaone_branches(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.manage_biasharaone_branch(text, text, text, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_biasharaone_members(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.manage_biasharaone_member(text, text, text, text, text, text, boolean, text[], boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_biasharaone_migration_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_biasharaone_custom_roles(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.manage_biasharaone_custom_role(text,text,text,text,boolean,text[],boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_biasharaone_member_role_assignment(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.manage_biasharaone_member_role_assignment(text,text,text,text[],boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_biasharaone_assign_invitation_role(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_biasharaone_invite_branches(text,text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_biasharaone_invitation_roles(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_biasharaone_invitation_branches(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_biasharaone_invitation(text,text,text,text,text,text,timestamptz,text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_biasharaone_invitations(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finalize_biasharaone_invitation_delivery(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fail_biasharaone_invitation_delivery(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prepare_biasharaone_invitation_resend(text,text,text,text,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_biasharaone_invitation(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accept_biasharaone_invitation(text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.request_biasharaone_password_recovery(text,text,timestamptz,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_biasharaone_recovery_delivery(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_biasharaone_password_recovery(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_biasharaone_recovery_notification(text,text) FROM PUBLIC;
