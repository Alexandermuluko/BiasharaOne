DROP POLICY branch_scope ON stock_transfer_lines;

CREATE POLICY transfer_branch_scope ON stock_transfer_lines
  USING (
    business_id = current_setting('app.business_id', true)
    AND EXISTS (
      SELECT 1
      FROM stock_transfers transfer
      WHERE transfer.business_id = stock_transfer_lines.business_id
        AND transfer.id = stock_transfer_lines.transfer_id
        AND (
          transfer.source_branch_id = current_setting('app.branch_id', true)
          OR transfer.destination_branch_id = current_setting('app.branch_id', true)
        )
    )
    AND has_biasharaone_branch_access(
      business_id,
      current_setting('app.branch_id', true),
      current_setting('app.user_id', true)
    )
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND EXISTS (
      SELECT 1
      FROM stock_transfers transfer
      WHERE transfer.business_id = stock_transfer_lines.business_id
        AND transfer.id = stock_transfer_lines.transfer_id
        AND (
          transfer.source_branch_id = current_setting('app.branch_id', true)
          OR transfer.destination_branch_id = current_setting('app.branch_id', true)
        )
    )
    AND has_biasharaone_branch_access(
      business_id,
      current_setting('app.branch_id', true),
      current_setting('app.user_id', true)
    )
  );

DROP POLICY branch_scope ON stock_transfer_receipt_lines;

CREATE POLICY transfer_receipt_branch_scope ON stock_transfer_receipt_lines
  USING (
    business_id = current_setting('app.business_id', true)
    AND EXISTS (
      SELECT 1
      FROM stock_transfer_receipts receipt
      WHERE receipt.business_id = stock_transfer_receipt_lines.business_id
        AND receipt.id = stock_transfer_receipt_lines.receipt_id
        AND (
          receipt.source_branch_id = current_setting('app.branch_id', true)
          OR receipt.destination_branch_id = current_setting('app.branch_id', true)
        )
    )
    AND has_biasharaone_branch_access(
      business_id,
      current_setting('app.branch_id', true),
      current_setting('app.user_id', true)
    )
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND EXISTS (
      SELECT 1
      FROM stock_transfer_receipts receipt
      WHERE receipt.business_id = stock_transfer_receipt_lines.business_id
        AND receipt.id = stock_transfer_receipt_lines.receipt_id
        AND (
          receipt.source_branch_id = current_setting('app.branch_id', true)
          OR receipt.destination_branch_id = current_setting('app.branch_id', true)
        )
    )
    AND has_biasharaone_branch_access(
      business_id,
      current_setting('app.branch_id', true),
      current_setting('app.user_id', true)
    )
  );

CREATE FUNCTION prevent_completed_stock_transfer_rewrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  is_completed boolean;
BEGIN
  IF TG_TABLE_NAME = 'stock_transfers' THEN
    IF OLD.status = 'completed' THEN
      RAISE EXCEPTION 'Completed stock transfers are immutable';
    END IF;
    RETURN NEW;
  END IF;

  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM %I.stock_transfers transfer
       WHERE transfer.business_id = $1 AND transfer.id = $2
         AND transfer.status = ''completed''
     )',
    TG_TABLE_SCHEMA
  ) INTO is_completed USING OLD.business_id, OLD.transfer_id;
  IF is_completed THEN
    RAISE EXCEPTION 'Completed stock transfer lines are immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER stock_transfers_completed_immutable
BEFORE UPDATE OR DELETE ON stock_transfers
FOR EACH ROW EXECUTE FUNCTION prevent_completed_stock_transfer_rewrite();

CREATE TRIGGER stock_transfer_lines_completed_immutable
BEFORE UPDATE OR DELETE ON stock_transfer_lines
FOR EACH ROW EXECUTE FUNCTION prevent_completed_stock_transfer_rewrite();

CREATE FUNCTION prevent_stock_transfer_receipt_rewrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Stock transfer receipts are immutable';
END
$$;

CREATE TRIGGER stock_transfer_receipts_immutable
BEFORE UPDATE OR DELETE ON stock_transfer_receipts
FOR EACH ROW EXECUTE FUNCTION prevent_stock_transfer_receipt_rewrite();

CREATE TRIGGER stock_transfer_receipt_lines_immutable
BEFORE UPDATE OR DELETE ON stock_transfer_receipt_lines
FOR EACH ROW EXECUTE FUNCTION prevent_stock_transfer_receipt_rewrite();
