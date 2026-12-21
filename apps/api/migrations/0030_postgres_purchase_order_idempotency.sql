ALTER TABLE purchase_orders
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS idempotency_fingerprint text;

ALTER TABLE purchase_orders DISABLE ROW LEVEL SECURITY;

UPDATE purchase_orders
SET idempotency_key = COALESCE(idempotency_key, 'legacy:' || id),
    idempotency_fingerprint = COALESCE(idempotency_fingerprint, 'legacy:' || id);

ALTER TABLE purchase_orders
  ALTER COLUMN idempotency_key SET NOT NULL,
  ALTER COLUMN idempotency_fingerprint SET NOT NULL;

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX IF NOT EXISTS purchase_orders_business_branch_idempotency_key
  ON purchase_orders (business_id, branch_id, idempotency_key);
