import { readFile } from "node:fs/promises";
import pg from "pg";

// Internal database boundary, never take configuration from a request.
export function postgres(connectionString, options = {}) {
  // B36-C BF6: shapeless options silently defaulted and a
  // non-string schema was coerced twice (regex test, then
  // search_path concatenation), so a flipping toString
  // injected extra pg options past the schema check.
  if (!options || typeof options !== "object" ||
      Array.isArray(options))
    throw new Error("Invalid options: expected an object");
  // B55-C: destructuring after the shape check still let a
  // throwing schema/poolMax getter crash construction raw
  // (verified) instead of the pinned options refusal.
  // Snapshot each field exactly once.
  let schema, poolMax;
  try {
    const schemaOpt = options.schema, poolOpt = options.poolMax;
    schema = schemaOpt === undefined ? "public" : schemaOpt;
    poolMax = poolOpt === undefined ? 8 : poolOpt;
  } catch {
    throw new Error("Invalid options: expected an object");
  }
  // B18-B AN4: an empty/undefined/non-string connectionString
  // made pg fall back to ambient PG* env / OS defaults, so a
  // lab server with no DATABASE_URL (config allows empty in
  // lab) silently connected to whatever database the ambient
  // environment named -- bypassing every reviewed-config
  // local/remote/TLS check, which only run when a URL is set.
  // The reviewed URL is the only connection source.
  if (typeof connectionString !== "string" ||
      !/^postgres(ql)?:\/\//.test(connectionString))
    throw new Error("Invalid connection string: expected a postgres:// URL");
  // B24-B AT6: config.mjs allowlists DATABASE_URL params, but
  // postgres() itself accepted "?host=evil", "?options=-c
  // search_path=evil", duplicate sslmode (parser differential)
  // and fragments, so a direct caller connected to/as something
  // unreviewed. Mirror the config allowlist at this boundary:
  // reviewed host/database/port, no fragment, no duplicates,
  // only sslmode/sslnegotiation/application_name params with
  // allowlisted values.
  const url = URL.parse(connectionString);
  const paramKeys = url ? [...url.searchParams.keys()] : [];
  const paramValueBad = url && (
    (url.searchParams.has("sslmode") &&
      !["", "disable", "allow", "prefer", "require",
        "verify-ca", "verify-full"]
        .includes(url.searchParams.get("sslmode"))) ||
    (url.searchParams.has("sslnegotiation") &&
      !["postgres", "direct"]
        .includes(url.searchParams.get("sslnegotiation"))) ||
    ["application_name", "fallback_application_name"].some(
      (k) => url.searchParams.has(k) &&
        (/[\u0000-\u001f\u007f]/.test(url.searchParams.get(k)) ||
          url.searchParams.get(k).length > 64)));
  // B26-B AV2: AT6 mirrored the param allowlist but not
  // config.mjs's bad-host refusal (REV-18/19/20), so a direct
  // caller could still connect via a comma multi-host or an
  // encoded-NUL/slash host/user/database that pg/libpq read
  // differently from the reviewed URL. Mirror it exactly,
  // including the leading-slash socket host config allows for
  // reviewed staging-local URLs (server.mjs passes those here).
  let badHost = false;
  try {
    const decoded = decodeURIComponent(url?.hostname ?? "");
    badHost = decoded.includes(",") ||
      /[\u0000-\u0020\u007f\\]/.test(decoded) ||
      (decoded.includes(":") && !decoded.startsWith("[")) ||
      /[;@#?=&+'"<>\^`{|}~$%()*!]/.test(decoded) ||
      (decoded.includes("/") && !decoded.startsWith("/")) ||
      ((decoded.includes("[") || decoded.includes("]")) &&
        !/^\[[0-9a-fA-F:.]+\]$/.test(decoded));
    const decodedUser = decodeURIComponent(url?.username ?? "");
    const decodedDb =
      decodeURIComponent((url?.pathname ?? "").replace(/^\//, ""));
    if (/[\u0000-\u0020\u007f\\/]/.test(decodedUser) ||
        /[\u0000-\u0020\u007f\\/]/.test(decodedDb))
      badHost = true;
  } catch { badHost = true; }
  if (!url?.hostname || badHost || url.pathname.length < 2 || url.hash ||
      (url.port && Number(url.port) === 0) || paramValueBad ||
      new Set(paramKeys).size !== paramKeys.length ||
      paramKeys.some((k) => !["sslmode", "application_name",
        "fallback_application_name", "sslnegotiation"].includes(k)))
    throw new Error("Invalid connection string: expected a postgres:// URL");
  if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 32)
    throw new Error("Invalid poolMax");
  if (typeof schema !== "string" ||
      !/^[a-z][a-z0-9_]{0,62}$/.test(schema))
    throw new Error("Invalid schema");
  const pool = new pg.Pool({
    connectionString,
    options: "-c search_path=" + schema,
    // REV13: snapshot reads run outside transaction()'s SET LOCAL,
    // so the 10 s statement timeout must also be a pool default.
    // Union URL allowlist above already refuses caller-supplied
    // options/statement_timeout params (REV13 guard, subsumed).
    statement_timeout: 10000,
    max: poolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
  return {
    // REV13: source-controlled, parameterized single-statement
    // snapshot reads only. Not an authorization or general-purpose
    // SQL API; mutations/lock sequences still require transaction().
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

const files = ["001-delivery.sql", "002-sessions.sql", "003-relationships.sql", "004-event-kinds.sql", "005-polls.sql", "006-poll-revision.sql", "007-device-label.sql", "008-device-keys.sql", "009-heart.sql", "010-scheduled.sql", "011-chat-controls.sql", "012-attachments.sql", "013-reminders.sql", "014-push-tokens.sql", "015-attachment-roster.sql", "016-multiroom-indexes.sql", "017-private-read-progress.sql", "018-mls-coordination.sql", "019-meetups.sql", "020-mls-welcomes.sql", "021-device-activity.sql", "022-mls-delivery.sql", "023-retention-indexes.sql", "024-attachment-grants.sql", "025-meetups.sql", "026-mls-claim-audit.sql", "027-mls-claim-audit.sql", "028-push-token-unique.sql", "029-rev04-hardening.sql", "030-rev07.sql", "031-reminder-retry.sql", "032-scheduled-next-attempt.sql", "033-availability.sql", "034-mood.sql", "035-reactions.sql", "036-parallel-chat.sql", "037-push-vault.sql", "038-fair-meet.sql", "039-date-keeper.sql", "040-since-left.sql", "041-claim-cover.sql", "042-universe.sql", "043-home-circle.sql", "044-sky-clock.sql", "045-focus-orbit.sql", "046-pulse.sql", "047-history-jump-index.sql", "048-daily-echo.sql", "049-wrapped-consent.sql", "050-live-thoughts.sql", "051-blind-typing.sql", "052-interactive.sql", "053-invisible-call.sql", "054-teleport.sql", "055-digital-touch.sql", "056-parallel-watch.sql", "057-ghost.sql", "058-mutual-wishes.sql", "059-memory-engine.sql", "060-memory-search.sql", "061-live-translation.sql", "062-message-teleport.sql", "063-adda-switch.sql", "064-who-said-it.sql", "065-inside-joke.sql", "066-pass-the-mic.sql", "067-same-minute.sql", "068-sound-tables.sql", "069-bluff-meter.sql", "070-time-shield.sql", "071-multiverse.sql", "072-fusion.sql", "073-group-shot.sql", "074-nearby-mesh.sql", "075-mystery.sql", "076-surprise-room.sql", "077-favour-loop.sql", "078-split-settle.sql", "079-promise-pact.sql", "080-fair-draw.sql", "081-borrow-board.sql", "082-moment-pool.sql", "083-x-gates.sql", "084-xg-gates.sql", "085-double-lock.sql", "086-message-layers-vault.sql"];
export const schemaVersion = files.length;

export async function migrate(database) {
  // B55-C: database.transaction was read only after the
  // migration files loaded, so swapping it while migrate()
  // was in flight retargeted the whole migration to another
  // database (verified EVIL), and shapeless/unreadable wiring
  // crashed raw. Pin it (intrinsic bind) before any await;
  // shapeless wiring is the pinned refusal.
  let pinnedTx = null;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  if (pinnedTx === null)
    throw new Error("migration database unavailable");
  const migrations = await Promise.all(files.map(file =>
    readFile(new URL("./migrations/" + file, import.meta.url), "utf8")));
  await pinnedTx(async (db) => {
    // Serialize migration invocations.
    await db.query("SELECT pg_advisory_xact_lock(246187101)");
    await db.query(`CREATE TABLE IF NOT EXISTS orbit_migrations (
      version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    for (const [i, sql] of migrations.entries()) {
      const version = i + 1;
      const prior = await db.query("SELECT version FROM orbit_migrations WHERE version=$1", [version]);
      // B33-B BC6: prior.rows was trusted by length, so a
      // malformed adapter result (rows:"x", a row for another
      // version, duplicates) skipped every migration and
      // migrate() resolved as if the schema were applied.
      // Exactly zero rows, or one row for this version.
      const rows = prior?.rows;
      if (!Array.isArray(rows) || rows.length > 1 ||
          (rows.length === 1 &&
            (!rows[0] || typeof rows[0] !== "object" ||
             rows[0].version !== version)))
        throw new Error("migration_state_invalid");
      if (rows.length) continue;
      // Source-controlled SQL, no user interpolation. Apply migration atomically.
      for (const statement of sql.split(";").filter(v => v.trim()))
        await db.query(statement);
      await db.query("INSERT INTO orbit_migrations(version) VALUES ($1)", [version]);
    }
  });
}
