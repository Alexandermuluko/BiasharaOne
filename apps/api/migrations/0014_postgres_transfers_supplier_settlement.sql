ALTER TABLE stock_transfers
  DROP CONSTRAINT stock_transfers_status_check,
  ADD CONSTRAINT stock_transfers_status_check
    CHECK (status IN (
      'draft', 'submitted', 'approved', 'dispatched',
      'in_transit', 'partially_received', 'completed', 'cancelled'
    )),
  ADD COLUMN submitted_by text,
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN approved_by text,
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN dispatched_by text,
  ADD COLUMN dispatched_at timestamptz,
  ADD COLUMN cancelled_by text,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancellation_reason text;

ALTER TABLE stock_transfers
  ADD CONSTRAINT stock_transfers_submitted_actor_fk
    FOREIGN KEY (business_id, submitted_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT stock_transfers_approved_actor_fk
    FOREIGN KEY (business_id, approved_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT stock_transfers_dispatched_actor_fk
    FOREIGN KEY (business_id, dispatched_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT stock_transfers_cancelled_actor_fk
    FOREIGN KEY (business_id, cancelled_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT stock_transfers_cancelled_state_check
    CHECK (
      (status = 'cancelled' AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)
      OR status <> 'cancelled'
    );

CREATE TABLE stock_in_transit (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  product_id text NOT NULL,
  quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, branch_id, product_id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

ALTER TABLE stock_transfer_lines
  ALTER COLUMN quantity TYPE numeric(18,3) USING quantity::numeric(18,3),
  ALTER COLUMN accepted_quantity TYPE numeric(18,3) USING accepted_quantity::numeric(18,3),
  ALTER COLUMN rejected_quantity TYPE numeric(18,3) USING rejected_quantity::numeric(18,3),
  ADD COLUMN unit_of_measure text,
  ADD COLUMN base_units_per_unit numeric(18,3) NOT NULL DEFAULT 1;

UPDATE stock_transfer_lines line
SET unit_of_measure = product.unit_of_measure
FROM stock_transfers transfer, products product
WHERE transfer.business_id = line.business_id
  AND transfer.id = line.transfer_id
  AND product.business_id = line.business_id
  AND product.id = line.product_id;

ALTER TABLE stock_transfer_lines
  ALTER COLUMN unit_of_measure SET NOT NULL,
  ADD CONSTRAINT stock_transfer_lines_unit_check
    CHECK (length(trim(unit_of_measure)) BETWEEN 1 AND 24),
  ADD CONSTRAINT stock_transfer_lines_conversion_check
    CHECK (base_units_per_unit > 0);

ALTER TABLE stock_transfer_receipt_lines
  ALTER COLUMN accepted_quantity TYPE numeric(18,3) USING accepted_quantity::numeric(18,3),
  ALTER COLUMN rejected_quantity TYPE numeric(18,3) USING rejected_quantity::numeric(18,3),
  ADD COLUMN unit_of_measure text,
  ADD COLUMN base_units_per_unit numeric(18,3) NOT NULL DEFAULT 1;

UPDATE stock_transfer_receipt_lines receipt_line
SET unit_of_measure = transfer_line.unit_of_measure,
    base_units_per_unit = transfer_line.base_units_per_unit
FROM stock_transfer_receipts receipt,
     stock_transfers transfer,
     stock_transfer_lines transfer_line
WHERE receipt_line.business_id = receipt.business_id
  AND receipt_line.receipt_id = receipt.id
  AND transfer.business_id = receipt.business_id
  AND transfer.id = receipt.transfer_id
  AND transfer_line.business_id = receipt.business_id
  AND transfer_line.transfer_id = transfer.id
  AND transfer_line.product_id = receipt_line.product_id;

ALTER TABLE stock_transfer_receipt_lines
  ALTER COLUMN unit_of_measure SET NOT NULL,
  ADD CONSTRAINT stock_transfer_receipt_lines_unit_check
    CHECK (length(trim(unit_of_measure)) BETWEEN 1 AND 24),
  ADD CONSTRAINT stock_transfer_receipt_lines_conversion_check
    CHECK (base_units_per_unit > 0);

CREATE TABLE supplier_payable_settlements (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  supplier_id text NOT NULL,
  source_document_id text,
  settlement_number text NOT NULL,
  method text NOT NULL CHECK (method IN ('cash', 'bank', 'mpesa', 'card', 'supplier_credit')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL CHECK (status IN ('posted', 'reversed')),
  reference text,
  reason text,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  actor_id text NOT NULL,
  reversed_by text,
  reversed_at timestamptz,
  reversal_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, settlement_number),
  UNIQUE (business_id, branch_id, idempotency_key),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, reversed_by) REFERENCES users (business_id, id),
  CONSTRAINT supplier_payable_settlements_fingerprint_format
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE INDEX supplier_payable_settlements_supplier_created
  ON supplier_payable_settlements (business_id, branch_id, supplier_id, created_at DESC);

ALTER TABLE supplier_returns
  ADD COLUMN approval_status text NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN approved_by text,
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN settlement_status text NOT NULL DEFAULT 'unsettled'
    CHECK (settlement_status IN ('unsettled', 'partially_settled', 'settled')),
  ADD COLUMN settled_minor bigint NOT NULL DEFAULT 0 CHECK (settled_minor >= 0),
  ADD COLUMN credit_number text,
  ADD COLUMN credit_reference text,
  ADD COLUMN settlement_notes text,
  ADD CONSTRAINT supplier_returns_approved_actor_fk
    FOREIGN KEY (business_id, approved_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT supplier_returns_settlement_amount_check
    CHECK (settled_minor <= total_cost_minor);

CREATE TABLE supplier_return_settlements (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  supplier_return_id text NOT NULL,
  supplier_id text NOT NULL,
  settlement_number text NOT NULL,
  method text NOT NULL CHECK (method IN ('supplier_credit', 'cash', 'bank', 'mpesa', 'card')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL CHECK (status IN ('posted', 'reversed')),
  reference text,
  reason text,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  actor_id text NOT NULL,
  reversed_by text,
  reversed_at timestamptz,
  reversal_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, settlement_number),
  UNIQUE (business_id, branch_id, idempotency_key),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, branch_id, supplier_return_id) REFERENCES supplier_returns (business_id, branch_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, reversed_by) REFERENCES users (business_id, id),
  CONSTRAINT supplier_return_settlements_fingerprint_format
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE INDEX supplier_return_settlements_return
  ON supplier_return_settlements (business_id, branch_id, supplier_return_id, created_at);

ALTER TABLE purchase_orders
  ADD COLUMN expected_delivery_date date,
  ADD COLUMN discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  ADD COLUMN tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  ADD COLUMN tax_configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN over_receipt_approved_by text,
  ADD COLUMN over_receipt_approved_at timestamptz,
  ADD COLUMN over_receipt_reason text,
  ADD CONSTRAINT purchase_orders_over_receipt_actor_fk
    FOREIGN KEY (business_id, over_receipt_approved_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT purchase_orders_over_receipt_approval_check
    CHECK (
      (over_receipt_approved_by IS NULL AND over_receipt_approved_at IS NULL AND over_receipt_reason IS NULL)
      OR (over_receipt_approved_by IS NOT NULL AND over_receipt_approved_at IS NOT NULL
          AND length(trim(over_receipt_reason)) BETWEEN 3 AND 240)
    );

CREATE TABLE supplier_products (
  business_id text NOT NULL,
  supplier_id text NOT NULL,
  product_id text NOT NULL,
  supplier_sku text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, supplier_id, product_id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'stock_in_transit',
    'supplier_payable_settlements',
    'supplier_return_settlements',
    'supplier_products'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END
$$;

CREATE POLICY stock_in_transit_branch_scope ON stock_in_transit
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  );

CREATE POLICY supplier_payable_settlements_branch_scope ON supplier_payable_settlements
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  );

CREATE POLICY supplier_return_settlements_branch_scope ON supplier_return_settlements
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  );

CREATE POLICY supplier_products_business_scope ON supplier_products
  USING (has_biasharaone_business_access(business_id, current_setting('app.user_id', true)))
  WITH CHECK (has_biasharaone_business_access(business_id, current_setting('app.user_id', true)));
