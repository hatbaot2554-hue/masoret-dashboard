-- orders: טבלת ההזמנות של האתר.
CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  customer_name TEXT,
  customer_phone TEXT,
  customer_email TEXT,
  customer_address TEXT,
  items JSONB DEFAULT '[]'::jsonb,
  total_price NUMERIC DEFAULT 0,
  cost_price NUMERIC DEFAULT 0,
  profit NUMERIC DEFAULT 0,
  payment_method TEXT DEFAULT 'pending',
  notes TEXT,
  source TEXT DEFAULT 'direct',
  utm_source TEXT,
  auto_submitted BOOLEAN DEFAULT FALSE,
  checkout_url TEXT,
  external_order_id TEXT,
  external_order_email_sent_at TIMESTAMPTZ,
  status TEXT DEFAULT 'pending',
  coupon_code TEXT,
  coupon_discount NUMERIC DEFAULT 0,
  admin_notes JSONB DEFAULT '[]'::jsonb,
  idempotency_key TEXT,
  request_hash TEXT,
  order_number INTEGER,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_name TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_phone TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_email TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_address TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS items JSONB DEFAULT '[]'::jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_price NUMERIC DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cost_price NUMERIC DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS profit NUMERIC DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT DEFAULT 'pending';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'direct';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_source TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS auto_submitted BOOLEAN DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_url TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS external_order_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS external_order_email_sent_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_discount NUMERIC DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS admin_notes JSONB DEFAULT '[]'::jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS request_hash TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_number INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();

CREATE TABLE IF NOT EXISTS order_number_counter (
  id INTEGER PRIMARY KEY,
  last_number INTEGER NOT NULL DEFAULT 9999
);

INSERT INTO order_number_counter (id, last_number) VALUES (1, 9999) ON CONFLICT (id) DO NOTHING;
UPDATE order_number_counter
SET last_number = GREATEST(last_number, COALESCE((SELECT MAX(order_number) FROM orders), 9999))
WHERE id = 1;

CREATE UNIQUE INDEX IF NOT EXISTS orders_order_number_unique ON orders(order_number);
CREATE UNIQUE INDEX IF NOT EXISTS orders_idempotency_key_unique ON orders(idempotency_key);
CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status);
CREATE INDEX IF NOT EXISTS orders_deleted_at_idx ON orders(deleted_at);

-- חיפוש חופשי בהזמנות. pg_trgm קיים בכל מסד Aiven סטנדרטי.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS orders_customer_email_trgm ON orders USING gin (customer_email gin_trgm_ops);
CREATE INDEX IF NOT EXISTS orders_customer_name_trgm ON orders USING gin (customer_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS orders_customer_phone_trgm ON orders USING gin (customer_phone gin_trgm_ops);
