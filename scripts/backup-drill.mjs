#!/usr/bin/env node
// Adda backup/restore drill — DISPOSABLE LOOPBACK ONLY.
//
// Dumps one schema with pg_dump (custom format, in memory), restores
// it into a fresh randomly named database on the SAME loopback
// server, verifies migration-ledger + core table counts match the
// source, then drops the drill database. This proves the backup
// artifact restores; it is not a production backup system, takes no
// scheduled backups, and must never point at a real deployment.
//
// Required env:
//   DATABASE_URL                 loopback postgres URL (source)
//   ADDA_BACKUP_DRILL_ACK        must equal "disposable-loopback"
// Optional env:
//   ADDA_BACKUP_SCHEMA           schema to dump (default "public")
//   ADDA_PG_BIN_DIR              dir containing pg_dump/pg_restore
//   ADDA_BACKUP_DRILL_KEEP=1     keep drill DB for inspection
//
// Exit codes: 0 verified, 1 drill/verification failure,
// 2 refused (guard) or pg_dump/pg_restore unavailable.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DRILL_ACK = "disposable-loopback";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const CORE_TABLES = [
  "orbit_migrations",
  "orbit_accounts",
  "orbit_devices",
  "orbit_sessions",
  "orbit_events",
];

export function assertDrillAllowed(env) {
  // REV-18 adversarial: non-object env crashed with a TypeError
  // and non-string values coerced (DATABASE_URL as a one-element
  // array parsed; ADDA_BACKUP_SCHEMA null silently defaulted to
  // "public", an array/object coerced through the schema regex
  // and was interpolated into the counts SQL by a second
  // toString() that need not return the validated value).
  // Only undefined is unset; consulted values must be strings.
  if (!env || typeof env !== "object" || Array.isArray(env))
    throw new Error("refused: env must be an object");
  // REV-19 adversarial: env was re-read at every use, so a
  // getter could return a string for the type check below and
  // an object at the schema use (verified: schema object whose
  // second toString() interpolates arbitrary SQL into the
  // counts query), and ADDA_PG_BIN_DIR/ADDA_BACKUP_DRILL_KEEP
  // were re-read in runDrill after validation. Snapshot every
  // consulted key once, by name (config/enrollment pattern);
  // the snapshot is returned for runDrill to use.
  env = Object.fromEntries(
    ["ADDA_BACKUP_DRILL_ACK", "DATABASE_URL", "ADDA_BACKUP_SCHEMA",
      "ADDA_PG_BIN_DIR", "ADDA_BACKUP_DRILL_KEEP",
      "PGBINARY", "PGCLIENT_ENCODING", "PGREPLICATION",
      "PGOPTIONS", "PGPASSWORD", "PGPASSFILE",
      "PGSSLNEGOTIATION", "PGAPPNAME"]
      .map((k) => [k, env[k]]));
  for (const k of ["ADDA_BACKUP_DRILL_ACK", "DATABASE_URL",
      "ADDA_BACKUP_SCHEMA", "ADDA_PG_BIN_DIR",
      "ADDA_BACKUP_DRILL_KEEP"])
    if (env[k] !== undefined && typeof env[k] !== "string")
      throw new Error(`refused: ${k} must be a string when set`);
  if (env.ADDA_BACKUP_DRILL_ACK !== DRILL_ACK)
    throw new Error(
      `refused: set ADDA_BACKUP_DRILL_ACK=${DRILL_ACK} to confirm a disposable loopback database`,
    );
  if (!env.DATABASE_URL) throw new Error("refused: DATABASE_URL is required");
  let url;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw new Error("refused: DATABASE_URL is not a valid URL");
  }
  if (!/^postgres(ql)?:$/.test(url.protocol))
    throw new Error("refused: DATABASE_URL must be a postgres URL");
  if (!LOOPBACK.has(url.hostname))
    throw new Error(
      `refused: host ${url.hostname} is not loopback; drill never runs against a remote database`,
    );
  // REV-06: query params (host/hostaddr/service/options/...) can
  // redirect libpq/node-pg away from the checked loopback host.
  // A disposable loopback drill needs no query string at all.
  if (url.search || url.hash)
    throw new Error("refused: DATABASE_URL must not carry query parameters or a fragment");
  // REV-14 adversarial: the counts/admin pg clients below read
  // ambient PG* env for anything the URL omits (verified: no
  // URL port/user + PGPORT/PGUSER/PGSSLMODE connects to another
  // local server as another user with weakened TLS, and the
  // drill then creates/drops its database there). The URL must
  // name its user, and ambient session-semantics variables
  // pg cannot be pinned against (val() ignores falsy config)
  // must be unset. runDrill re-checks process.env itself,
  // which is what the in-process clients actually read.
  if (!url.username)
    throw new Error("refused: DATABASE_URL must name its user (ambient PGUSER/USER must not supply it)");
  // REV-15 adversarial: pgClientConfig's numeric port 0 is
  // falsy, so pg val() fell through to ambient PGPORT and the
  // counts/admin clients (which create/drop the drill DB)
  // connected to another local server while pg_dump got
  // PGPORT=0. Refuse port 0 like config.mjs.
  if (url.port && Number(url.port) === 0)
    throw new Error("refused: DATABASE_URL port 0 is not a drill server (ambient PGPORT must not supply it)");
  assertAmbientPg(env, url);
  // REV-20 adversarial: the optional env values were lenient
  // where the ACK is exact — ADDA_BACKUP_DRILL_KEEP=true/yes
  // silently meant "drop the drill DB" (verified keep=false),
  // the destructive opposite of what the operator asked, and
  // ADDA_PG_BIN_DIR="" silently fell back to PATH tools
  // instead of the pinned directory. Refuse anything but the
  // documented values, like the strict-args pattern.
  if (env.ADDA_BACKUP_DRILL_KEEP !== undefined &&
      !["0", "1"].includes(env.ADDA_BACKUP_DRILL_KEEP))
    throw new Error("refused: ADDA_BACKUP_DRILL_KEEP must be 0 or 1 when set");
  if (env.ADDA_PG_BIN_DIR !== undefined && env.ADDA_PG_BIN_DIR === "")
    throw new Error("refused: ADDA_PG_BIN_DIR must be non-empty when set (empty would fall back to PATH tools)");
  const schema = env.ADDA_BACKUP_SCHEMA ?? "public";
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
    throw new Error(`refused: invalid schema name ${JSON.stringify(schema)}`);
  return { url, schema, binDir: env.ADDA_PG_BIN_DIR,
    keep: env.ADDA_BACKUP_DRILL_KEEP === "1" };
}

// REV-14: ambient variables that change session semantics and
// cannot be pinned off through pg client config (Connection-
// Parameters val() falls through falsy config values to env).
export function assertAmbientPg(env, url) {
  // REV-15 adversarial: pgClientConfig pins no options, so
  // ambient PGOPTIONS reached the counts/admin clients
  // verbatim (verified "-c role=admin" in
  // ConnectionParameters) — session semantics exactly like
  // the variables below, and options:"" cannot pin it off
  // (val() falls through falsy config). database.mjs pins
  // options for the server path; the drill refuses instead.
  // REV-19 adversarial: PGSSLNEGOTIATION/PGAPPNAME were the
  // remaining pg val() fall-throughs (verified
  // PGSSLNEGOTIATION=direct reaches ConnectionParameters and
  // throws against ssl:false, while pgChildEnv strips it so
  // pg_dump would run — counts/admin and dump diverged).
  for (const k of ["PGBINARY", "PGCLIENT_ENCODING", "PGREPLICATION",
      "PGOPTIONS", "PGSSLNEGOTIATION", "PGAPPNAME"])
    if (env?.[k])
      throw new Error(`refused: ambient ${k} would change drill session semantics (unset it)`);
  if (!url.password && env?.PGPASSWORD)
    throw new Error("refused: ambient PGPASSWORD would supply the drill password (put it in DATABASE_URL or unset it)");
  // REV-15 adversarial: same for PGPASSFILE — the in-process
  // pg clients read it (pgpass, wildcards verified) while
  // pgChildEnv strips it from pg_dump/pg_restore, so counts/
  // admin and dump would authenticate from different sources.
  if (!url.password && env?.PGPASSFILE)
    throw new Error("refused: ambient PGPASSFILE would supply the drill password (put it in DATABASE_URL or unset it)");
}

// REV-16 adversarial: the exported helpers below assumed an
// assertDrillAllowed-checked URL, but a direct caller bypassed
// the gate and the falsy components fell through pg val() to
// ambient env exactly as in REV-15 (verified: port 0 ->
// PGPORT, empty user -> PGUSER, empty host -> PGHOST), while
// pgChildEnv omitted PGUSER/PGHOST="" for libpq to default.
// Refuse the falsy components in the helpers themselves; the
// loopback/ack/schema gate stays in assertDrillAllowed.
// REV-17 adversarial: same bypass for the password — a
// passwordless URL left pgClientConfig.password undefined, so
// pg val() supplied ambient PGPASSWORD/PGPASSFILE (verified in
// a pg Client), while pgChildEnv strips both, so counts/admin
// and pg_dump/pg_restore authenticated from different sources.
// assertAmbientPg already refused this on the runDrill path;
// the helpers now refuse it themselves, like REV-16's checks.
function assertPinnedUrl(url) {
  if (!url?.hostname)
    throw new Error("refused: DATABASE_URL must name its host (ambient PGHOST must not supply it)");
  if (!url.username)
    throw new Error("refused: DATABASE_URL must name its user (ambient PGUSER/USER must not supply it)");
  if (url.port && Number(url.port) === 0)
    throw new Error("refused: DATABASE_URL port 0 is not a drill server (ambient PGPORT must not supply it)");
  if (!url.password && process.env.PGPASSWORD)
    throw new Error("refused: ambient PGPASSWORD would supply the drill password (put it in DATABASE_URL or unset it)");
  if (!url.password && process.env.PGPASSFILE)
    throw new Error("refused: ambient PGPASSFILE would supply the drill password (put it in DATABASE_URL or unset it)");
  // REV-18 adversarial: REV-17 pinned the password in the
  // helpers but not the session-semantics variables
  // assertAmbientPg refuses on the runDrill path. A direct
  // helper caller with ambient PGOPTIONS/PGBINARY/
  // PGCLIENT_ENCODING/PGREPLICATION got them verbatim in the
  // counts/admin pg Client (verified "-c role=admin" in
  // ConnectionParameters.options) while pgChildEnv strips all
  // four, so counts/admin and pg_dump/pg_restore ran with
  // different session semantics. Refuse in the helpers too.
  for (const k of ["PGBINARY", "PGCLIENT_ENCODING",
      "PGREPLICATION", "PGOPTIONS", "PGSSLNEGOTIATION",
      "PGAPPNAME"])
    if (process.env[k])
      throw new Error(`refused: ambient ${k} would change drill session semantics (unset it)`);
}

// REV-14: explicit client config pinned to the checked URL, so
// ambient PGPORT/PGUSER/PGSSLMODE cannot redirect the counts/
// admin clients away from the loopback server pg_dump uses.
export function pgClientConfig(url, database) {
  assertPinnedUrl(url);
  // REV-17 adversarial: an empty/non-string database override
  // was passed through verbatim; ""/0/false are falsy, so pg
  // val() supplied ambient PGDATABASE (verified: "" resolved
  // to the ambient database in a pg Client) and null silently
  // fell back to the URL database. The drill database is the
  // one counts/admin create, restore into and drop, so the
  // override must name it explicitly or be omitted.
  if (database !== undefined &&
      (typeof database !== "string" || database === ""))
    throw new Error("refused: database override must be a non-empty string (ambient PGDATABASE must not supply it)");
  return {
    host: url.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: Number(url.port || "5432"),
    user: decodeURIComponent(url.username),
    password: url.password ? decodeURIComponent(url.password) : undefined,
    database: database ??
      (decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres"),
    ssl: false,
    connectionTimeoutMillis: 5000,
  };
}

export function pgChildEnv(url) {
  assertPinnedUrl(url);
  // Credentials travel via child env, never argv (visible in ps).
  // REV-06: do not spread process.env — inherited PGHOSTADDR /
  // PGSERVICE would redirect libpq past the loopback check, and
  // unrelated secrets must not reach pg_dump/pg_restore. Pass only
  // what the tools need to run.
  const env = {};
  for (const k of ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TZ"])
    if (process.env[k] !== undefined) env[k] = process.env[k];
  env.PGHOST = url.hostname.replace(/^\[(.*)\]$/, "$1");
  env.PGPORT = url.port || "5432";
  if (url.username) env.PGUSER = decodeURIComponent(url.username);
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  env.PGDATABASE = decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres";
  // REV-19: pin the child to the counts/admin client's
  // ssl:false — unset, libpq defaults to sslmode=prefer and
  // pg_dump/pg_restore would negotiate unverified TLS with
  // whatever answers on loopback while counts stay plaintext.
  env.PGSSLMODE = "disable";
  env.PGAPPNAME = "adda-backup-drill";
  return env;
}

function findTool(binDir, name) {
  if (binDir) {
    const p = join(binDir, name);
    return existsSync(p) ? p : null;
  }
  const probe = spawnSync(name, ["--version"], { encoding: "utf8" });
  return probe.status === 0 ? name : null;
}

async function counts(pg, clientConfig, schema) {
  const client = new pg.Client(clientConfig);
  await client.connect();
  try {
    const out = {};
    for (const table of CORE_TABLES) {
      const { rows } = await client.query(
        `SELECT count(*)::bigint AS n FROM "${schema}"."${table}"`,
      );
      out[table] = Number(rows[0].n);
    }
    return out;
  } finally {
    await client.end();
  }
}

export async function runDrill(env = process.env) {
  const { url, schema, binDir, keep } =
    assertDrillAllowed(env);
  // The in-process pg clients read process.env, whatever env
  // object the caller validated above.
  assertAmbientPg(process.env, url);
  const pgDump = findTool(binDir, "pg_dump");
  const pgRestore = findTool(binDir, "pg_restore");
  if (!pgDump || !pgRestore) {
    console.error(
      "backup drill unavailable: pg_dump/pg_restore not found " +
        "(install PostgreSQL client tools or set ADDA_PG_BIN_DIR). " +
        "No backup was taken or verified.",
    );
    return 2;
  }
  const { default: pg } = await import(
    new URL("../services/network/node_modules/pg/lib/index.js", import.meta.url).href
  ).catch(() => import("pg"));
  const childEnv = pgChildEnv(url);
  const sourceCounts = await counts(pg, pgClientConfig(url), schema);

  const dump = spawnSync(
    pgDump,
    [`--schema=${schema}`, "--format=custom", "--no-owner", "--no-privileges"],
    { env: childEnv, timeout: 120_000, maxBuffer: 256 * 1024 * 1024 },
  );
  if (dump.status !== 0) {
    console.error(`pg_dump failed: ${dump.stderr?.toString().slice(0, 500)}`);
    return 1;
  }

  const drillDb = "orbit_drill_" + randomBytes(6).toString("hex");
  const admin = new pg.Client(pgClientConfig(url));
  await admin.connect();
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${drillDb}" TEMPLATE template0`);
    created = true;
    const restore = spawnSync(
      pgRestore,
      ["-d", drillDb, "--exit-on-error", "--no-owner", "--no-privileges"],
      { env: childEnv, input: dump.stdout, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
    );
    if (restore.status !== 0) {
      console.error(`pg_restore failed: ${restore.stderr?.toString().slice(0, 500)}`);
      return 1;
    }
    const restoredCounts = await counts(
      pg, pgClientConfig(url, drillDb), schema);
    for (const table of CORE_TABLES) {
      if (restoredCounts[table] !== sourceCounts[table]) {
        console.error(
          `count mismatch ${table}: source=${sourceCounts[table]} restored=${restoredCounts[table]}`,
        );
        return 1;
      }
    }
    console.log(
      JSON.stringify({
        drill: "backup-restore",
        schema,
        archiveBytes: dump.stdout.length,
        counts: sourceCounts,
        restored: true,
        drillDatabase: keep ? drillDb : "dropped",
      }),
    );
    return 0;
  } finally {
    try {
      if (created && !keep)
        await admin.query(`DROP DATABASE "${drillDb}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDrill()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((e) => {
      console.error(e.message);
      process.exitCode = e.message.startsWith("refused:") ? 2 : 1;
    });
}
