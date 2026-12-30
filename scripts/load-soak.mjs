#!/usr/bin/env node
// Adda network core load/soak — SYNTHETIC ONLY, LOOPBACK ONLY.
//
// Boots the real loopback fixture exactly as the test suite does:
// migrate() + sessions() + createNetworkServer() from
// services/network/, seeds synthetic accounts/devices/rooms
// directly in SQL, issues synthetic sessions via
// session.issue({issuer:"test",...}), then drives
// POST /v1/rpc {version:1,op,data} with Bearer access tokens.
//
// Database is embedded PGlite by default, or disposable
// loopback PostgreSQL with --database-url-env <ENV_NAME>
// (random schema, dropped on exit; non-loopback refused).
// There is no remote-target mode: --host binds loopback only
// and the server itself refuses non-loopback binds.
//
// Pure logic (guards, percentiles, 429-vs-503 classification,
// convergence, markdown) lives in load-harness-lib.mjs and is
// unit-tested with a fake transport. Numbers from this script
// describe the fixture on the host that ran it; they are not
// production capacity. See docs/LOAD_PLAN.md and
// docs/ADDA_PERFORMANCE_RESULTS.md.
//
// Usage:
//   node load-soak.mjs [--clients 25|50|100|250|500]
//                      [--duration 60] [--interval-ms 2100]
//                      [--allow-large yes] [--allow-long yes]
//                      [--converge yes|no] [--host 127.0.0.1]
//                      [--database-url-env ORBIT_TEST_DATABASE_URL]
//                      [--pool-max 8] [--request-timeout-ms 10000]
//                      [--json out.json] [--md out.md]
//
// Exit: 0 = no "other" errors, at least one success, and
// convergence passed (or was skipped). 429/503 counts alone do
// not fail the run — limiter/shedding behaviour is a measured
// outcome — but they are always reported separately. 1 = run
// failed a check above or cleanup failed. 2 = refused args.
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Refusal, parseArgs, validateDatabaseUrl, executeLoad,
  collectConvergence, collectEnvironment, renderMarkdown,
} from "./load-harness-lib.mjs";

let config;
try {
  config = parseArgs(process.argv.slice(2));
} catch (error) {
  if (error instanceof Refusal) {
    console.error(error.message);
    process.exit(2);
  }
  throw error;
}
const {
  clients: CLIENTS, durationS: DURATION_S, intervalMs: INTERVAL_MS,
  bindHost, jsonPath, mdPath, converge, databaseUrlEnv, poolMax,
  requestTimeoutMs,
} = config;

let databaseUrl = null;
if (databaseUrlEnv) {
  databaseUrl = process.env[databaseUrlEnv];
  if (!databaseUrl) {
    console.error(`Refusing --database-url-env ${databaseUrlEnv}: ` +
      `environment variable is not set`);
    process.exit(2);
  }
  try {
    validateDatabaseUrl(databaseUrl);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}

const REPO = new URL("../services/network/", import.meta.url);
const { migrate, postgres } = await import(
  new URL("database.mjs", REPO).href);
const { sessions } = await import(new URL("sessions.mjs", REPO).href);
const { createNetworkServer } = await import(
  new URL("http.mjs", REPO).href);
const { featureFlags } = await import(new URL("flags.mjs", REPO).href);

// --- boot fixture ---------------------------------------------------
const setupStarted = Date.now();
let dir = null, db = null, admin = null, schema = null, server = null;
const cleanup = { schemaDropped: null, tempDirRemoved: null };
try {
  if (databaseUrl) {
    const pg = (await import(
      new URL("node_modules/pg/lib/index.js", REPO).href)
      .catch(() => import("pg"))).default;
    schema = "orbit_load_" + uuid().replaceAll("-", "");
    admin = new pg.Client({
      connectionString: databaseUrl, connectionTimeoutMillis: 5000,
    });
    await admin.connect();
    await admin.query("CREATE SCHEMA " + schema);
    db = postgres(databaseUrl, { schema, poolMax });
  } else {
    const { PGlite } = await import(
      new URL("node_modules/@electric-sql/pglite/dist/index.js", REPO).href
    ).catch(() => import("@electric-sql/pglite"));
    dir = await mkdtemp(join(tmpdir(), "adda-load-"));
    const raw = new PGlite(dir);
    db = { transaction: (w) => raw.transaction(w),
      close: () => raw.close() };
  }
  await migrate(db);

  const people = Array.from({ length: CLIENTS }, () => ({
    accountId: uuid(), deviceId: uuid(),
  }));
  // Group cap is 32 members (relationships.mjs); use rooms of 16.
  const rooms = [];
  for (let i = 0; i < CLIENTS; i += 16)
    rooms.push({ id: uuid(), members: people.slice(i, i + 16) });
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    for (const room of rooms) {
      await c.query(
        "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
        [room.id, room.members[0].accountId]);
      for (const p of room.members)
        await c.query(
          "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [room.id, p.accountId]);
    }
  });
  const session = sessions(db);
  const tokens = [];
  for (const p of people) {
    const pair = await session.issue({
      issuer: "test", subject: p.accountId, deviceId: p.deviceId,
    });
    tokens.push(pair.access);
  }
  // REV-20: pin the lab flag set explicitly; ambient
  // ADDA_MODE/ADDA_FLAGS must not turn this into a different run.
  server = createNetworkServer(session,
    { host: bindHost, port: 0, flags: featureFlags("", "lab", false) });
  const address = await server.listen();
  const base = `http://${bindHost === "::1" ? "[::1]" : bindHost}` +
    `:${address.port}`;
  const setupMs = Date.now() - setupStarted;
  console.log(
    `fixture up ${base} clients=${CLIENTS} rooms=${rooms.length} ` +
    `duration=${DURATION_S}s interval=${INTERVAL_MS}ms ` +
    `db=${databaseUrl ? "real-postgres-loopback" : "embedded-pglite"} ` +
    `setupMs=${setupMs}`);

  const transport = async (access, op, data) => {
    const res = await fetch(`${base}/v1/rpc`, {
      method: "POST",
      signal: AbortSignal.timeout(requestTimeoutMs),
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${access}`,
      },
      body: JSON.stringify({ version: 1, op, data }),
    });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* classified by status */ }
    return { status: res.status, body };
  };

  // --- measurement --------------------------------------------------
  const startedAt = new Date().toISOString();
  const memory = [{ at: startedAt,
    rssMb: Math.round(process.memoryUsage().rss / 1048576) }];
  const memoryTimer = setInterval(() => {
    memory.push({ at: new Date().toISOString(),
      rssMb: Math.round(process.memoryUsage().rss / 1048576) });
  }, 5000);
  let load, convergence = null, convergenceMs = null;
  try {
    const loadStarted = Date.now();
    load = await executeLoad({
      transport,
      clients: people.map((_, i) => ({
        token: tokens[i],
        room: rooms[Math.floor(i / 16)].id,
        roomIndex: Math.floor(i / 16),
      })),
      durationMs: DURATION_S * 1000,
      intervalMs: INTERVAL_MS,
      envelope: Buffer.from("synthetic load packet")
        .toString("base64url"),
      newClientId: uuid,
    });
    load.wallMs = Date.now() - loadStarted;
    if (converge) {
      const convergeStarted = Date.now();
      // Two independent readers per room (first two members),
      // paging sync from seq 0; expected = successful sends.
      const readersByRoom = rooms.map((room, roomIndex) =>
        room.members.slice(0, 2).map((_, memberIndex) => ({
          token: tokens[roomIndex * 16 + memberIndex], room: room.id,
        })));
      const checked = await collectConvergence({
        transport, readersByRoom,
        expectedByRoom: load.sendsByRoom, limit: 100,
      });
      convergenceMs = Date.now() - convergeStarted;
      convergence = {
        ok: checked.ok, roomsChecked: checked.roomsChecked,
        mismatches: checked.mismatches,
        readersByRoom: checked.readersByRoom.map((readers) =>
          readers.map(({ seqs, ...rest }) => rest)),
      };
    }
  } finally {
    clearInterval(memoryTimer);
    memory.push({ at: new Date().toISOString(),
      rssMb: Math.round(process.memoryUsage().rss / 1048576) });
  }

  const report = {
    schemaVersion: 2,
    synthetic: true,
    loopbackOnly: true,
    disclaimer: "Synthetic loopback fixture numbers; not " +
      "production capacity and not a concurrent-user claim.",
    startedAt,
    clients: CLIENTS,
    rooms: rooms.length,
    durationS: DURATION_S,
    intervalMs: INTERVAL_MS,
    estimatedOps: config.estimatedOps,
    database: databaseUrl
      ? { kind: "real-postgres-loopback", poolMax }
      : { kind: "embedded-pglite" },
    environment: collectEnvironment(),
    setupMs,
    loadWallMs: load.wallMs,
    convergenceMs,
    cyclesPerClient: load.cyclesPerClient,
    sendsByRoom: load.sendsByRoom,
    attempts: load.summary.attempts,
    successes: load.summary.successes,
    byClass: load.summary.byClass,
    latencyMs: load.summary.latencyMs,
    perOp: load.summary.perOp,
    rateLimited: load.summary.rateLimited,
    unavailable503: load.summary.unavailable503,
    errors: load.summary.errors,
    convergence,
    memory,
    cleanup,
  };

  // Cleanup before writing the report so cleanup outcome is in
  // it; a failed schema drop is a failed run, not a footnote.
  let cleanupFailed = false;
  try { await server.close(); } catch { cleanupFailed = true; }
  server = null;
  try { await db.close(); } catch { cleanupFailed = true; }
  db = null;
  if (admin && schema) {
    try {
      await admin.query("DROP SCHEMA " + schema + " CASCADE");
      cleanup.schemaDropped = true;
    } catch { cleanup.schemaDropped = false; cleanupFailed = true; }
    await admin.end().catch(() => {});
    admin = null;
  }
  if (dir) {
    try {
      await rm(dir, { recursive: true, force: true });
      cleanup.tempDirRemoved = true;
    } catch { cleanup.tempDirRemoved = false; cleanupFailed = true; }
    dir = null;
  }

  console.log(JSON.stringify(report, null, 2));
  if (jsonPath)
    await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n");
  if (mdPath) await writeFile(mdPath, renderMarkdown(report));

  const failed = cleanupFailed ||
    load.summary.byClass.other > 0 ||
    load.summary.successes === 0 ||
    (convergence !== null && !convergence.ok);
  process.exit(failed ? 1 : 0);
} catch (error) {
  // Setup/measurement failure: still tear down what exists so a
  // failed run leaves no schema, temp dir or listener behind.
  try { await server?.close(); } catch { /* already failing */ }
  try { await db?.close(); } catch { /* already failing */ }
  if (admin && schema) {
    try { await admin.query("DROP SCHEMA " + schema + " CASCADE"); }
    catch { /* already failing */ }
    await admin.end().catch(() => {});
  }
  if (dir) await rm(dir, { recursive: true, force: true })
    .catch(() => {});
  console.error(`load-soak failed: ${error?.message ?? error}`);
  process.exit(1);
}
