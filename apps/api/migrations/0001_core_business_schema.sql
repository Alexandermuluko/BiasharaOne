CREATE TABLE businesses (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  default_currency text NOT NULL DEFAULT 'KES' CHECK (char_length(default_currency) = 3),
  timezone text NOT NULL DEFAULT 'Africa/Nairobi',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE branches (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  code text NOT NULL CHECK (length(trim(code)) > 0),
  timezone text NOT NULL DEFAULT 'Africa/Nairobi',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, code)
);

CREATE TABLE users (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  full_name text NOT NULL CHECK (length(trim(full_name)) > 0),
  email text NOT NULL CHECK (email = lower(trim(email))),
  role text NOT NULL CHECK (role IN ('owner', 'branch_manager', 'cashier', 'inventory_officer', 'accountant', 'auditor')),
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX users_email_unique ON users (email);

CREATE TABLE user_branch_assignments (
  business_id text NOT NULL,
  user_id text NOT NULL,
  branch_id text NOT NULL,
  PRIMARY KEY (business_id, user_id, branch_id),
  FOREIGN KEY (business_id, user_id) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id)
);

CREATE TABLE sessions (
  token_hash char(64) PRIMARY KEY,
  business_id text NOT NULL,
  user_id text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (business_id, user_id) REFERENCES users (business_id, id)
);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE local_setup (
  setup_key text PRIMARY KEY CHECK (setup_key = 'primary'),
  business_id text NOT NULL REFERENCES businesses(id),
  owner_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, owner_id) REFERENCES users (business_id, id)
);

CREATE TABLE products (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  sku text,
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL CHECK (char_length(currency) = 3),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX products_business_sku_unique ON products (business_id, sku) WHERE sku IS NOT NULL;
CREATE INDEX products_business_created_at ON products (business_id, created_at DESC);

CREATE TABLE product_images (
  business_id text NOT NULL,
  product_id text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  data_base64 text NOT NULL CHECK (length(data_base64) > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, product_id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE parties (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  kind text NOT NULL CHECK (kind IN ('customer', 'supplier')),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  phone text,
  email text,
  address text,
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE INDEX parties_business_kind_name ON parties (business_id, kind, name);
CREATE INDEX parties_business_kind_created_at ON parties (business_id, kind, created_at DESC);

CREATE TABLE inventory_balances (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  product_id text NOT NULL,
  on_hand integer NOT NULL CHECK (on_hand >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, branch_id, product_id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE stock_movements (
  id text NOT NULL,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  product_id text NOT NULL,
  quantity_delta integer NOT NULL CHECK (quantity_delta <> 0),
  reason text NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('adjustment', 'receiving', 'supplier_return', 'sale', 'sale_return', 'transfer_dispatch', 'transfer_receipt', 'transfer_rejected')),
  source_document_id text,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (business_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);
CREATE INDEX stock_movements_branch_created_at ON stock_movements (business_id, branch_id, created_at DESC);
CREATE INDEX stock_movements_product_created_at ON stock_movements (business_id, branch_id, product_id, created_at DESC);

CREATE TABLE purchase_orders (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  order_number text NOT NULL,
  supplier_id text NOT NULL,
  supplier_name text NOT NULL,
  currency text NOT NULL CHECK (char_length(currency) = 3),
  status text NOT NULL CHECK (status IN ('draft', 'approved', 'partially_received', 'received')),
  total_cost_minor bigint NOT NULL CHECK (total_cost_minor >= 0),
  created_by text NOT NULL,
  approved_by text,
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, order_number),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, created_by) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, approved_by) REFERENCES users (business_id, id)
);
CREATE INDEX purchase_orders_branch_created_at ON purchase_orders (business_id, branch_id, created_at DESC);

CREATE TABLE purchase_order_lines (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  purchase_order_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  received_quantity integer NOT NULL DEFAULT 0 CHECK (received_quantity >= 0 AND received_quantity <= quantity),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0),
  PRIMARY KEY (business_id, purchase_order_id, product_id),
  FOREIGN KEY (business_id, branch_id, purchase_order_id) REFERENCES purchase_orders (business_id, branch_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE receivings (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  supplier_id text NOT NULL,
  supplier_name text NOT NULL,
  purchase_order_id text,
  document_number text NOT NULL,
  document_number_normalized text NOT NULL,
  currency text NOT NULL CHECK (char_length(currency) = 3),
  status text NOT NULL CHECK (status = 'received'),
  total_cost_minor bigint NOT NULL CHECK (total_cost_minor >= 0),
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, branch_id, purchase_order_id) REFERENCES purchase_orders (business_id, branch_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key),
  UNIQUE (business_id, branch_id, supplier_id, document_number_normalized)
);
CREATE INDEX receivings_branch_created_at ON receivings (business_id, branch_id, created_at DESC);

CREATE TABLE receiving_lines (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  receiving_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0 AND returned_quantity <= quantity),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0),
  PRIMARY KEY (business_id, receiving_id, product_id),
  FOREIGN KEY (business_id, branch_id, receiving_id) REFERENCES receivings (business_id, branch_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE supplier_returns (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  return_number text NOT NULL,
  receiving_id text NOT NULL,
  receiving_document_number text NOT NULL,
  supplier_id text NOT NULL,
  supplier_name text NOT NULL,
  currency text NOT NULL CHECK (char_length(currency) = 3),
  status text NOT NULL CHECK (status = 'returned'),
  reason text NOT NULL,
  total_cost_minor bigint NOT NULL CHECK (total_cost_minor >= 0),
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id, receiving_id) REFERENCES receivings (business_id, branch_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);
CREATE INDEX supplier_returns_receiving ON supplier_returns (business_id, branch_id, receiving_id);
CREATE INDEX supplier_returns_branch_created_at ON supplier_returns (business_id, branch_id, created_at DESC);

CREATE TABLE supplier_return_lines (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  supplier_return_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0),
  PRIMARY KEY (business_id, supplier_return_id, product_id),
  FOREIGN KEY (business_id, branch_id, supplier_return_id) REFERENCES supplier_returns (business_id, branch_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE stock_transfers (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  source_branch_id text NOT NULL,
  destination_branch_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('in_transit', 'partially_received', 'completed')),
  created_by text NOT NULL,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  CHECK (source_branch_id <> destination_branch_id),
  FOREIGN KEY (business_id, source_branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, destination_branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, created_by) REFERENCES users (business_id, id),
  UNIQUE (business_id, source_branch_id, idempotency_key)
);
CREATE INDEX stock_transfers_source_created_at ON stock_transfers (business_id, source_branch_id, created_at DESC);
CREATE INDEX stock_transfers_destination_created_at ON stock_transfers (business_id, destination_branch_id, created_at DESC);

CREATE TABLE stock_transfer_lines (
  business_id text NOT NULL,
  transfer_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  accepted_quantity integer NOT NULL DEFAULT 0 CHECK (accepted_quantity >= 0),
  rejected_quantity integer NOT NULL DEFAULT 0 CHECK (rejected_quantity >= 0),
  PRIMARY KEY (business_id, transfer_id, product_id),
  CHECK (accepted_quantity + rejected_quantity <= quantity),
  FOREIGN KEY (business_id, transfer_id) REFERENCES stock_transfers (business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE stock_transfer_receipts (
  id text PRIMARY KEY,
  transfer_id text NOT NULL,
  business_id text NOT NULL,
  source_branch_id text NOT NULL,
  destination_branch_id text NOT NULL,
  received_by text NOT NULL,
  rejection_reason text,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, transfer_id) REFERENCES stock_transfers (business_id, id),
  FOREIGN KEY (business_id, source_branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, destination_branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, received_by) REFERENCES users (business_id, id),
  UNIQUE (business_id, destination_branch_id, idempotency_key)
);
CREATE INDEX stock_transfer_receipts_transfer_created_at ON stock_transfer_receipts (business_id, transfer_id, created_at);

CREATE TABLE stock_transfer_receipt_lines (
  business_id text NOT NULL,
  receipt_id text NOT NULL,
  product_id text NOT NULL,
  accepted_quantity integer NOT NULL CHECK (accepted_quantity >= 0),
  rejected_quantity integer NOT NULL CHECK (rejected_quantity >= 0),
  PRIMARY KEY (business_id, receipt_id, product_id),
  CHECK (accepted_quantity + rejected_quantity > 0),
  FOREIGN KEY (business_id, receipt_id) REFERENCES stock_transfer_receipts (business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE tax_policies (
  id text PRIMARY KEY,
  business_id text NOT NULL UNIQUE REFERENCES businesses(id),
  name text NOT NULL,
  rate_bps integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  price_includes_tax boolean NOT NULL,
  currency text NOT NULL CHECK (char_length(currency) = 3),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, updated_by) REFERENCES users (business_id, id)
);

CREATE TABLE register_shifts (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  opened_by text NOT NULL,
  opened_at timestamptz NOT NULL,
  opening_float_minor bigint NOT NULL CHECK (opening_float_minor >= 0),
  cash_sales_minor bigint NOT NULL DEFAULT 0 CHECK (cash_sales_minor >= 0),
  cash_refunds_minor bigint NOT NULL DEFAULT 0 CHECK (cash_refunds_minor >= 0),
  status text NOT NULL CHECK (status IN ('open', 'closed')),
  closed_by text,
  closed_at timestamptz,
  counted_cash_minor bigint CHECK (counted_cash_minor >= 0),
  expected_cash_minor bigint CHECK (expected_cash_minor >= 0),
  variance_minor bigint,
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, opened_by) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, closed_by) REFERENCES users (business_id, id)
);
CREATE UNIQUE INDEX register_shifts_one_open_per_branch ON register_shifts (business_id, branch_id) WHERE status = 'open';

CREATE TABLE held_sales (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  held_by text NOT NULL,
  label text,
  customer_id text,
  customer_name text,
  status text NOT NULL CHECK (status IN ('held', 'completed', 'cancelled')),
  idempotency_key text NOT NULL,
  completed_sale_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, held_by) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES parties (business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);
CREATE INDEX held_sales_branch_status_updated_at ON held_sales (business_id, branch_id, status, updated_at DESC);

CREATE TABLE held_sale_lines (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  held_sale_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (business_id, held_sale_id, product_id),
  FOREIGN KEY (business_id, branch_id, held_sale_id) REFERENCES held_sales (business_id, branch_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE sales (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  register_shift_id text NOT NULL,
  cashier_id text NOT NULL,
  customer_id text,
  customer_name text,
  submission_key text NOT NULL,
  held_sale_id text,
  request_fingerprint char(64) NOT NULL,
  status text NOT NULL CHECK (status IN ('completed', 'partially_refunded', 'refunded')),
  currency text NOT NULL CHECK (char_length(currency) = 3),
  tax_policy_snapshot jsonb,
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= total_minor),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, branch_id, register_shift_id) REFERENCES register_shifts (business_id, branch_id, id),
  FOREIGN KEY (business_id, cashier_id) REFERENCES users (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, branch_id, held_sale_id) REFERENCES held_sales (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, submission_key),
  UNIQUE (business_id, branch_id, held_sale_id)
);
CREATE INDEX sales_branch_created_at ON sales (business_id, branch_id, created_at DESC);

ALTER TABLE held_sales
  ADD CONSTRAINT held_sales_completed_sale_fk
  FOREIGN KEY (business_id, completed_sale_id) REFERENCES sales (business_id, id);

CREATE TABLE sale_lines (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  sale_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  sku text,
  quantity integer NOT NULL CHECK (quantity > 0),
  returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0 AND returned_quantity <= quantity),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= total_minor),
  PRIMARY KEY (business_id, sale_id, product_id),
  FOREIGN KEY (business_id, branch_id, sale_id) REFERENCES sales (business_id, branch_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

CREATE TABLE sale_payments (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  sale_id text NOT NULL,
  tender text NOT NULL CHECK (tender = 'cash'),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  cash_tendered_minor bigint NOT NULL CHECK (cash_tendered_minor >= amount_minor),
  change_minor bigint NOT NULL CHECK (change_minor = cash_tendered_minor - amount_minor),
  status text NOT NULL CHECK (status = 'completed'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, branch_id, sale_id) REFERENCES sales (business_id, branch_id, id),
  UNIQUE (sale_id)
);

CREATE TABLE sale_refunds (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  refund_number text NOT NULL,
  sale_id text NOT NULL,
  register_shift_id text NOT NULL,
  currency text NOT NULL CHECK (char_length(currency) = 3),
  reason text NOT NULL,
  total_refund_minor bigint NOT NULL CHECK (total_refund_minor >= 0),
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id, sale_id) REFERENCES sales (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id, register_shift_id) REFERENCES register_shifts (business_id, branch_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id),
  UNIQUE (business_id, branch_id, idempotency_key)
);
CREATE INDEX sale_refunds_branch_created_at ON sale_refunds (business_id, branch_id, created_at DESC);
CREATE INDEX sale_refunds_sale ON sale_refunds (business_id, branch_id, sale_id);

CREATE TABLE sale_refund_lines (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  refund_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  PRIMARY KEY (business_id, refund_id, product_id),
  FOREIGN KEY (business_id, branch_id, refund_id) REFERENCES sale_refunds (business_id, branch_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products (business_id, id)
);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'branches', 'users', 'user_branch_assignments', 'sessions', 'local_setup',
    'products', 'product_images', 'parties', 'inventory_balances', 'stock_movements',
    'purchase_orders', 'purchase_order_lines', 'receivings', 'receiving_lines',
    'supplier_returns', 'supplier_return_lines', 'stock_transfers', 'stock_transfer_lines',
    'stock_transfer_receipts', 'stock_transfer_receipt_lines', 'tax_policies', 'register_shifts',
    'held_sales', 'held_sale_lines', 'sales', 'sale_lines', 'sale_payments', 'sale_refunds',
    'sale_refund_lines'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY business_scope ON %I USING (business_id = current_setting(''app.business_id'', true)) WITH CHECK (business_id = current_setting(''app.business_id'', true))',
      table_name
    );
  END LOOP;
END $$;

ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
CREATE POLICY business_scope ON businesses
  USING (id = current_setting('app.business_id', true))
  WITH CHECK (id = current_setting('app.business_id', true));
