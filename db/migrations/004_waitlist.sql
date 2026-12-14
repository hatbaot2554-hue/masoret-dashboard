-- טבלת רשימת המתנה למוצרים (נוצרה מהנתיב waitlist; עברה למיגרציה).
CREATE TABLE IF NOT EXISTS waitlist (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  product_index INTEGER NOT NULL,
  product_name TEXT,
  notified BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
