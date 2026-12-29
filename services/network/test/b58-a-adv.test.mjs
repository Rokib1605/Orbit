// B58-A adversarial: F56 Bluff Meter + F40 Time
// Shield (B57-B) residuals. Embedded PGlite only;
// flags/gates unchanged (default OFF), 0/56 promoted.
// All text server-readable plaintext; base64 is not
// encryption. No production/crypto/auth/capacity/
// media/call/audio/recording claim. F56 stays a
// group-vote game: no lie inference/biometrics.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { bluffMeterService } from "../bluff-meter.mjs";
import { timeShieldService } from "../time-shield.mjs";

const code = (c) => (e) => e?.code === c;
const NOW = Date.UTC(2026, 11, 29, 2, 0);
const UUID = "123e4567-e89b-42d3-a456-426614174000";

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid(), uuid()];
  const [a, b, c, e] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of ids) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, C, E] = await Promise.all(ids.map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, issue, a, b, c, e, A, B, C, E, room,
    query, setNow: (v) => { now = v; }, now: () => now };
}

test("BA58-1 bluff join duplicate does not swallow a reused clientId", async (t) => {
  const f = await fixture(t);
  const bl = f.s.bluffMeter;
  const first = await bl.open(f.A, { room: f.room,
    clientId: uuid(), statement: "one", truth: true,
    ttlSeconds: 3600 });
  const joinId = uuid();
  await bl.join(f.B, { room: f.room, round: first.id,
    clientId: joinId });
  await bl.end(f.A, { room: f.room, round: first.id });
  const second = await bl.open(f.A, { room: f.room,
    clientId: uuid(), statement: "two", truth: false,
    ttlSeconds: 3600 });
  const ownId = uuid();
  await bl.join(f.B, { room: f.room, round: second.id,
    clientId: ownId });
  // Replay of the current join is a duplicate; a fresh
  // clientId while already joined is too. But the
  // clientId already spent on the first round must
  // conflict, not be swallowed by the duplicate path
  // (BA57-5 parity).
  assert.equal((await bl.join(f.B, { room: f.room,
    round: second.id, clientId: ownId })).duplicate, true);
  assert.equal((await bl.join(f.B, { room: f.room,
    round: second.id, clientId: uuid() })).duplicate, true);
  await assert.rejects(bl.join(f.B, { room: f.room,
    round: second.id, clientId: joinId }),
    code("id_conflict"));
});

test("BA58-2 expired shields/rounds settle before caps and on refused ops", async (t) => {
  const f = await fixture(t);
  const sh = f.s.timeShield;
  const bl = f.s.bluffMeter;
  // Author cap: 10 shields, then all pass retention.
  // A new post must not stay rate_limited forever on
  // unsettled expired rows, and their bodies must be
  // nulled (retention), not merely uncounted.
  for (let i = 0; i < 10; i++)
    await sh.post(f.A, { room: f.room, clientId: uuid(),
      label: `s${i}`, body: `body ${i}`,
      unlockAt: NOW + 60_000 });
  f.setNow(NOW + 60_000 + 7 * 86400_000 + 1000);
  const A2 = await f.issue(f.a);
  const made = await sh.post(A2, { room: f.room,
    clientId: uuid(), label: "fresh", body: "fresh body",
    unlockAt: f.now() + 60_000 });
  assert.equal(made.state, "sealed");
  const stale = await f.query(
    `SELECT count(*)::int AS n FROM orbit_shield_posts
     WHERE label LIKE 's%' AND state='expired'
       AND body IS NULL`);
  assert.equal(stale[0].n, 10);

  // Bluff: a revealed round past expiry keeps
  // statement/truth until settled. A refused open
  // (another round live) must still settle it
  // (BA57-2 parity), not roll the expiry back.
  const base = f.now();
  const B2 = await f.issue(f.b);
  const C2 = await f.issue(f.c);
  const r1 = await bl.open(A2, { room: f.room,
    clientId: uuid(), statement: "revealed",
    truth: true, ttlSeconds: 300 });
  await bl.reveal(A2, { room: f.room, round: r1.id });
  const r2 = await bl.open(A2, { room: f.room,
    clientId: uuid(), statement: "live", truth: false,
    ttlSeconds: 7200 });
  f.setNow(base + 301_000);
  const C3 = await f.issue(f.c);
  await assert.rejects(bl.open(C3, { room: f.room,
    clientId: uuid(), statement: "third", truth: true,
    ttlSeconds: 300 }), code("id_conflict"));
  const row = (await f.query(
    `SELECT state, statement, truth
     FROM orbit_bluff_rounds WHERE id=$1`, [r1.id]))[0];
  assert.deepEqual([row.state, row.statement, row.truth],
    ["expired", null, null]);
  // Foreign (non-member) open neither settles nor
  // oracles: r2 stays live after its own expiry until
  // a tied caller touches the room.
  f.setNow(base + 7201_000);
  const E2 = await f.issue(f.e);
  await assert.rejects(bl.open(E2, { room: f.room,
    clientId: uuid(), statement: "foreign", truth: true,
    ttlSeconds: 300 }), code("unavailable"));
  const row2 = (await f.query(
    "SELECT state FROM orbit_bluff_rounds WHERE id=$1",
    [r2.id]))[0];
  assert.equal(row2.state, "open");
  void B2;
});

test("BA58-3 direct-construction wiring is pinned (bluff + shield)", async () => {
  const resolve = async () => ({ accountId: UUID,
    deviceId: UUID });
  const recordingDb = () => {
    const calls = { good: 0, evil: 0 };
    const db = { transaction: async () => {
      calls.good++; return "GOOD"; } };
    return { db, calls,
      swap: () => { db.transaction = async () => {
        calls.evil++; return "EVIL"; }; } };
  };
  const runningDb = () => ({
    transaction: async (fn) =>
      fn({ query: async () => ({ rows: [] }) }),
  });
  const cases = [
    ["bluff", (db, r) => bluffMeterService(db, r, () => NOW),
      (s) => s.open("a", { room: UUID, clientId: UUID,
        statement: "x", truth: true, ttlSeconds: 300 })],
    ["shield", (db, r) => timeShieldService(db, r, () => NOW),
      (s) => s.post("a", { room: UUID, clientId: UUID,
        label: "x", body: "y", unlockAt: NOW + 60_000 })],
  ];
  for (const [name, build, op] of cases) {
    const { db, calls, swap } = recordingDb();
    const svc = build(db, resolve);
    swap();
    assert.equal(await op(svc), "GOOD", name);
    // pre-settle + main txn both use the pinned fn
    assert.ok(calls.good >= 1 && calls.evil === 0, name);
    // Shapeless wiring fails closed with a pinned
    // error, never a raw TypeError.
    await assert.rejects(op(build(null, resolve)),
      code("unavailable"), name);
    await assert.rejects(op(build(runningDb(), null)),
      code("sign_in"), name);
    const throwingDb = Object.defineProperty({}, "transaction",
      { get() { throw new Error("RAW"); } });
    await assert.rejects(op(build(throwingDb, resolve)),
      code("unavailable"), name);
  }
});
