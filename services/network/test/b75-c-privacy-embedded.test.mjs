// B75-C G01/G03 privacy + embedded fixture: schema
// introspection must follow current_schema() (the real-PG
// fixture migrates into a disposable orbit_test_* schema,
// so a hardcoded 'public' blinded fairmeet/circle location
// checks on PG while embedded public passed), embedded
// testDatabase is in-memory disposable with the same 10s
// statement timeout as postgres(), and disk restart
// persistence is retained explicitly. Embedded PGlite
// simulation only; no real-PG claim, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { migrate, schemaVersion } from "../database.mjs";
import { sessions } from "../sessions.mjs";
import { testDatabase } from "./database-fixture.mjs";

const NOW = Date.UTC(2026, 11, 20, 12, 0);
const checkOf = (r, id) =>
  r.checks.find((c) => c.id === id);

async function seed(db) {
  const a = uuid(), b = uuid(), room = uuid();
  const dev = new Map([[a, uuid()], [b, uuid()]]);
  await db.transaction(async (q) => {
    for (const id of [a, b]) {
      await q.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, () => NOW);
  const A = (await s.issue({ issuer: "test", subject: a,
    deviceId: dev.get(a) })).access;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { s, a, b, A, room, query };
}

test("BC75-1 non-public schema: G01/G03/X01/X03 column introspection follows current_schema", async (t) => {
  // Emulate the disposable-schema real-PG fixture
  // (database-fixture.mjs + postgres({schema})): every
  // transaction runs with search_path=<schema> only, and
  // migrate() creates the tables there, not in public.
  const schema = "orbit_test_b75c";
  const raw = new PGlite();
  t.after(() => raw.close());
  await raw.query(`CREATE SCHEMA ${schema}`);
  const db = {
    transaction: (work) => raw.transaction(async (q) => {
      await q.query(`SET LOCAL search_path TO ${schema}`);
      return work(q);
    }),
    close: () => raw.close(),
  };
  await migrate(db);
  const f = await seed(db);
  const x = f.s.xGates;
  const meta = await f.query(
    `SELECT current_schema() AS schema,
       (SELECT count(*)::int FROM information_schema.columns
         WHERE table_schema='public'
           AND table_name='orbit_fairmeets') AS public_cols,
       (SELECT count(*)::int FROM orbit_migrations)
         AS versions`);
  assert.equal(meta[0].schema, schema);
  assert.equal(meta[0].public_cols, 0,
    "migration target is the current schema, not public");
  assert.equal(meta[0].versions, schemaVersion);
  // Clean schema: no false positives in any gate.
  for (const [gate, id] of [
      ["g01Evaluate", "fairmeet_no_location_columns"],
      ["g03Evaluate", "circle_checkins_active_members_only"],
      ["x01Evaluate", "no_money_columns"],
      ["x03Evaluate", "no_honesty_or_biometric_columns"]]) {
    const clean = await x[gate](f.A,
      { room: f.room, clientId: uuid() });
    assert.equal(checkOf(clean, id).violations, 0,
      `${id} clean: ${JSON.stringify(clean.checks)}`);
    assert.equal(clean.violationCount, 0);
    assert.equal(clean.promotionReady, false);
  }
  // b62-a-adv BA62-5 columns, in the current schema;
  // quoted mixed-case names must not evade the match.
  await f.query(
    "ALTER TABLE orbit_fairmeets ADD COLUMN location text");
  await f.query(
    'ALTER TABLE orbit_circles ADD COLUMN "Longitude" text');
  await f.query(
    'ALTER TABLE orbit_split_ledgers ADD COLUMN "Money" text');
  await f.query(
    'ALTER TABLE orbit_bluff_rounds ADD COLUMN "Honesty" text');
  const g01 = await x.g01Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(g01,
    "fairmeet_no_location_columns").violations >= 1,
    JSON.stringify(g01.checks));
  assert.equal(g01.verdict, "synthetic_failed");
  const g03 = await x.g03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(g03,
    "circle_checkins_active_members_only").violations >= 1,
    JSON.stringify(g03.checks));
  const x01 = await x.x01Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(x01,
    "no_money_columns").violations >= 1,
    JSON.stringify(x01.checks));
  const x03 = await x.x03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(x03,
    "no_honesty_or_biometric_columns").violations >= 1,
    JSON.stringify(x03.checks));
});

test("BC75-2 default fixture: location/longitude assertion retained (b62 BA62-5)", async (t) => {
  const db = await testDatabase(t);
  const f = await seed(db);
  const x = f.s.xGates;
  await f.query(
    "ALTER TABLE orbit_fairmeets ADD COLUMN location text");
  await f.query(
    "ALTER TABLE orbit_circles ADD COLUMN longitude text");
  const g01 = await x.g01Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(g01,
    "fairmeet_no_location_columns").violations >= 1);
  const g03 = await x.g03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(g03,
    "circle_checkins_active_members_only").violations >= 1);
});

test("BC75-3 embedded fixture: 10s statement timeout, disposable isolation", async (t) => {
  const db = await testDatabase(t);
  const row = await db.transaction(async (q) =>
    (await q.query(
      "SELECT current_setting('statement_timeout') AS timeout"))
      .rows[0]);
  assert.equal(row.timeout, "10s",
    "embedded timeout parity with postgres()");
  await db.transaction((q) =>
    q.query("CREATE TABLE b75c_marker (id integer)"));
  const other = await testDatabase(t);
  const seen = await other.transaction(async (q) =>
    (await q.query(
      "SELECT to_regclass('b75c_marker') AS reg")).rows[0]);
  assert.equal(seen.reg, null,
    "each fixture database is disposable/isolated");
});

test("BC75-4 disk restart retained: rows + migrations survive reopen, timeout applies", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-b75c-"));
  let raw = new PGlite(dir);
  t.after(async () => {
    try { await raw.close(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  const open = () => ({
    transaction: (work) => raw.transaction(async (q) => {
      await q.query("SET LOCAL statement_timeout = '10s'");
      return work(q);
    }),
    close: () => raw.close(),
  });
  let db = open();
  await migrate(db);
  const a = uuid();
  await db.transaction((q) => q.query(
    "INSERT INTO orbit_accounts VALUES($1,'test',$2)",
    [a, a]));
  await db.close();
  raw = new PGlite(dir);
  db = open();
  await migrate(db); // idempotent on the reopened disk db
  const row = await db.transaction(async (q) => ({
    accounts: (await q.query(
      "SELECT count(*)::int AS n FROM orbit_accounts WHERE id=$1",
      [a])).rows[0].n,
    versions: (await q.query(
      "SELECT count(*)::int AS n FROM orbit_migrations"))
      .rows[0].n,
    timeout: (await q.query(
      "SELECT current_setting('statement_timeout') AS timeout"))
      .rows[0].timeout,
  }));
  assert.equal(row.accounts, 1, "disk restart retains rows");
  assert.equal(row.versions, schemaVersion);
  assert.equal(row.timeout, "10s");
});
