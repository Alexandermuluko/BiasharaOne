CREATE TABLE supplier_payable_settlement_reversals (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  settlement_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240),
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, settlement_id),
  UNIQUE (business_id, branch_id, idempotency_key),
  FOREIGN KEY (business_id, branch_id, settlement_id)
    REFERENCES supplier_payable_settlements (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id)
    REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, actor_id)
    REFERENCES users (business_id, id)
);

CREATE TABLE supplier_return_settlement_reversals (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  settlement_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240),
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, settlement_id),
  UNIQUE (business_id, branch_id, idempotency_key),
  FOREIGN KEY (business_id, branch_id, settlement_id)
    REFERENCES supplier_return_settlements (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id)
    REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, actor_id)
    REFERENCES users (business_id, id)
);

INSERT INTO supplier_payable_settlement_reversals (
  id, business_id, branch_id, settlement_id, amount_minor, reason,
  idempotency_key, request_fingerprint, actor_id, created_at
)
SELECT 'legacy-payable-reversal:' || settlement.id,
       settlement.business_id, settlement.branch_id, settlement.id,
       settlement.amount_minor,
       COALESCE(NULLIF(trim(settlement.reversal_reason), ''), 'Legacy settlement reversal'),
       'legacy-payable-reversal:' || settlement.id,
       repeat('0', 64),
       COALESCE(settlement.reversed_by, settlement.actor_id),
       COALESCE(settlement.reversed_at, settlement.created_at)
FROM supplier_payable_settlements settlement
WHERE settlement.status = 'reversed';

INSERT INTO supplier_return_settlement_reversals (
  id, business_id, branch_id, settlement_id, amount_minor, reason,
  idempotency_key, request_fingerprint, actor_id, created_at
)
SELECT 'legacy-return-reversal:' || settlement.id,
       settlement.business_id, settlement.branch_id, settlement.id,
       settlement.amount_minor,
       COALESCE(NULLIF(trim(settlement.reversal_reason), ''), 'Legacy settlement reversal'),
       'legacy-return-reversal:' || settlement.id,
       repeat('0', 64),
       COALESCE(settlement.reversed_by, settlement.actor_id),
       COALESCE(settlement.reversed_at, settlement.created_at)
FROM supplier_return_settlements settlement
WHERE settlement.status = 'reversed';

CREATE TABLE purchase_order_over_receipt_approvals (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  purchase_order_id text NOT NULL,
  product_id text NOT NULL,
  additional_quantity numeric(14, 3) NOT NULL CHECK (additional_quantity > 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240),
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, idempotency_key, product_id),
  FOREIGN KEY (business_id, branch_id, purchase_order_id)
    REFERENCES purchase_orders (business_id, branch_id, id),
  FOREIGN KEY (business_id, purchase_order_id, product_id)
    REFERENCES purchase_order_lines (business_id, purchase_order_id, product_id),
  FOREIGN KEY (business_id, branch_id)
    REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, actor_id)
    REFERENCES users (business_id, id)
);
CREATE INDEX purchase_order_over_receipt_approvals_line
  ON purchase_order_over_receipt_approvals (
    business_id, branch_id, purchase_order_id, product_id, created_at
  );

ALTER TABLE purchase_order_lines
  DROP CONSTRAINT IF EXISTS purchase_order_lines_check,
  DROP CONSTRAINT IF EXISTS purchase_order_lines_received_quantity_check,
  ADD CONSTRAINT purchase_order_lines_received_quantity_nonnegative
    CHECK (received_quantity >= 0);

CREATE FUNCTION enforce_purchase_order_receipt_allowance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  approved_additional_quantity numeric(18, 3);
BEGIN
  EXECUTE format(
    'SELECT COALESCE(sum(additional_quantity), 0)
     FROM %I.purchase_order_over_receipt_approvals
     WHERE business_id = $1 AND branch_id = $2
       AND purchase_order_id = $3 AND product_id = $4',
    TG_TABLE_SCHEMA
  )
  INTO approved_additional_quantity
  USING NEW.business_id, NEW.branch_id, NEW.purchase_order_id, NEW.product_id;

  IF NEW.received_quantity > NEW.quantity + approved_additional_quantity THEN
    RAISE EXCEPTION 'Purchase-order received quantity exceeds its approved allowance';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER purchase_order_lines_receipt_allowance
BEFORE INSERT OR UPDATE OF quantity, received_quantity ON purchase_order_lines
FOR EACH ROW EXECUTE FUNCTION enforce_purchase_order_receipt_allowance();

CREATE FUNCTION prevent_financial_record_rewrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_user NOT IN ('biasharaone_runtime', 'biashara_test_app') THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Supplier settlement history is immutable';
END
$$;

CREATE TRIGGER supplier_payable_settlements_immutable
BEFORE UPDATE OR DELETE ON supplier_payable_settlements
FOR EACH ROW EXECUTE FUNCTION prevent_financial_record_rewrite();

CREATE TRIGGER supplier_return_settlements_immutable
BEFORE UPDATE OR DELETE ON supplier_return_settlements
FOR EACH ROW EXECUTE FUNCTION prevent_financial_record_rewrite();

CREATE TRIGGER supplier_payable_settlement_reversals_immutable
BEFORE UPDATE OR DELETE ON supplier_payable_settlement_reversals
FOR EACH ROW EXECUTE FUNCTION prevent_financial_record_rewrite();

CREATE TRIGGER supplier_return_settlement_reversals_immutable
BEFORE UPDATE OR DELETE ON supplier_return_settlement_reversals
FOR EACH ROW EXECUTE FUNCTION prevent_financial_record_rewrite();

CREATE TRIGGER purchase_order_over_receipt_approvals_immutable
BEFORE UPDATE OR DELETE ON purchase_order_over_receipt_approvals
FOR EACH ROW EXECUTE FUNCTION prevent_financial_record_rewrite();

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'supplier_payable_settlement_reversals',
    'supplier_return_settlement_reversals',
    'purchase_order_over_receipt_approvals'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY branch_scope ON %I
       USING (
         business_id = current_setting(''app.business_id'', true)
         AND has_biasharaone_branch_access(
           business_id, branch_id, current_setting(''app.user_id'', true)
         )
       )
       WITH CHECK (
         business_id = current_setting(''app.business_id'', true)
         AND branch_id = current_setting(''app.branch_id'', true)
         AND has_biasharaone_branch_access(
           business_id, branch_id, current_setting(''app.user_id'', true)
         )
       )',
      table_name
    );
  END LOOP;
END
$$;
