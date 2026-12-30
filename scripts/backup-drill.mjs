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
  const schema = env.ADDA_BACKUP_SCHEMA ?? "public";
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
    throw new Error(`refused: invalid schema name ${JSON.stringify(schema)}`);
  return { url, schema };
}

export function pgChildEnv(url) {
  // Credentials travel via child env, never argv (visible in ps).
  const env = { ...process.env };
  env.PGHOST = url.hostname.replace(/^\[(.*)\]$/, "$1");
  env.PGPORT = url.port || "5432";
  if (url.username) env.PGUSER = decodeURIComponent(url.username);
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  env.PGDATABASE = decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres";
  return env;
}

function findTool(env, name) {
  if (env.ADDA_PG_BIN_DIR) {
    const p = join(env.ADDA_PG_BIN_DIR, name);
    return existsSync(p) ? p : null;
  }
  const probe = spawnSync(name, ["--version"], { encoding: "utf8" });
  return probe.status === 0 ? name : null;
}

async function counts(pg, connectionString, schema) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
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
  const { url, schema } = assertDrillAllowed(env);
  const pgDump = findTool(env, "pg_dump");
  const pgRestore = findTool(env, "pg_restore");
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
  const sourceCounts = await counts(pg, url.toString(), schema);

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
  const admin = new pg.Client({
    connectionString: url.toString(),
    connectionTimeoutMillis: 5000,
  });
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
    const targetUrl = new URL(url);
    targetUrl.pathname = "/" + drillDb;
    const restoredCounts = await counts(pg, targetUrl.toString(), schema);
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
        drillDatabase: env.ADDA_BACKUP_DRILL_KEEP === "1" ? drillDb : "dropped",
      }),
    );
    return 0;
  } finally {
    try {
      if (created && env.ADDA_BACKUP_DRILL_KEEP !== "1")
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
