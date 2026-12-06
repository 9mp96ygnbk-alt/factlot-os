import { readdir, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createPool } from "./pool.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(__dirname, "..", "migrations");

export async function runMigrations(adminDatabaseUrl: string): Promise<string[]> {
  const pool = createPool(adminDatabaseUrl, 2);
  const applied: string[] = [];
  try {
    await pool.query("CREATE SCHEMA IF NOT EXISTS app");
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app.schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const existing = await pool.query<{ version: string }>(
      "SELECT version FROM app.schema_migrations ORDER BY version",
    );
    const done = new Set(existing.rows.map((r) => r.version));
    const files = (await readdir(MIGRATIONS_DIR))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (done.has(file)) continue;
      const sqlText = await readFile(join(MIGRATIONS_DIR, file), "utf8");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sqlText);
        await client.query("INSERT INTO app.schema_migrations (version) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        client.release();
      }
    }
    return applied;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error("Set ADMIN_DATABASE_URL or DATABASE_URL");
    process.exit(1);
  }
  const applied = await runMigrations(url);
  console.log(JSON.stringify({ ok: true, applied }));
}
