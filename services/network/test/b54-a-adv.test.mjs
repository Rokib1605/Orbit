// B54-A adversarial probes against B53 surfaces (F16 touch,
// F17 watch, F06 ghost, F18 wishes, provider snapshot fixes).
// Embedded PGlite only; flags/gates off, 0/56 promoted, no
// production/crypto/auth/capacity/media claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { parallelWatchService } from "../parallel-watch.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 28, 4, 0);

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  const room = uuid(), direct = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    const pair = (x, y) => x < y ? [x, y] : [y, x];
    for (const [x, y] of [pair(a, b), pair(a, c), pair(b, c)])
      await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        [x, y]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all(
    [issue(a), issue(b), issue(c), issue(d)]);
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const rev = async (r) => (await query(
    "SELECT revision FROM orbit_rooms WHERE id=$1", [r]))[0].revision;
  return { db, s, a, b, c, d, A, B, C, D, dev, room, direct,
    query, rev, setNow: (v) => { now = v; } };
}

test("BA54-1 F16 inbox hides touches after recipient opt-out and after block", async (t) => {
  const f = await fixture(t);
  await f.s.digitalTouch.optInSet(f.A, { on: true });
  await f.s.digitalTouch.optInSet(f.B, { on: true });
  const sent = await f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "tap", intensity: 3, clientId: uuid() });
  assert.equal((await f.s.digitalTouch.inbox(f.B)).touches.length, 1);
  // Opting out withdraws receiving: pending touch must not
  // keep surfacing in the inbox.
  await f.s.digitalTouch.optInSet(f.B, { on: false });
  assert.deepEqual((await f.s.digitalTouch.inbox(f.B)).touches, []);
  await f.s.digitalTouch.optInSet(f.B, { on: true });
  // Block means hide (delivery/inbox parity): a touch from a
  // now-blocked sender must not surface either.
  await f.s.relationships.block(f.B, f.a);
  assert.deepEqual((await f.s.digitalTouch.inbox(f.B)).touches, []);
  // Ack stays an exit: recipient can still clear it by id.
  assert.deepEqual(await f.s.digitalTouch.ack(f.B, { id: sent.id }),
    { id: sent.id, acked: true });
});

test("BA54-2 F18 wish clear works after block; reveal does not resurrect", async (t) => {
  const f = await fixture(t);
  await f.s.mutualWishes.set(f.A,
    { to: f.b, wish: "meet", clientId: uuid() });
  const revealed = await f.s.mutualWishes.set(f.B,
    { to: f.a, wish: "meet", clientId: uuid() });
  assert.equal(revealed.revealed, true);
  await f.s.relationships.block(f.B, f.a);
  // Clearing one's own wish is an exit, not a social op: it
  // must not require the friendship the block just deleted.
  assert.deepEqual(await f.s.mutualWishes.clear(f.A, { to: f.b }),
    { to: f.b, cleared: true });
  await f.s.relationships.unblock(f.B, f.a);
  const [lo, hi] = f.a < f.b ? [f.a, f.b] : [f.b, f.a];
  await f.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
    [lo, hi]);
  assert.deepEqual(await f.s.mutualWishes.state(f.B, { to: f.a }),
    { to: f.a, myWish: "meet", revealed: false, wish: null });
});

test("BA54-3 F17 host leave ends session after block closed the direct room", async (t) => {
  const f = await fixture(t);
  const rev = await f.rev(f.direct);
  const started = await f.s.parallelWatch.start(f.A,
    { room: f.direct, rev, clientId: uuid(),
      mediaRef: "movie-night-1" });
  await f.s.parallelWatch.join(f.B, { room: f.direct });
  // Block closes the direct room + bumps revision; the live
  // session must still be endable by its host (exit), not
  // stranded live until the 4 h expiry.
  await f.s.relationships.block(f.B, f.a);
  const left = await f.s.parallelWatch.leave(f.A,
    { room: f.direct });
  assert.equal(left.ended, true);
  const rows = await f.query(
    "SELECT state FROM orbit_watch_sessions WHERE id=$1",
    [started.session]);
  assert.equal(rows[0].state, "ended");
});

test("BA54-4 F17 mediaRef lone surrogate is invalid_request; 200 code points ok", async (t) => {
  const f = await fixture(t);
  const rev = await f.rev(f.room);
  const started = await f.s.parallelWatch.start(f.A,
    { room: f.room, rev, clientId: uuid(),
      mediaRef: "\u{1f3ac}".repeat(200) });
  assert.equal([...started.mediaRef].length, 200);
  await f.s.parallelWatch.leave(f.A, { room: f.room });
  await assert.rejects(f.s.parallelWatch.start(f.A,
    { room: f.room, rev, clientId: uuid(),
      mediaRef: "bad\ud800ref" }), code("invalid_request"));
});

test("BA54-5 F17 join/control read the clock once (flipping clock)", async (t) => {
  const f = await fixture(t);
  const rev = await f.rev(f.room);
  const started = await f.s.parallelWatch.start(f.A,
    { room: f.room, rev, clientId: uuid(), mediaRef: "m1" });
  // Direct construction with a clock that flips +10 h on its
  // second reading inside one op: updated_at/joined_at must
  // not land past the session expiry.
  const flip = () => {
    let n = 0;
    return () => (++n === 1 ? NOW : NOW + 10 * 3600000);
  };
  const asA = parallelWatchService(f.db,
    async () => ({ accountId: f.a, deviceId: f.dev.get(f.a) }),
    flip());
  const controlled = await asA.control(null,
    { room: f.room, playing: true, positionMs: 1000,
      ratePermille: 1000, expectedVersion: 1 });
  assert.equal(Date.parse(controlled.updatedAt), NOW);
  const asB = parallelWatchService(f.db,
    async () => ({ accountId: f.b, deviceId: f.dev.get(f.b) }),
    flip());
  await asB.join(null, { room: f.room });
  const rows = await f.query(
    `SELECT joined_at FROM orbit_watch_participants
     WHERE session_id=$1 AND account_id=$2`,
    [started.session, f.b]);
  assert.equal(+new Date(rows[0].joined_at), NOW);
});

test("BA54-6 privacy watchSessions counts participation, not only hosting", async (t) => {
  const f = await fixture(t);
  const rev = await f.rev(f.room);
  await f.s.parallelWatch.start(f.A,
    { room: f.room, rev, clientId: uuid(), mediaRef: "m1" });
  await f.s.parallelWatch.join(f.B, { room: f.room });
  // B's participant row is B's persisted data (cascades on
  // deletion); preview must not report 0 for it. Host A
  // (also a participant) still counts the one session once.
  assert.equal((await f.s.privacy.exportPreview(f.B))
    .categories.watchSessions, 1);
  assert.equal((await f.s.privacy.deletionPreview(f.B))
    .wouldDelete.watchSessions, 1);
  assert.equal((await f.s.privacy.exportPreview(f.A))
    .categories.watchSessions, 1);
});

test("BA54-7 F16 recipient cap holds under concurrent senders (guard)", async (t) => {
  const f = await fixture(t);
  for (const access of [f.A, f.B, f.C])
    await f.s.digitalTouch.optInSet(access, { on: true });
  await f.db.transaction(async (q) => {
    for (let i = 0; i < 99; i++)
      await q.query(
        `INSERT INTO orbit_touches
           (id,sender,recipient,kind,intensity,client_id,
            created_at,expires_at)
         VALUES($1,$2,$3,'tap',1,$4,$5,$6)`,
        [uuid(), f.a, f.b, uuid(), new Date(NOW),
         new Date(NOW + 5 * 60000)]);
  });
  const results = await Promise.allSettled([
    f.s.digitalTouch.send(f.A,
      { to: f.b, kind: "tap", intensity: 1, clientId: uuid() }),
    f.s.digitalTouch.send(f.C,
      { to: f.b, kind: "tap", intensity: 1, clientId: uuid() }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled")
    .length, 1);
  assert.equal(results.filter((r) => r.status === "rejected" &&
    r.reason.code === "rate_limited").length, 1);
  const rows = await f.query(
    `SELECT count(*)::int AS n FROM orbit_touches
     WHERE recipient=$1 AND acked_at IS NULL`, [f.b]);
  assert.equal(rows[0].n, 100);
});

test("BA54-8 workers: broken clock never stamps recordFailure (AX2 regression)", async () => {
  const { workers } = await import("../workers.mjs");
  let clockCalls = 0;
  const clock = () => {
    clockCalls++;
    if (clockCalls > 2) throw new Error("clock broke");
    return 1_700_000_000_000;
  };
  let retriesRan = false, cleanupRan = false, failureStamp = null;
  const w = workers({
    database: { transaction: async (work) =>
      work({ query: async () => ({ rows: [] }) }) },
    scheduled: { dispatchDue: async () => [] },
    reminders: {
      claimDue: async () => [{ jobId: "j1",
        claimedAt: 1_700_000_000_000 }],
      recordFailure: async (job, now) => {
        failureStamp = now; return "retry";
      },
      markSent: async () => true,
      markSkipped: async () => true,
    },
    cleanup: { runOnce: async () => {
      cleanupRan = true; return {}; } },
    notificationRetries: async () => {
      retriesRan = true;
      return { attempted: 0, dropped: 0, pending: 0 };
    },
    clock,
  });
  const result = await w.runOnce({
    validateReminder: async () => true,
    notify: async () => { throw new Error("provider down"); },
  });
  assert.equal(retriesRan, true);
  assert.equal(cleanupRan, true);
  assert.equal(failureStamp, null,
    "recordFailure must not be called on a broken clock");
  assert.equal(result.remindersRetried, 0);
});
