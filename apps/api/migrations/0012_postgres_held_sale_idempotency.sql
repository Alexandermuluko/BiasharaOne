ALTER TABLE held_sales
  ADD COLUMN request_fingerprint char(64);

UPDATE held_sales
SET request_fingerprint = repeat('0', 64)
WHERE request_fingerprint IS NULL;

ALTER TABLE held_sales
  ALTER COLUMN request_fingerprint SET NOT NULL,
  ADD CONSTRAINT held_sales_fingerprint_format
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$');
