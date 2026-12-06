import pg from "pg";

const { Pool } = pg;

export type DbPool = pg.Pool;
export type DbClient = pg.PoolClient;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createPool(connectionString: string, max = 10): DbPool {
  const url = new URL(connectionString);
  const isPrivateVpc = url.hostname.startsWith("10.");
  if (isPrivateVpc) url.searchParams.delete("sslmode");
  return new Pool({
    connectionString: url.toString(),
    ssl: isPrivateVpc ? false : { rejectUnauthorized: false },
    max,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
  });
}

/**
 * Executes a callback inside a transaction scoped strictly to `orgId` via
 * `SET LOCAL app.org_id` so PostgreSQL FORCE ROW LEVEL SECURITY isolates every
 * query automatically and resets safely when the connection returns to the pool.
 */
export async function withOrg<T>(
  pool: DbPool,
  orgId: string,
  fn: (client: DbClient) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(orgId)) {
    throw new Error("Invalid orgId UUID");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes a read-only query against the `public_site` schema using `platform_site_ro`.
 */
export async function withPublicSite<T>(
  sitePool: DbPool,
  fn: (client: DbClient) => Promise<T>,
): Promise<T> {
  const client = await sitePool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}
