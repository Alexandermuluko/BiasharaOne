-- Security-definer functions use the schema where this migration is applied,
-- followed only by pg_catalog. The application role has USAGE but not CREATE
-- on this schema, so it cannot shadow names on the function search path.
DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.set_biasharaone_context(
      p_business_id text,
      p_branch_id text,
      p_user_id text
    ) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_authorized boolean;
    BEGIN
      IF p_business_id IS NULL OR btrim(p_business_id) = '' THEN
        RAISE EXCEPTION 'BiasharaOne business context is required';
      END IF;
      IF p_branch_id IS NULL OR btrim(p_branch_id) = '' THEN
        RAISE EXCEPTION 'BiasharaOne branch context is required';
      END IF;
      IF p_user_id IS NULL OR btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'BiasharaOne user context is required';
      END IF;

      PERFORM set_config('app.business_id', p_business_id, true);
      PERFORM set_config('app.branch_id', p_branch_id, true);
      PERFORM set_config('app.user_id', p_user_id, true);

      SELECT EXISTS (
        SELECT 1
        FROM users u
        JOIN user_branch_assignments a
          ON a.business_id = u.business_id AND a.user_id = u.id
        JOIN branches b
          ON b.business_id = a.business_id AND b.id = a.branch_id
        WHERE u.business_id = p_business_id
          AND u.id = p_user_id
          AND u.active
          AND b.status = 'active'
          AND a.branch_id = p_branch_id
      ) INTO v_authorized;

      IF NOT COALESCE(v_authorized, false) THEN
        RAISE EXCEPTION 'Authenticated user is not assigned to this active business branch';
      END IF;
    END;
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.has_biasharaone_business_access(
      p_business_id text,
      p_user_id text
    ) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT EXISTS (
        SELECT 1
        FROM users u
        WHERE u.business_id = p_business_id
          AND u.id = p_user_id
          AND u.active
      )
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.has_biasharaone_branch_access(
      p_business_id text,
      p_branch_id text,
      p_user_id text
    ) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT EXISTS (
        SELECT 1
        FROM users u
        JOIN user_branch_assignments a
          ON a.business_id = u.business_id AND a.user_id = u.id
        JOIN branches b
          ON b.business_id = a.business_id AND b.id = a.branch_id
        WHERE u.business_id = p_business_id
          AND u.id = p_user_id
          AND u.active
          AND b.status = 'active'
          AND a.branch_id = p_branch_id
      )
    $function$
  $definition$, v_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.set_biasharaone_context(text, text, text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.has_biasharaone_business_access(text, text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.has_biasharaone_branch_access(text, text, text) FROM PUBLIC', v_schema);
END
$migration$;

CREATE TABLE categories (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  branch_id text,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  parent_id text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id),
  FOREIGN KEY (business_id, parent_id) REFERENCES categories(business_id, id)
);

CREATE TABLE expenses (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  category_id text,
  supplier_id text,
  description text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  currency text NOT NULL CHECK (char_length(currency) = 3),
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('draft', 'recorded', 'approved', 'void')),
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id),
  FOREIGN KEY (business_id, category_id) REFERENCES categories(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties(business_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users(business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);

CREATE TABLE cash_movements (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  register_shift_id text,
  movement_type text NOT NULL CHECK (movement_type IN ('opening_float', 'cash_sale', 'cash_refund', 'cash_drop', 'expense', 'adjustment')),
  amount_minor bigint NOT NULL,
  reason text NOT NULL,
  source_document_id text,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id),
  FOREIGN KEY (business_id, branch_id, register_shift_id) REFERENCES register_shifts(business_id, branch_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users(business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);

CREATE TABLE customer_account_movements (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  customer_id text NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('sale', 'payment', 'refund', 'adjustment')),
  debit_minor bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  balance_after_minor bigint NOT NULL CHECK (balance_after_minor >= 0),
  source_document_id text,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES parties(business_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users(business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);

CREATE TABLE supplier_payables (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  supplier_id text NOT NULL,
  source_document_id text,
  debit_minor bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  balance_minor bigint NOT NULL CHECK (balance_minor >= 0),
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties(business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);

CREATE TABLE audit_logs (
  id text PRIMARY KEY,
  business_id text,
  branch_id text,
  actor_id text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  outcome text NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  trace_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sync_outbox (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'processing', 'acknowledged', 'failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  UNIQUE (business_id, event_id),
  FOREIGN KEY (business_id) REFERENCES businesses(id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id)
);

CREATE TABLE sync_inbox (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'applied', 'duplicate', 'conflict', 'failed')),
  received_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  UNIQUE (business_id, event_id),
  FOREIGN KEY (business_id) REFERENCES businesses(id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id)
);

CREATE TABLE subscriptions (
  id text PRIMARY KEY,
  business_id text NOT NULL UNIQUE REFERENCES businesses(id),
  plan_code text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'trial', 'grace', 'suspended', 'cancelled')),
  period_start timestamptz,
  period_end timestamptz,
  grace_until timestamptz,
  provider_reference text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE licences (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  edition text NOT NULL CHECK (edition IN ('local', 'cloud')),
  status text NOT NULL CHECK (status IN ('issued', 'active', 'expired', 'revoked')),
  entitlement_reference text NOT NULL,
  maintenance_until timestamptz,
  issued_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  reason text,
  FOREIGN KEY (business_id) REFERENCES businesses(id)
);

ALTER TABLE stock_transfer_lines ADD COLUMN IF NOT EXISTS branch_id text;
UPDATE stock_transfer_lines l
SET branch_id = t.source_branch_id
FROM stock_transfers t
WHERE l.business_id = t.business_id
  AND l.transfer_id = t.id
  AND l.branch_id IS NULL;
ALTER TABLE stock_transfer_lines ALTER COLUMN branch_id SET NOT NULL;
ALTER TABLE stock_transfer_lines
  ADD CONSTRAINT stock_transfer_lines_branch_fk
  FOREIGN KEY (business_id, branch_id)
  REFERENCES branches(business_id, id);

ALTER TABLE stock_transfer_receipt_lines ADD COLUMN IF NOT EXISTS branch_id text;
UPDATE stock_transfer_receipt_lines l
SET branch_id = r.destination_branch_id
FROM stock_transfer_receipts r
WHERE l.business_id = r.business_id
  AND l.receipt_id = r.id
  AND l.branch_id IS NULL;
ALTER TABLE stock_transfer_receipt_lines ALTER COLUMN branch_id SET NOT NULL;
ALTER TABLE stock_transfer_receipt_lines
  ADD CONSTRAINT stock_transfer_receipt_lines_branch_fk
  FOREIGN KEY (business_id, branch_id)
  REFERENCES branches(business_id, id);

-- Replace the original tenant-only policies.
DO $$
DECLARE
  table_name text;
  tenant_tables text[] := ARRAY[
    'businesses','branches','users','user_branch_assignments','sessions','local_setup',
    'products','product_images','parties','tax_policies','subscriptions','licences',
    'audit_logs'
  ];
  branch_tables text[] := ARRAY[
    'categories','sync_outbox','sync_inbox',
    'inventory_balances','stock_movements','purchase_orders','purchase_order_lines',
    'receivings','receiving_lines','supplier_returns','supplier_return_lines',
    'stock_transfers','stock_transfer_lines','stock_transfer_receipts',
    'stock_transfer_receipt_lines','register_shifts','held_sales','held_sale_lines',
    'sales','sale_lines','sale_payments','sale_refunds','sale_refund_lines',
    'expenses','cash_movements','customer_account_movements','supplier_payables'
  ];
BEGIN
  FOREACH table_name IN ARRAY tenant_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS branch_scope ON %I', table_name);
  END LOOP;
  FOREACH table_name IN ARRAY branch_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS branch_scope ON %I', table_name);
  END LOOP;

  ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS business_scope ON businesses;
  CREATE POLICY business_scope ON businesses
    USING (
      EXISTS (
        SELECT 1
        FROM user_branch_assignments a
        JOIN users u
          ON u.business_id = a.business_id
         AND u.id = a.user_id
        WHERE u.active
          AND u.business_id = businesses.id
          AND u.id = current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      EXISTS (
        SELECT 1
        FROM user_branch_assignments a
        JOIN users u
          ON u.business_id = a.business_id
         AND u.id = a.user_id
        WHERE u.active
          AND u.business_id = businesses.id
          AND u.id = current_setting('app.user_id', true)
      )
    );

  FOREACH table_name IN ARRAY ARRAY[
    'users','user_branch_assignments','sessions','local_setup','products','product_images',
    'parties','tax_policies','subscriptions','licences','categories','audit_logs',
    'sync_outbox','sync_inbox'
  ] LOOP
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    IF table_name = 'users' THEN
      EXECUTE format(
        'CREATE POLICY business_scope ON users USING (
           business_id = current_setting(''app.business_id'', true)
           AND id = current_setting(''app.user_id'', true)
         ) WITH CHECK (
           business_id = current_setting(''app.business_id'', true)
           AND id = current_setting(''app.user_id'', true)
         )'
      );
    ELSEIF table_name = 'user_branch_assignments' THEN
      EXECUTE format(
        'CREATE POLICY business_scope ON user_branch_assignments USING (
           business_id = current_setting(''app.business_id'', true)
           AND user_id = current_setting(''app.user_id'', true)
         ) WITH CHECK (
           business_id = current_setting(''app.business_id'', true)
           AND user_id = current_setting(''app.user_id'', true)
         )'
      );
    ELSEIF table_name = 'sessions' THEN
      EXECUTE format(
        'CREATE POLICY business_scope ON sessions USING (
           business_id = current_setting(''app.business_id'', true)
           AND user_id = current_setting(''app.user_id'', true)
         ) WITH CHECK (
           business_id = current_setting(''app.business_id'', true)
           AND user_id = current_setting(''app.user_id'', true)
         )'
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY business_scope ON %I USING (
           business_id = current_setting(''app.business_id'', true)
           AND EXISTS (
             SELECT 1
             FROM user_branch_assignments a
             JOIN users member
               ON member.business_id = a.business_id
              AND member.id = a.user_id
             WHERE member.active
               AND member.business_id = %I.business_id
               AND member.id = current_setting(''app.user_id'', true)
           )
         ) WITH CHECK (
           business_id = current_setting(''app.business_id'', true)
           AND EXISTS (
             SELECT 1
             FROM user_branch_assignments a
             JOIN users member
               ON member.business_id = a.business_id
              AND member.id = a.user_id
             WHERE member.active
               AND member.business_id = %I.business_id
               AND member.id = current_setting(''app.user_id'', true)
           )
         )',
        table_name, table_name, table_name
      );
    END IF;
  END LOOP;

  ALTER TABLE branches FORCE ROW LEVEL SECURITY;
  CREATE POLICY branch_scope ON branches
    USING (
      EXISTS (
        SELECT 1
        FROM user_branch_assignments a
        JOIN users u
          ON u.business_id = a.business_id
         AND u.id = a.user_id
        WHERE u.active
          AND u.business_id = branches.business_id
          AND u.id = current_setting('app.user_id', true)
          AND a.branch_id = branches.id
      )
    )
    WITH CHECK (
      EXISTS (
        SELECT 1
        FROM user_branch_assignments a
        JOIN users u
          ON u.business_id = a.business_id
         AND u.id = a.user_id
        WHERE u.active
          AND u.business_id = branches.business_id
          AND u.id = current_setting('app.user_id', true)
          AND a.branch_id = branches.id
      )
    );

  FOREACH table_name IN ARRAY branch_tables LOOP
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    IF table_name = 'stock_transfers' THEN
      EXECUTE format(
        'CREATE POLICY branch_scope ON stock_transfers USING (
           business_id = current_setting(''app.business_id'', true)
           AND (
             source_branch_id = current_setting(''app.branch_id'', true)
             OR destination_branch_id = current_setting(''app.branch_id'', true)
           )
           AND has_biasharaone_branch_access(
             business_id,
             current_setting(''app.branch_id'', true),
             current_setting(''app.user_id'', true)
           )
         ) WITH CHECK (
           business_id = current_setting(''app.business_id'', true)
           AND (
             source_branch_id = current_setting(''app.branch_id'', true)
             OR destination_branch_id = current_setting(''app.branch_id'', true)
           )
           AND has_biasharaone_branch_access(
             business_id,
             current_setting(''app.branch_id'', true),
             current_setting(''app.user_id'', true)
           )
         )'
      );
    ELSEIF table_name = 'stock_transfer_receipts' THEN
      EXECUTE format(
        'CREATE POLICY branch_scope ON stock_transfer_receipts USING (
           business_id = current_setting(''app.business_id'', true)
           AND (
             source_branch_id = current_setting(''app.branch_id'', true)
             OR destination_branch_id = current_setting(''app.branch_id'', true)
           )
           AND has_biasharaone_branch_access(
             business_id,
             current_setting(''app.branch_id'', true),
             current_setting(''app.user_id'', true)
           )
         ) WITH CHECK (
           business_id = current_setting(''app.business_id'', true)
           AND (
             source_branch_id = current_setting(''app.branch_id'', true)
             OR destination_branch_id = current_setting(''app.branch_id'', true)
           )
           AND has_biasharaone_branch_access(
             business_id,
             current_setting(''app.branch_id'', true),
             current_setting(''app.user_id'', true)
           )
         )'
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY branch_scope ON %I USING (
           business_id = current_setting(''app.business_id'', true)
           AND branch_id = current_setting(''app.branch_id'', true)
           AND has_biasharaone_branch_access(
             business_id,
             branch_id,
             current_setting(''app.user_id'', true)
           )
         ) WITH CHECK (
           business_id = current_setting(''app.business_id'', true)
           AND branch_id = current_setting(''app.branch_id'', true)
           AND has_biasharaone_branch_access(
             business_id,
             branch_id,
             current_setting(''app.user_id'', true)
           )
         )',
        table_name
      );
    END IF;
  END LOOP;
END $$;
