ALTER TABLE purchase_orders
  ADD COLUMN cancelled_by text,
  ADD COLUMN cancelled_at timestamptz;

ALTER TABLE purchase_orders
  DROP CONSTRAINT purchase_orders_status_check,
  ADD CONSTRAINT purchase_orders_status_check
    CHECK (status IN ('draft', 'approved', 'partially_received', 'received', 'cancelled')),
  ADD CONSTRAINT purchase_orders_cancelled_by_fkey
    FOREIGN KEY (business_id, cancelled_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT purchase_orders_cancelled_state_check
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL));

ALTER TABLE purchase_order_lines
  ALTER COLUMN quantity TYPE numeric(18, 3) USING quantity::numeric(18, 3),
  ALTER COLUMN received_quantity TYPE numeric(18, 3) USING received_quantity::numeric(18, 3),
  ADD COLUMN unit_of_measure text,
  ADD COLUMN base_units_per_unit numeric(18, 3) NOT NULL DEFAULT 1,
  ADD COLUMN removed boolean NOT NULL DEFAULT false;

UPDATE purchase_order_lines line
SET unit_of_measure = product.unit_of_measure
FROM products product
WHERE product.business_id = line.business_id
  AND product.id = line.product_id;

ALTER TABLE purchase_order_lines
  ALTER COLUMN unit_of_measure SET NOT NULL,
  ADD CONSTRAINT purchase_order_lines_unit_check
    CHECK (length(trim(unit_of_measure)) BETWEEN 1 AND 24),
  ADD CONSTRAINT purchase_order_lines_conversion_check
    CHECK (base_units_per_unit > 0);

ALTER TABLE receivings
  ADD COLUMN notes text,
  ADD COLUMN delivery_reference text;

ALTER TABLE receiving_lines
  ADD COLUMN unit_of_measure text,
  ADD COLUMN base_units_per_unit numeric(18, 3) NOT NULL DEFAULT 1,
  ADD COLUMN rejected_quantity numeric(18, 3) NOT NULL DEFAULT 0
    CHECK (rejected_quantity >= 0);

UPDATE receiving_lines line
SET unit_of_measure = product.unit_of_measure
FROM products product
WHERE product.business_id = line.business_id
  AND product.id = line.product_id;

ALTER TABLE receiving_lines
  ALTER COLUMN unit_of_measure SET NOT NULL,
  ADD CONSTRAINT receiving_lines_unit_check
    CHECK (length(trim(unit_of_measure)) BETWEEN 1 AND 24),
  ADD CONSTRAINT receiving_lines_conversion_check
    CHECK (base_units_per_unit > 0);

ALTER TABLE supplier_return_lines
  ADD COLUMN unit_of_measure text,
  ADD COLUMN base_units_per_unit numeric(18, 3) NOT NULL DEFAULT 1;

UPDATE supplier_return_lines return_line
SET unit_of_measure = receiving_line.unit_of_measure,
    base_units_per_unit = receiving_line.base_units_per_unit
FROM supplier_returns supplier_return, receiving_lines receiving_line
WHERE supplier_return.business_id = return_line.business_id
  AND supplier_return.branch_id = return_line.branch_id
  AND supplier_return.id = return_line.supplier_return_id
  AND receiving_line.business_id = supplier_return.business_id
  AND receiving_line.branch_id = supplier_return.branch_id
  AND receiving_line.receiving_id = supplier_return.receiving_id
  AND receiving_line.product_id = return_line.product_id;

UPDATE supplier_return_lines return_line
SET unit_of_measure = product.unit_of_measure
FROM products product
WHERE return_line.unit_of_measure IS NULL
  AND product.business_id = return_line.business_id
  AND product.id = return_line.product_id;

ALTER TABLE supplier_return_lines
  ALTER COLUMN unit_of_measure SET NOT NULL,
  ADD CONSTRAINT supplier_return_lines_unit_check
    CHECK (length(trim(unit_of_measure)) BETWEEN 1 AND 24),
  ADD CONSTRAINT supplier_return_lines_conversion_check
    CHECK (base_units_per_unit > 0);

CREATE TABLE product_unit_conversions (
  business_id text NOT NULL,
  product_id text NOT NULL,
  unit_of_measure text NOT NULL CHECK (length(trim(unit_of_measure)) BETWEEN 1 AND 24),
  base_units_per_unit numeric(18, 3) NOT NULL CHECK (base_units_per_unit > 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, product_id, unit_of_measure),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id),
  FOREIGN KEY (business_id, updated_by) REFERENCES users (business_id, id)
);

ALTER TABLE inventory_balances
  ADD COLUMN average_unit_cost_minor numeric(20, 6);

ALTER TABLE stock_movements
  ADD COLUMN unit_cost_minor numeric(20, 6);

ALTER TABLE supplier_payables
  DROP CONSTRAINT supplier_payables_balance_minor_check,
  ADD CONSTRAINT supplier_payables_balance_minor_range_check
    CHECK (balance_minor BETWEEN -9000000000000000000 AND 9000000000000000000);

CREATE INDEX supplier_payables_supplier_created_at
  ON supplier_payables (business_id, branch_id, supplier_id, created_at DESC);

ALTER TABLE inventory_counts
  ADD COLUMN cancelled_by text,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN submitted_by text,
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN approved_by text,
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN reversed_by text,
  ADD COLUMN reversed_at timestamptz,
  ADD CONSTRAINT inventory_counts_cancelled_by_fkey
    FOREIGN KEY (business_id, cancelled_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT inventory_counts_submitted_by_fkey
    FOREIGN KEY (business_id, submitted_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT inventory_counts_approved_by_fkey
    FOREIGN KEY (business_id, approved_by) REFERENCES users (business_id, id),
  ADD CONSTRAINT inventory_counts_reversed_by_fkey
    FOREIGN KEY (business_id, reversed_by) REFERENCES users (business_id, id);

ALTER TABLE inventory_counts
  DROP CONSTRAINT inventory_counts_status_check,
  DROP CONSTRAINT inventory_counts_check,
  ADD CONSTRAINT inventory_counts_status_check
    CHECK (status IN ('open', 'submitted', 'approved', 'reconciled', 'cancelled', 'reversed')),
  ADD CONSTRAINT inventory_counts_submitted_actor_check
    CHECK ((submitted_at IS NULL) = (submitted_by IS NULL)),
  ADD CONSTRAINT inventory_counts_approved_actor_check
    CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  ADD CONSTRAINT inventory_counts_submitted_state_check
    CHECK (status NOT IN ('submitted', 'approved', 'reconciled', 'reversed') OR submitted_at IS NOT NULL),
  ADD CONSTRAINT inventory_counts_approved_state_check
    CHECK (status NOT IN ('approved', 'reconciled', 'reversed') OR approved_at IS NOT NULL),
  ADD CONSTRAINT inventory_counts_reconciled_actor_check
    CHECK ((reconciled_at IS NULL) = (reconciled_by IS NULL)),
  ADD CONSTRAINT inventory_counts_cancelled_state_check
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)),
  ADD CONSTRAINT inventory_counts_reversed_state_check
    CHECK ((status = 'reversed') = (reversed_at IS NOT NULL AND reversed_by IS NOT NULL)),
  ADD CONSTRAINT inventory_counts_reconciled_state_check
    CHECK (status NOT IN ('reconciled', 'reversed') OR reconciled_at IS NOT NULL);

ALTER TABLE product_unit_conversions ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_unit_conversions FORCE ROW LEVEL SECURITY;
CREATE POLICY business_scope ON product_unit_conversions
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_business_access(business_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_business_access(business_id, current_setting('app.user_id', true))
  );
