// מסנכרן את products.json אל טבלת products במסד הנתונים.
// שימוש: bun run sync-products   (או: node db/sync-products.mjs)
// מקור: PRODUCTS_CATALOG_URL או קובץ מקומי PRODUCTS_CATALOG_FILE.
import { readFile } from "node:fs/promises";
import pg from "pg";

const CATALOG_URL =
  process.env.PRODUCTS_CATALOG_URL ||
  "https://raw.githubusercontent.com/hatbaot2554-hue/masoret-automation/refs/heads/main/products.json";
const CATALOG_FILE = process.env.PRODUCTS_CATALOG_FILE || "";
const BATCH_SIZE = 400;

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING ||
  "";

if (!connectionString) {
  console.error("חסר DATABASE_URL. הגדר אותו לפני הסנכרון.");
  process.exit(1);
}

async function loadCatalog() {
  if (CATALOG_FILE) {
    const raw = await readFile(CATALOG_FILE, "utf8");
    return JSON.parse(raw);
  }
  const response = await fetch(CATALOG_URL, { cache: "no-store", signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`שליפת הקטלוג נכשלה: ${response.status}`);
  return response.json();
}

function catalogKey(product, seen) {
  const base = product.url || (product.product_id ? `pid:${product.product_id}` : "");
  if (!base) return null;
  const count = (seen.get(base) || 0) + 1;
  seen.set(base, count);
  return count === 1 ? base : `${base}#${count}`;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function rowValues(product, key, index) {
  return [
    key,
    product.product_id != null ? String(product.product_id) : null,
    product.url || null,
    product.sku || null,
    product.name || null,
    product.parent_category || null,
    product.category || null,
    product.child_category || null,
    numberOrNull(product.price),
    typeof product.in_stock === "boolean" ? product.in_stock : null,
    Boolean(product.source_catalog_missing),
    index,
    JSON.stringify(product),
  ];
}

const COLUMNS = [
  "catalog_key", "product_id", "url", "sku", "name", "parent_category", "category",
  "child_category", "price", "in_stock", "source_catalog_missing", "catalog_index", "data",
];

function buildUpsert(batch) {
  const placeholders = [];
  const params = [];
  batch.forEach((values, rowIndex) => {
    const slots = values.map((_, columnIndex) => `$${rowIndex * values.length + columnIndex + 1}`);
    placeholders.push(`(${slots.join(", ")}, now())`);
    params.push(...values);
  });
  const sql = `
    INSERT INTO products (${COLUMNS.join(", ")}, synced_at)
    VALUES ${placeholders.join(", ")}
    ON CONFLICT (catalog_key) DO UPDATE SET
      product_id = EXCLUDED.product_id,
      url = EXCLUDED.url,
      sku = EXCLUDED.sku,
      name = EXCLUDED.name,
      parent_category = EXCLUDED.parent_category,
      category = EXCLUDED.category,
      child_category = EXCLUDED.child_category,
      price = EXCLUDED.price,
      in_stock = EXCLUDED.in_stock,
      source_catalog_missing = EXCLUDED.source_catalog_missing,
      catalog_index = EXCLUDED.catalog_index,
      data = EXCLUDED.data,
      synced_at = now()
  `;
  return { sql, params };
}

const runStarted = new Date();
function normalizedDatabaseUrl(raw) {
  if (!raw) return raw;
  try {
    const url = new URL(raw);
    url.searchParams.delete('sslmode');
    return url.toString();
  } catch {
    return raw;
  }
}

const pool = new pg.Pool({
  connectionString: normalizedDatabaseUrl(connectionString),
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  max: 2,
});

try {
  const catalog = await loadCatalog();
  if (!Array.isArray(catalog)) throw new Error("הקטלוג אינו מערך מוצרים.");
  console.log(`נטענו ${catalog.length} מוצרים מהמקור.`);

  const seen = new Map();
  const rows = [];
  catalog.forEach((product, index) => {
    if (!product || typeof product !== "object") return;
    const key = catalogKey(product, seen);
    if (!key) return;
    rows.push(rowValues(product, key, index));
  });

  const client = await pool.connect();
  try {
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      const batch = rows.slice(start, start + BATCH_SIZE);
      const { sql, params } = buildUpsert(batch);
      await client.query(sql, params);
      console.log(`נכתבו ${Math.min(start + BATCH_SIZE, rows.length)} מתוך ${rows.length}.`);
    }
    const removed = await client.query("DELETE FROM products WHERE synced_at < $1", [runStarted]);
    console.log(`נמחקו ${removed.rowCount} מוצרים שאינם במקור.`);
  } finally {
    client.release();
  }
  console.log("הסנכרון הושלם.");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end().catch(() => {});
}
