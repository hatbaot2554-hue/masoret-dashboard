// מריץ את קבצי המיגרציה לפי הסדר ושומר מה כבר רץ.
// שימוש: bun run migrate   (או: node db/migrate.mjs)
// צריך משתנה סביבה DATABASE_URL או POSTGRES_URL.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "migrations");

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING ||
  "";

if (!connectionString) {
  console.error("חסר DATABASE_URL. הגדר אותו לפני הרצת המיגרציות.");
  process.exit(1);
}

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
});

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
  const applied = new Set(
    (await pool.query("SELECT name FROM schema_migrations")).rows.map((row) => row.name)
  );

  let count = 0;
  for (const file of files) {
    if (applied.has(file)) {
      console.log(`דילוג: ${file} כבר רץ.`);
      continue;
    }
    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      console.log(`הושלם: ${file}`);
      count += 1;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      client.release();
    }
  }
  console.log(count ? `רצו ${count} מיגרציות.` : "אין מיגרציות חדשות.");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end().catch(() => {});
}
