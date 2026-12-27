import { readFile } from "node:fs/promises";
import pg from "pg";

// Internal database boundary, never take configuration from a request.
export function postgres(connectionString, { schema = "public", poolMax = 8 } = {}) {
  if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 32)
    throw new Error("Invalid poolMax");
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error("Invalid schema");
  // pg applies connection-string parameters after constructor options.
  // Own these two settings explicitly so a direct snapshot read never
  // loses its schema boundary or server-side statement timeout.
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      url.searchParams.has("options") || url.searchParams.has("statement_timeout"))
    throw new Error("Invalid PostgreSQL URL or application-owned database settings");
  const pool = new pg.Pool({
    connectionString: url.toString(),
    options: "-c search_path=" + schema,
    statement_timeout: 10000,
    max: poolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
  return {
    // Source-controlled, parameterized single-statement snapshot reads.
    // This is not an authorization or general-purpose remote SQL API.
    // Explicit transactions remain required for every mutation and
    // security-sensitive lock sequence.
    snapshot: (sql, params = []) => pool.query(sql, params),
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

const files = ["001-delivery.sql", "002-sessions.sql", "003-relationships.sql", "004-event-kinds.sql", "005-polls.sql", "006-poll-revision.sql", "007-device-label.sql", "008-device-keys.sql", "009-heart.sql", "010-scheduled.sql", "011-chat-controls.sql", "012-attachments.sql", "013-reminders.sql", "014-push-tokens.sql", "015-attachment-roster.sql", "016-multiroom-indexes.sql", "017-private-read-progress.sql", "018-mls-coordination.sql", "019-meetups.sql", "020-mls-welcomes.sql", "021-device-activity.sql", "022-mls-delivery.sql", "023-retention-indexes.sql", "024-attachment-grants.sql", "025-meetups.sql", "026-mls-claim-audit.sql", "027-mls-claim-audit.sql", "028-push-token-unique.sql", "029-rev04-hardening.sql"];
export const schemaVersion = files.length;

export async function migrate(database) {
  const migrations = await Promise.all(files.map(file =>
    readFile(new URL("./migrations/" + file, import.meta.url), "utf8")));
  await database.transaction(async (db) => {
    // Serialize migration invocations.
    await db.query("SELECT pg_advisory_xact_lock(246187101)");
    await db.query(`CREATE TABLE IF NOT EXISTS orbit_migrations (
      version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    for (const [i, sql] of migrations.entries()) {
      const version = i + 1;
      const prior = await db.query("SELECT version FROM orbit_migrations WHERE version=$1", [version]);
      if (prior.rows.length) continue;
      // Source-controlled SQL, no user interpolation. Apply migration atomically.
      for (const statement of sql.split(";").filter(v => v.trim()))
        await db.query(statement);
      await db.query("INSERT INTO orbit_migrations(version) VALUES ($1)", [version]);
    }
  });
}
