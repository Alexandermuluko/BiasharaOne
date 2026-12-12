ALTER TABLE parties
  ADD COLUMN credit_limit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0);

CREATE TABLE tax_classes (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 24),
  rate_bps integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  price_includes_tax boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, code),
  FOREIGN KEY (business_id, created_by) REFERENCES users (business_id, id)
);
CREATE INDEX tax_classes_business_active ON tax_classes (business_id, active, code);

ALTER TABLE sales
  ADD COLUMN line_discount_minor bigint NOT NULL DEFAULT 0 CHECK (line_discount_minor >= 0),
  ADD COLUMN sale_discount_minor bigint NOT NULL DEFAULT 0 CHECK (sale_discount_minor >= 0),
  ADD COLUMN discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  ADD COLUMN paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  ADD COLUMN outstanding_minor bigint NOT NULL DEFAULT 0 CHECK (outstanding_minor >= 0),
  ADD COLUMN credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  ADD COLUMN payment_status text NOT NULL DEFAULT 'completed'
    CHECK (payment_status IN ('pending', 'partial', 'completed', 'credit')),
  ADD COLUMN discount_snapshot jsonb,
  ADD COLUMN tax_snapshot jsonb;

ALTER TABLE sales
  ADD CONSTRAINT sales_paid_outstanding_total_check
    CHECK (paid_minor + outstanding_minor = total_minor - refunded_minor),
  ADD CONSTRAINT sales_credit_matches_credit_status
    CHECK (
      (payment_status = 'credit' AND credit_minor > 0) OR
      (payment_status <> 'credit' AND credit_minor = 0)
    ),
  ADD CONSTRAINT sales_discount_total_check
    CHECK (discount_minor = line_discount_minor + sale_discount_minor);

ALTER TABLE sale_lines
  ADD COLUMN line_discount_minor bigint NOT NULL DEFAULT 0 CHECK (line_discount_minor >= 0),
  ADD COLUMN discount_snapshot jsonb,
  ADD COLUMN tax_class_id text,
  ADD COLUMN tax_class_snapshot jsonb;

ALTER TABLE sale_payments
  DROP CONSTRAINT IF EXISTS sale_payments_tender_check,
  DROP CONSTRAINT IF EXISTS sale_payments_status_check,
  DROP CONSTRAINT IF EXISTS sale_payments_cash_tendered_minor_check,
  DROP CONSTRAINT IF EXISTS sale_payments_change_minor_check,
  DROP CONSTRAINT IF EXISTS sale_payments_amount_minor_check,
  ALTER COLUMN cash_tendered_minor DROP NOT NULL,
  ALTER COLUMN change_minor DROP NOT NULL,
  ADD COLUMN tender_reference text,
  ADD COLUMN provider text,
  ADD COLUMN provider_reference text,
  ADD COLUMN idempotency_key text,
  ADD COLUMN request_fingerprint char(64),
  ADD COLUMN allocation_minor bigint,
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN failed_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE sale_payments
SET allocation_minor = amount_minor,
    idempotency_key = 'legacy-' || id,
    request_fingerprint = repeat('0', 64),
    confirmed_at = created_at,
    tender_reference = NULL,
    provider = NULL,
    status = 'confirmed';

ALTER TABLE sale_payments
  ALTER COLUMN allocation_minor SET NOT NULL,
  ALTER COLUMN idempotency_key SET NOT NULL,
  ALTER COLUMN request_fingerprint SET NOT NULL,
  ADD CONSTRAINT sale_payments_tender_check
    CHECK (tender IN ('cash', 'mpesa', 'card', 'bank', 'credit')),
  ADD CONSTRAINT sale_payments_status_check
    CHECK (status IN ('pending', 'confirmed', 'failed', 'cancelled', 'reversed')),
  ADD CONSTRAINT sale_payments_cash_consistency_check
    CHECK (
      (tender = 'cash' AND cash_tendered_minor IS NOT NULL AND change_minor IS NOT NULL
        AND cash_tendered_minor >= amount_minor
        AND change_minor = cash_tendered_minor - amount_minor)
      OR
      (tender <> 'cash' AND cash_tendered_minor IS NULL AND change_minor IS NULL)
    ),
  ADD CONSTRAINT sale_payments_amount_check
    CHECK (amount_minor >= 0 AND allocation_minor >= 0 AND allocation_minor <= amount_minor),
  ADD CONSTRAINT sale_payments_provider_check
    CHECK (
      (tender IN ('mpesa', 'card', 'bank') AND provider IS NOT NULL)
      OR (tender IN ('cash', 'credit') AND provider IS NULL)
    ),
  ADD CONSTRAINT sale_payments_confirmation_check
    CHECK (
      (status = 'confirmed' AND confirmed_at IS NOT NULL AND failed_at IS NULL AND cancelled_at IS NULL)
      OR (status = 'pending' AND confirmed_at IS NULL AND failed_at IS NULL AND cancelled_at IS NULL)
      OR (status = 'failed' AND confirmed_at IS NULL AND failed_at IS NOT NULL AND cancelled_at IS NULL)
      OR (status = 'cancelled' AND confirmed_at IS NULL AND failed_at IS NULL AND cancelled_at IS NOT NULL)
      OR (status = 'reversed' AND confirmed_at IS NOT NULL)
    ),
  ADD CONSTRAINT sale_payments_fingerprint_format
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$');

ALTER TABLE sale_payments
  DROP CONSTRAINT IF EXISTS sale_payments_sale_id_key;

CREATE UNIQUE INDEX sale_payments_sale_tender
  ON sale_payments (business_id, branch_id, sale_id, tender, idempotency_key);
CREATE UNIQUE INDEX sale_payments_business_branch_idempotency
  ON sale_payments (business_id, branch_id, idempotency_key);
CREATE UNIQUE INDEX sale_payments_provider_reference
  ON sale_payments (business_id, branch_id, provider, provider_reference)
  WHERE provider_reference IS NOT NULL;
CREATE INDEX sale_payments_sale_status ON sale_payments (business_id, branch_id, sale_id, status);
ALTER TABLE sale_payments
  ADD CONSTRAINT sale_payments_business_branch_id_unique
    UNIQUE (business_id, branch_id, id);

CREATE TABLE payment_events (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  sale_id text,
  payment_id text,
  event_type text NOT NULL CHECK (event_type IN (
    'initiated', 'pending', 'confirmed', 'failed', 'cancelled',
    'reversed', 'callback_accepted', 'callback_rejected'
  )),
  provider text,
  provider_reference text,
  callback_hash char(64),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id text,
  trace_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, branch_id, sale_id) REFERENCES sales (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id, payment_id) REFERENCES sale_payments (business_id, branch_id, id)
);
CREATE INDEX payment_events_provider_reference ON payment_events (business_id, branch_id, provider, provider_reference, created_at);
CREATE UNIQUE INDEX payment_events_callback_hash
  ON payment_events (business_id, branch_id, callback_hash)
  WHERE callback_hash IS NOT NULL;

CREATE TABLE payment_reversals (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  sale_id text NOT NULL,
  payment_id text NOT NULL,
  register_shift_id text,
  reversal_number text NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  provider text,
  provider_reference text,
  status text NOT NULL CHECK (status IN ('pending', 'confirmed', 'failed')),
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL,
  actor_id text NOT NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, reversal_number),
  UNIQUE (business_id, branch_id, idempotency_key),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, branch_id, sale_id) REFERENCES sales (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id, payment_id) REFERENCES sale_payments (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id, register_shift_id) REFERENCES register_shifts (business_id, branch_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id),
  CONSTRAINT payment_reversals_fingerprint_format
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE INDEX payment_reversals_sale ON payment_reversals (business_id, branch_id, sale_id, created_at);

CREATE TABLE customer_account_balances (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  customer_id text NOT NULL,
  balance_minor bigint NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, branch_id, customer_id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES parties (business_id, id)
);
CREATE INDEX customer_account_balances_branch ON customer_account_balances (business_id, branch_id, balance_minor);

CREATE TABLE cash_variance_records (
  id text PRIMARY KEY,
  business_id text NOT NULL,
  branch_id text NOT NULL,
  register_shift_id text NOT NULL,
  counted_cash_minor bigint NOT NULL CHECK (counted_cash_minor >= 0),
  expected_cash_minor bigint NOT NULL CHECK (expected_cash_minor >= 0),
  variance_minor bigint NOT NULL,
  reason text,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, idempotency_key),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, branch_id, register_shift_id) REFERENCES register_shifts (business_id, branch_id, id),
  FOREIGN KEY (business_id, actor_id) REFERENCES users (business_id, id)
);

UPDATE sales
SET paid_minor = COALESCE((
  SELECT sum(allocation_minor)
  FROM sale_payments
  WHERE sale_payments.business_id = sales.business_id
    AND sale_payments.branch_id = sales.branch_id
    AND sale_payments.sale_id = sales.id
    AND sale_payments.status = 'confirmed'
    AND sale_payments.tender IN ('cash', 'mpesa', 'card', 'bank')
), 0),
    outstanding_minor = GREATEST(total_minor - COALESCE((
      SELECT sum(allocation_minor)
      FROM sale_payments
      WHERE sale_payments.business_id = sales.business_id
        AND sale_payments.branch_id = sales.branch_id
        AND sale_payments.sale_id = sales.id
        AND sale_payments.status = 'confirmed'
        AND sale_payments.tender IN ('cash', 'mpesa', 'card', 'bank')
    ), 0), 0),
    payment_status = CASE
      WHEN COALESCE((
        SELECT sum(allocation_minor)
        FROM sale_payments
        WHERE sale_payments.business_id = sales.business_id
          AND sale_payments.branch_id = sales.branch_id
          AND sale_payments.sale_id = sales.id
          AND sale_payments.status = 'confirmed'
          AND sale_payments.tender IN ('cash', 'mpesa', 'card', 'bank')
      ), 0) >= total_minor THEN 'completed'
      ELSE 'partial'
    END,
    discount_snapshot = '{}'::jsonb,
    tax_snapshot = COALESCE(tax_policy_snapshot, '{}'::jsonb);

ALTER TABLE sales
  DROP CONSTRAINT sales_paid_outstanding_total_check,
  DROP CONSTRAINT IF EXISTS sales_credit_matches_credit_status,
  ADD CONSTRAINT sales_paid_credit_outstanding_total_check
    CHECK (paid_minor + credit_minor + outstanding_minor = total_minor - refunded_minor);

ALTER TABLE sale_lines
  ADD CONSTRAINT sale_lines_tax_class_fk
    FOREIGN KEY (business_id, tax_class_id) REFERENCES tax_classes (business_id, id);

CREATE FUNCTION prevent_pos_financial_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF ROW(
    NEW.line_discount_minor, NEW.discount_snapshot,
    NEW.tax_class_id, NEW.tax_class_snapshot
  ) IS DISTINCT FROM ROW(
    OLD.line_discount_minor, OLD.discount_snapshot,
    OLD.tax_class_id, OLD.tax_class_snapshot
  ) THEN
    RAISE EXCEPTION 'Completed POS line financial snapshots are immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER sale_lines_preserve_financial_snapshot
BEFORE UPDATE ON sale_lines
FOR EACH ROW EXECUTE FUNCTION prevent_pos_financial_snapshot_mutation();

CREATE FUNCTION prevent_sale_financial_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF ROW(
    NEW.line_discount_minor, NEW.sale_discount_minor, NEW.discount_minor,
    NEW.discount_snapshot, NEW.tax_snapshot
  ) IS DISTINCT FROM ROW(
    OLD.line_discount_minor, OLD.sale_discount_minor, OLD.discount_minor,
    OLD.discount_snapshot, OLD.tax_snapshot
  ) THEN
    RAISE EXCEPTION 'Completed sale financial snapshots are immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER sales_preserve_financial_snapshot
BEFORE UPDATE ON sales
FOR EACH ROW EXECUTE FUNCTION prevent_sale_financial_snapshot_mutation();

CREATE FUNCTION prevent_sale_payment_financial_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF ROW(
    NEW.id, NEW.business_id, NEW.branch_id, NEW.sale_id,
    NEW.tender, NEW.amount_minor, NEW.allocation_minor,
    NEW.cash_tendered_minor, NEW.change_minor
  ) IS DISTINCT FROM ROW(
    OLD.id, OLD.business_id, OLD.branch_id, OLD.sale_id,
    OLD.tender, OLD.amount_minor, OLD.allocation_minor,
    OLD.cash_tendered_minor, OLD.change_minor
  ) THEN
    RAISE EXCEPTION 'Completed sale payment allocation fields are immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER sale_payments_preserve_allocations
BEFORE UPDATE ON sale_payments
FOR EACH ROW EXECUTE FUNCTION prevent_sale_payment_financial_mutation();

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'tax_classes',
    'payment_events',
    'payment_reversals',
    'customer_account_balances',
    'cash_variance_records'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END
$$;

CREATE POLICY tax_classes_branch_scope ON tax_classes
  USING (has_biasharaone_business_access(business_id, current_setting('app.user_id', true)))
  WITH CHECK (has_biasharaone_business_access(business_id, current_setting('app.user_id', true)));

CREATE POLICY payment_events_branch_scope ON payment_events
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  );

CREATE POLICY payment_reversals_branch_scope ON payment_reversals
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  );

CREATE POLICY customer_account_balances_branch_scope ON customer_account_balances
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  );

CREATE POLICY cash_variance_records_branch_scope ON cash_variance_records
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND has_biasharaone_branch_access(business_id, branch_id, current_setting('app.user_id', true))
  );
