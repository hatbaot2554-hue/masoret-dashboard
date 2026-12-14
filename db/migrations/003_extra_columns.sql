-- עמודות נוספות להזמנות (סטטוס סנכרון, סימולציה) + טבלת קודי כניסה ללקוחות.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source_status TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS last_status_sync_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source_submit_payload JSONB;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS last_source_simulation_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS customer_login_codes (
  email TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  expires TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);