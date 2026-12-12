ALTER TABLE products
  ADD COLUMN unit_of_measure text NOT NULL DEFAULT 'each'
  CHECK (length(trim(unit_of_measure)) BETWEEN 1 AND 24);
