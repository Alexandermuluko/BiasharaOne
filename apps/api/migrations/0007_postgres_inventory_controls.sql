ALTER TABLE products
  ADD COLUMN quantity_precision smallint NOT NULL DEFAULT 0
  CHECK (quantity_precision BETWEEN 0 AND 3);

ALTER TABLE inventory_balances
  ALTER COLUMN on_hand TYPE numeric(18, 3) USING on_hand::numeric(18, 3);
ALTER TABLE stock_movements
  ALTER COLUMN quantity_delta TYPE numeric(18, 3) USING quantity_delta::numeric(18, 3),
  ALTER COLUMN balance_after TYPE numeric(18, 3) USING balance_after::numeric(18, 3);
ALTER TABLE receiving_lines
  ALTER COLUMN quantity TYPE numeric(18, 3) USING quantity::numeric(18, 3),
  ALTER COLUMN returned_quantity TYPE numeric(18, 3) USING returned_quantity::numeric(18, 3);
ALTER TABLE supplier_return_lines
  ALTER COLUMN quantity TYPE numeric(18, 3) USING quantity::numeric(18, 3);

ALTER TABLE stock_movements
  DROP CONSTRAINT stock_movements_movement_type_check;
ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN (
    'adjustment', 'receiving', 'supplier_return', 'sale', 'sale_return',
    'transfer_dispatch', 'transfer_receipt', 'transfer_rejected', 'count_reconciliation'
  ));

CREATE TABLE inventory_thresholds (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  product_id text NOT NULL,
  low_stock_threshold numeric(18, 3) NOT NULL CHECK (low_stock_threshold >= 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, branch_id, product_id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id),
  FOREIGN KEY (business_id, updated_by) REFERENCES users (business_id, id)
);

CREATE TABLE inventory_counts (
  id text NOT NULL,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reconciled', 'cancelled')),
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  started_by text NOT NULL,
  reconciled_by text,
  started_at timestamptz NOT NULL DEFAULT now(),
  reconciled_at timestamptz,
  PRIMARY KEY (business_id, id),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, idempotency_key),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, started_by) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, reconciled_by) REFERENCES users (business_id, id),
  CHECK ((status = 'reconciled') = (reconciled_at IS NOT NULL AND reconciled_by IS NOT NULL))
);
CREATE INDEX inventory_counts_branch_created_at
  ON inventory_counts (business_id, branch_id, started_at DESC);

CREATE TABLE inventory_count_lines (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  count_id text NOT NULL,
  product_id text NOT NULL,
  expected_on_hand numeric(18, 3) NOT NULL CHECK (expected_on_hand >= 0),
  counted_on_hand numeric(18, 3) CHECK (counted_on_hand >= 0),
  applied_delta numeric(18, 3) NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, count_id, product_id),
  FOREIGN KEY (business_id, branch_id, count_id)
    REFERENCES inventory_counts (business_id, branch_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);
CREATE INDEX inventory_count_lines_branch_product
  ON inventory_count_lines (business_id, branch_id, product_id);

DO $migration$
DECLARE
  v_schema text := current_schema();
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'inventory_thresholds', 'inventory_counts', 'inventory_count_lines'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format($policy$
      CREATE POLICY branch_scope ON %1$I
      USING (
        business_id = current_setting('app.business_id', true)
        AND branch_id = current_setting('app.branch_id', true)
        AND %2$I.has_biasharaone_branch_access(
          business_id, branch_id, current_setting('app.user_id', true)
        )
      )
      WITH CHECK (
        business_id = current_setting('app.business_id', true)
        AND branch_id = current_setting('app.branch_id', true)
        AND %2$I.has_biasharaone_branch_access(
          business_id, branch_id, current_setting('app.user_id', true)
        )
      )
    $policy$, v_table, v_schema);
  END LOOP;
END
$migration$;
