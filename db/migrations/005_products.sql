-- מוצרים נשמרים במסד נתונים במקום שליפה חוזרת של products.json.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS products (
  catalog_key TEXT PRIMARY KEY,
  product_id TEXT,
  url TEXT,
  sku TEXT,
  name TEXT,
  parent_category TEXT,
  category TEXT,
  child_category TEXT,
  price NUMERIC,
  in_stock BOOLEAN,
  source_catalog_missing BOOLEAN DEFAULT FALSE,
  catalog_index INTEGER,
  data JSONB NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS products_catalog_index_idx ON products (catalog_index);
CREATE INDEX IF NOT EXISTS products_product_id_idx ON products (product_id);
CREATE INDEX IF NOT EXISTS products_url_idx ON products (url);
CREATE INDEX IF NOT EXISTS products_sku_idx ON products (sku);
CREATE INDEX IF NOT EXISTS products_parent_category_idx ON products (parent_category);
CREATE INDEX IF NOT EXISTS products_category_idx ON products (category);
CREATE INDEX IF NOT EXISTS products_child_category_idx ON products (child_category);
CREATE INDEX IF NOT EXISTS products_name_trgm_idx ON products USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS products_data_tags_idx ON products USING gin ((data -> 'tags'));
CREATE INDEX IF NOT EXISTS products_data_categories_idx ON products USING gin ((data -> 'categories'));
