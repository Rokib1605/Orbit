import { readFile } from "node:fs/promises";
import pg from "pg";

// Internal database boundary, never take configuration from a request.
export function postgres(connectionString, { schema = "public" } = {}) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error("Invalid schema");
  const pool = new pg.Pool({
    connectionString,
    options: "-c search_path=" + schema,
    max: 8,
    connectionTimeoutMillis: 5000,
  });
  return {
    async transaction(work) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '10s'");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { discard = true; }
        throw error;
      } finally {
        client.release(discard);
      }
    },
    close: () => pool.end(),
  };
}

export async function migrate(database) {
  const sql = await readFile(new URL("./migrations/001-delivery.sql", import.meta.url), "utf8");
  await database.transaction(async (db) => {
    // Two migration invocations serialize on this version-specific advisory lock.
    await db.query("SELECT pg_advisory_xact_lock(246187101)");
    await db.query(`CREATE TABLE IF NOT EXISTS orbit_migrations (
      version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const prior = await db.query("SELECT version FROM orbit_migrations WHERE version=1");
    if (prior.rows.length === 0) {
      // The migration is source-controlled, with no user interpolation.
      // Each statement executes in the same transaction.
      for (const statement of sql.split(";").filter(v => v.trim()))
        await db.query(statement);
      await db.query("INSERT INTO orbit_migrations(version) VALUES (1)");
    }
  });
}
