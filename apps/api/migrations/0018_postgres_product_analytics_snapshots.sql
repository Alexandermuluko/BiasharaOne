ALTER TABLE products
  ADD COLUMN category_name text
    CHECK (category_name IS NULL OR length(trim(category_name)) BETWEEN 1 AND 100);

CREATE INDEX products_business_category
  ON products (business_id, category_name);

ALTER TABLE sale_lines
  ADD COLUMN category_name text
    CHECK (category_name IS NULL OR length(trim(category_name)) BETWEEN 1 AND 100),
  ADD COLUMN unit_cost_minor numeric(20, 6)
    CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0);
