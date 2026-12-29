// B50-A adversarial on B49 union324 (schema49): F46 echo /
// F15 wrapped (latest, B49-B), BA48-1/BA49-1..3 parity.
// Embedded PGlite only; flags off by default, 0/56 promoted,
// no production/push/device/two-phone claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { echoService } from "../echo.mjs";
import { wrappedService } from "../wrapped.mjs";

const code = (c) => (e) => e.code === c;
// 2026-12-28 10:00 Asia/Dhaka; Dhaka midnight = 18:00Z prev.
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const iso = (ms) => new Date(ms).toISOString();
const pair = (x, y) => (x < y ? [x, y] : [y, x]);

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c] = [uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c].map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      pair(a, b));
    for (const r of [room, room2]) {
      await q.query(
        "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
        [r, a]);
      for (const id of [a, b, c])
        await q.query(
          "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [r, id]);
    }
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C] = await Promise.all([a, b, c].map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  // Direct services whose resolve() advances the shared clock,
  // simulating auth/lock delay receipt -> processing.
  const delayed = (advanceMs, accountId = a) => ({
    echo: echoService(db,
      async () => { now += advanceMs; return { accountId }; },
      () => now),
    wrapped: wrappedService(db,
      async () => { now += advanceMs; return { accountId }; },
      () => now),
  });
  return { db, s, a, b, c, A, B, C, room, room2, query, delayed,
    setNow: (v) => { now = v; }, getNow: () => now };
}

test("BA50-1 echo is dated at processing, not receipt", async (t) => {
  const f = await fixture(t);
  // B answers on 2026-12-28 Dhaka; A answers too (unlock).
  await f.s.echo.submit(f.B, { room: f.room, rev: 1,
    clientId: uuid(), answer: "B yesterday" });
  const aClient = uuid();
  await f.s.echo.submit(f.A, { room: f.room, rev: 1,
    clientId: aClient, answer: "A yesterday" });
  // Receipt 23:59 Dhaka, processing 00:01 next Dhaka day.
  f.setNow(Date.UTC(2026, 11, 28, 17, 59));
  const d = f.delayed(2 * 60000).echo;
  const today = await d.today(null, { room: f.room, rev: 1 });
  assert.equal(today.date, "2026-12-29");
  assert.equal(today.state, "not_submitted");
  // Yesterday's answers must not leak into the new day.
  await assert.rejects(d.answers(null, { room: f.room, rev: 1 }),
    code("unavailable"));
  // A queued submit authored yesterday (clientAt) processed
  // today refuses visibly, never back-dates into yesterday.
  await assert.rejects(d.submit(null, { room: f.room, rev: 1,
    clientId: uuid(), answer: "queued",
    clientAt: iso(Date.UTC(2026, 11, 28, 17, 58)) }),
    code("id_conflict"));
  // Delete stamps processing time, not receipt.
  f.setNow(Date.UTC(2026, 11, 28, 17, 59));
  const del = await d.delete(null,
    { room: f.room, clientId: aClient });
  assert.deepEqual(del, { deleted: true });
  const [row] = await f.query(
    `SELECT deleted_at FROM orbit_echo_answers
     WHERE client_id=$1`, [aClient]);
  assert.equal(+new Date(row.deleted_at),
    Date.UTC(2026, 11, 28, 18, 1));
});

test("BA50-2 echo broken clock / flipping+shapeless principal", async (t) => {
  const f = await fixture(t);
  const resolveA = async () => ({ accountId: f.a });
  for (const clock of [() => { throw new Error("boom"); },
      () => 1e20, () => -1e20, () => NaN,
      () => Date.UTC(10000, 0, 1)]) {
    const e = echoService(f.db, resolveA, clock);
    await assert.rejects(e.today(null, { room: f.room, rev: 1 }),
      code("unavailable"));
    await assert.rejects(e.submit(null, { room: f.room, rev: 1,
      clientId: uuid(), answer: "x" }), code("unavailable"));
    await assert.rejects(e.delete(null,
      { room: f.room, clientId: uuid() }), code("unavailable"));
  }
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_echo_answers"))[0].n, 0);
  // Shapeless principal is sign_in, never a raw pg error.
  const shapeless = echoService(f.db, async () => ({}),
    () => f.getNow());
  await assert.rejects(shapeless.today(null,
    { room: f.room, rev: 1 }), code("sign_in"));
  await assert.rejects(shapeless.delete(null,
    { room: f.room, clientId: uuid() }), code("sign_in"));
  // Flipping accountId getter: first read wins for every
  // later check/lock/write (answer lands as A, never C).
  let reads = 0;
  const flipping = echoService(f.db, async () => ({
    get accountId() { return reads++ === 0 ? f.a : f.c; } }),
    () => f.getNow());
  const cid = uuid();
  await flipping.submit(null, { room: f.room, rev: 1,
    clientId: cid, answer: "mine" });
  const [row] = await f.query(
    "SELECT account_id FROM orbit_echo_answers WHERE client_id=$1",
    [cid]);
  assert.equal(row.account_id, f.a);
});

test("BA50-3 echo cross-room same clientId: one wins, other id_conflict", async (t) => {
  const f = await fixture(t);
  const cid = uuid();
  const results = await Promise.allSettled([
    f.s.echo.submit(f.A, { room: f.room, rev: 1,
      clientId: cid, answer: "one" }),
    f.s.echo.submit(f.A, { room: f.room2, rev: 1,
      clientId: cid, answer: "two" }),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const bad = results.filter((r) => r.status === "rejected");
  assert.equal(ok.length, 1);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.code, "id_conflict",
    String(bad[0].reason));
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_echo_answers"))[0].n, 1);
});

test("BA50-4 wrapped future clientAt does not poison revoke", async (t) => {
  const f = await fixture(t);
  // Fast-clock device opts in stamped +5 min (inside skew).
  await f.s.wrapped.consentSet(f.A,
    { sources: ["own_counts"], clientAt: iso(NOW + 5 * 60000) });
  // A stale replay from before that stamp still conflicts.
  await assert.rejects(f.s.wrapped.consentSet(f.A,
    { sources: [], clientAt: iso(NOW - 60000) }),
    code("id_conflict"));
  // Correct-clock revoke a minute later must win (revoke is
  // instant), not id_conflict for up to 5 minutes.
  f.setNow(NOW + 60000);
  const revoked = await f.s.wrapped.consentSet(f.A,
    { sources: [], clientAt: iso(NOW + 60000) });
  assert.equal(revoked.duplicate, false);
  assert.ok(revoked.consents.every((c) => !c.enabled));
  // Exact same-stamp replay/conflict rules unchanged.
  const dup = await f.s.wrapped.consentSet(f.A,
    { sources: [], clientAt: iso(NOW + 60000) });
  assert.equal(dup.duplicate, true);
  await assert.rejects(f.s.wrapped.consentSet(f.A,
    { sources: ["own_counts"], clientAt: iso(NOW + 60000) }),
    code("id_conflict"));
});

test("BA50-5 wrapped processing time, broken clock, principal", async (t) => {
  const f = await fixture(t);
  // Futurity judged at processing: clientAt +6 min at receipt
  // is +4 min (inside skew) after a 2-min resolve delay.
  const d = f.delayed(2 * 60000).wrapped;
  const set = await d.consentSet(null,
    { sources: ["polls_joined"], clientAt: iso(NOW + 6 * 60000) });
  assert.equal(set.duplicate, false);
  const [row] = await f.query(
    `SELECT updated_at FROM orbit_wrapped_consents
     WHERE account_id=$1 AND source='polls_joined'`, [f.a]);
  assert.equal(+new Date(row.updated_at), NOW + 2 * 60000);
  // Broken/absurd clock: set fails unavailable with no writes;
  // reads do not need a clock and still serve.
  const resolveA = async () => ({ accountId: f.a });
  for (const clock of [() => { throw new Error("boom"); },
      () => 1e20, () => NaN]) {
    const w = wrappedService(f.db, resolveA, clock);
    await assert.rejects(w.consentSet(null,
      { sources: [], clientAt: iso(NOW + 3600000) }),
      code("unavailable"));
    const got = await w.consentGet(null);
    assert.equal(got.consents.length, 3);
    assert.deepEqual(await w.consentedFriends(null),
      { friends: [] });
  }
  // Shapeless principal is sign_in, never a raw pg error.
  const shapeless = wrappedService(f.db, async () => ({}),
    () => f.getNow());
  await assert.rejects(shapeless.consentGet(null),
    code("sign_in"));
  await assert.rejects(shapeless.consentedFriends(null),
    code("sign_in"));
  await assert.rejects(shapeless.consentSet(null,
    { sources: [], clientAt: iso(NOW + 7200000) }),
    code("sign_in"));
});
