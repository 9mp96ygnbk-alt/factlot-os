import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "..", "migrations");

describe("Multi-Tenant PostgreSQL 17 RLS & Hygiene Gates", () => {
  it("enforces ENABLE + FORCE ROW LEVEL SECURITY and InitPlan policy on every tenant table", async () => {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    const sql = (await Promise.all(files.map((f) => readFile(join(migrationsDir, f), "utf8")))).join("\n");

    const tables = [...sql.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(app\.[a-z0-9_]+)\s*\(/gi)].map(
      (m) => m[1]!.toLowerCase(),
    );
    const nonTenantTables = new Set(["app.schema_migrations", "app.users"]);
    const tenantTables = tables.filter((t) => !nonTenantTables.has(t));
    assert.ok(tenantTables.length >= 20, `expected >=20 tenant tables, got ${tenantTables.length}`);

    for (const tbl of tenantTables) {
      assert.ok(
        sql.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`),
        `Missing ENABLE ROW LEVEL SECURITY on ${tbl}`,
      );
      assert.ok(
        sql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`),
        `Missing FORCE ROW LEVEL SECURITY on ${tbl}`,
      );
      assert.ok(
        new RegExp(`CREATE POLICY\\s+[a-z0-9_]+\\s+ON\\s+${tbl.replace(".", "\\.")}[\\s\\S]*?\\(SELECT app\\.current_org_id\\(\\)\\)`, "i").test(sql),
        `Missing InitPlan-cached RLS policy on ${tbl}`,
      );
    }
  });

  it("never uses floating-point types for monetary cents columns", async () => {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files) {
      const sql = await readFile(join(migrationsDir, f), "utf8");
      const badMoney = sql.match(/_cents\s+(?:REAL|FLOAT|DOUBLE)/gi);
      assert.equal(badMoney, null, `Floating point money column in ${f}: ${badMoney}`);
    }
  });

  it("grants platform_site_ro strictly public_site views and submit_lead only", async () => {
    const sql = await readFile(join(migrationsDir, "0004_ai_agent_audit_public_site.sql"), "utf8");
    assert.ok(sql.includes("GRANT USAGE ON SCHEMA public_site TO platform_site_ro"));
    assert.equal(/GRANT .* ON .* app\..* TO platform_site_ro/i.test(sql), false);
  });
});
