ALTER TABLE sales
  ADD COLUMN sale_number text,
  ADD COLUMN receipt_snapshot jsonb;

UPDATE sales sale
SET sale_number = 'S-' || upper(substr(replace(sale.id, '-', ''), 1, 12)),
    receipt_snapshot = jsonb_build_object(
      'saleNumber', 'S-' || upper(substr(replace(sale.id, '-', ''), 1, 12)),
      'currency', sale.currency,
      'createdAt', sale.created_at,
      'business', jsonb_build_object(
        'id', sale.business_id,
        'name', (SELECT business.name FROM businesses business WHERE business.id = sale.business_id)
      ),
      'branch', jsonb_build_object(
        'id', sale.branch_id,
        'name', (SELECT branch.name FROM branches branch
                 WHERE branch.business_id = sale.business_id AND branch.id = sale.branch_id),
        'code', (SELECT branch.code FROM branches branch
                 WHERE branch.business_id = sale.business_id AND branch.id = sale.branch_id)
      ),
      'cashier', jsonb_build_object(
        'id', sale.cashier_id,
        'name', (SELECT cashier.full_name FROM users cashier
                 WHERE cashier.business_id = sale.business_id AND cashier.id = sale.cashier_id)
      ),
      'customer', CASE
        WHEN sale.customer_id IS NULL THEN NULL
        ELSE jsonb_build_object('id', sale.customer_id, 'name', sale.customer_name)
      END,
      'taxPolicy', sale.tax_policy_snapshot,
      'lines', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'productId', line.product_id,
          'description', line.product_name,
          'sku', line.sku,
          'quantity', line.quantity,
          'unitPriceMinor', line.unit_price_minor,
          'subtotalMinor', line.subtotal_minor,
          'taxMinor', line.tax_minor,
          'totalMinor', line.total_minor
        ) ORDER BY line.product_id)
        FROM sale_lines line
        WHERE line.business_id = sale.business_id AND line.sale_id = sale.id
      ), '[]'::jsonb),
      'payments', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'tender', payment.tender,
          'amountMinor', payment.amount_minor,
          'cashTenderedMinor', payment.cash_tendered_minor,
          'changeMinor', payment.change_minor,
          'status', payment.status,
          'createdAt', payment.created_at
        ) ORDER BY payment.created_at, payment.id)
        FROM sale_payments payment
        WHERE payment.business_id = sale.business_id
          AND payment.branch_id = sale.branch_id
          AND payment.sale_id = sale.id
      ), '[]'::jsonb)
    );

ALTER TABLE sales
  ALTER COLUMN sale_number SET NOT NULL,
  ALTER COLUMN receipt_snapshot SET NOT NULL,
  ADD CONSTRAINT sales_number_length CHECK (length(trim(sale_number)) BETWEEN 1 AND 48),
  ADD CONSTRAINT sales_receipt_snapshot_object CHECK (jsonb_typeof(receipt_snapshot) = 'object');

CREATE UNIQUE INDEX sales_branch_sale_number
  ON sales (business_id, branch_id, sale_number);

CREATE FUNCTION prevent_sale_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF ROW(
    NEW.id, NEW.business_id, NEW.branch_id, NEW.register_shift_id, NEW.cashier_id,
    NEW.customer_id, NEW.customer_name, NEW.submission_key, NEW.held_sale_id,
    NEW.request_fingerprint, NEW.currency, NEW.tax_policy_snapshot,
    NEW.subtotal_minor, NEW.tax_minor, NEW.total_minor, NEW.created_at,
    NEW.sale_number, NEW.receipt_snapshot
  ) IS DISTINCT FROM ROW(
    OLD.id, OLD.business_id, OLD.branch_id, OLD.register_shift_id, OLD.cashier_id,
    OLD.customer_id, OLD.customer_name, OLD.submission_key, OLD.held_sale_id,
    OLD.request_fingerprint, OLD.currency, OLD.tax_policy_snapshot,
    OLD.subtotal_minor, OLD.tax_minor, OLD.total_minor, OLD.created_at,
    OLD.sale_number, OLD.receipt_snapshot
  ) THEN
    RAISE EXCEPTION 'Completed sale snapshots are immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER sales_preserve_snapshot
BEFORE UPDATE ON sales
FOR EACH ROW EXECUTE FUNCTION prevent_sale_snapshot_mutation();

CREATE FUNCTION prevent_sale_line_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF ROW(
    NEW.business_id, NEW.branch_id, NEW.sale_id, NEW.product_id,
    NEW.product_name, NEW.sku, NEW.quantity, NEW.unit_price_minor,
    NEW.subtotal_minor, NEW.tax_minor, NEW.total_minor
  ) IS DISTINCT FROM ROW(
    OLD.business_id, OLD.branch_id, OLD.sale_id, OLD.product_id,
    OLD.product_name, OLD.sku, OLD.quantity, OLD.unit_price_minor,
    OLD.subtotal_minor, OLD.tax_minor, OLD.total_minor
  ) THEN
    RAISE EXCEPTION 'Sale line snapshots are immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER sale_lines_preserve_snapshot
BEFORE UPDATE ON sale_lines
FOR EACH ROW EXECUTE FUNCTION prevent_sale_line_snapshot_mutation();

