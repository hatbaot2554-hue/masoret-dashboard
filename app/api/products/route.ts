import { NextResponse } from "next/server";
import { createDbPool } from "../../lib/db";

export const dynamic = "force-dynamic";

// מקור הגיבוי: קובץ הקטלוג ב-GitHub. משמש רק כאשר מסד הנתונים אינו זמין.
const CATALOG_URL =
  process.env.PRODUCTS_CATALOG_URL ||
  "https://raw.githubusercontent.com/hatbaot2554-hue/masoret-automation/refs/heads/main/products.json";

const pool = createDbPool();

// שדות כבדים שאינם נדרשים לרשימות. הם נשלחים רק לבקשת מוצר בודד.
const SLIM_OMIT = new Set(["full_description", "images"]);

function slimProduct(product: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(product)) {
    if (!SLIM_OMIT.has(key)) copy[key] = value;
  }
  return copy;
}

let fallbackCache: { at: number; products: Record<string, unknown>[] } | null = null;

async function fallbackCatalog(): Promise<Record<string, unknown>[]> {
  if (fallbackCache && Date.now() - fallbackCache.at < 300000) return fallbackCache.products;
  const response = await fetch(CATALOG_URL, { cache: "no-store", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("הקטלוג אינו זמין.");
  const data = await response.json();
  const products = Array.isArray(data)
    ? data.map((product, index) => ({ ...product, index }))
    : [];
  fallbackCache = { at: Date.now(), products };
  return products;
}

function matchesCategory(product: Record<string, unknown>, category: string): boolean {
  if (product.parent_category === category || product.category === category || product.child_category === category) {
    return true;
  }
  const categories = product.categories;
  return Array.isArray(categories) && categories.includes(category);
}

function sortProducts(products: Record<string, unknown>[], sort: string): Record<string, unknown>[] {
  const sorted = [...products];
  if (sort === "price_asc") return sorted.sort((a, b) => Number(a.price || 0) - Number(b.price || 0));
  if (sort === "price_desc") return sorted.sort((a, b) => Number(b.price || 0) - Number(a.price || 0));
  if (sort === "newest") return sorted.sort((a, b) => Number(b.index || 0) - Number(a.index || 0));
  return sorted.sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
}

function filterFallback(
  products: Record<string, unknown>[],
  options: { q: string; category: string; tag: string; ids: string[] }
) {
  let list = products;
  if (options.ids.length) {
    const wanted = new Set(options.ids);
    list = list.filter((product) =>
      [product.product_id, product.source_product_id, product.url].filter(Boolean).some((id) => wanted.has(String(id)))
    );
  }
  if (options.category) list = list.filter((product) => matchesCategory(product, options.category));
  if (options.tag) list = list.filter((product) => Array.isArray(product.tags) && product.tags.includes(options.tag));
  if (options.q) {
    const needle = options.q.toLowerCase();
    list = list.filter((product) =>
      [product.name, product.sku, product.description]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle))
    );
  }
  return list;
}

function orderByClause(sort: string): string {
  if (sort === "price_asc") return "price ASC NULLS LAST, catalog_index ASC";
  if (sort === "price_desc") return "price DESC NULLS LAST, catalog_index ASC";
  if (sort === "newest") return "catalog_index DESC NULLS LAST";
  return "catalog_index ASC NULLS LAST";
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("mode") || "";
  const ids = (searchParams.get("ids") || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const q = (searchParams.get("q") || "").trim();
  const category = searchParams.get("category") || "";
  const tag = searchParams.get("tag") || "";
  const sort = searchParams.get("sort") || "popular";
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const perPage = Math.min(
    2000,
    Math.max(1, parseInt(searchParams.get("per_page") || searchParams.get("limit") || "50", 10) || 50)
  );
  const full = searchParams.get("full") === "1";

  try {
    if (mode === "catalog") {
      const result = await pool.query(
        "SELECT catalog_index, data FROM products ORDER BY catalog_index ASC NULLS LAST LIMIT 20000"
      );
      const products = result.rows.map((row) => {
        const product = { ...row.data, index: row.catalog_index ?? 0 };
        return full ? product : slimProduct(product);
      });
      if (products.length === 0) throw new Error("טבלת המוצרים ריקה.");
      return NextResponse.json(products);
    }

    const where: string[] = [];
    const params: unknown[] = [];

    if (ids.length) {
      params.push(ids);
      const slot = `$${params.length}`;
      where.push(`(product_id = ANY(${slot}) OR url = ANY(${slot}) OR data->>'source_product_id' = ANY(${slot}))`);
    }
    if (q) {
      params.push(`%${q}%`);
      const slot = `$${params.length}`;
      where.push(`(name ILIKE ${slot} OR sku ILIKE ${slot} OR (data->>'description') ILIKE ${slot})`);
    }
    if (category) {
      params.push(category);
      const slot = `$${params.length}`;
      where.push(
        `(parent_category = ${slot} OR category = ${slot} OR child_category = ${slot} OR (data->'categories') ? ${slot})`
      );
    }
    if (tag) {
      params.push(tag);
      where.push(`(data->'tags') ? $${params.length}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const totalResult = await pool.query(`SELECT count(*)::int AS total FROM products ${whereSql}`, params);
    const total = Number(totalResult.rows[0]?.total || 0);

    params.push(perPage, (page - 1) * perPage);
    const rowsResult = await pool.query(
      `SELECT data FROM products ${whereSql} ORDER BY ${orderByClause(sort)} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    const products = rowsResult.rows.map((row) => row.data);

    return NextResponse.json({ products, total, page, per_page: perPage, source: "db" });
  } catch {
    try {
      const catalog = await fallbackCatalog();
      const filtered = sortProducts(filterFallback(catalog, { q, category, tag, ids }), sort);
      if (mode === "catalog") {
        return NextResponse.json(full ? filtered : filtered.map(slimProduct));
      }
      const total = filtered.length;
      const start = (page - 1) * perPage;
      return NextResponse.json({
        products: filtered.slice(start, start + perPage),
        total,
        page,
        per_page: perPage,
        source: "catalog-file",
      });
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "שגיאה בשליפת מוצרים" },
        { status: 502 }
      );
    }
  }
}
