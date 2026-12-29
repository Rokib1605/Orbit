// B49-A adversarial on B48 union317: F55 pulse / F11
// history_jump / identity provider seams. Embedded PGlite +
// fixture provider only; flags off by default, 0/56 promoted,
// no production/push/device/two-phone claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { pulseService } from "../pulse.mjs";
import { delivery } from "../delivery.mjs";
import { provider } from "../../identity/provider.mjs";

const code = (c) => (e) => e.code === c;
// 2026-12-28 10:00 Asia/Dhaka.
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const iso = (ms) => new Date(ms).toISOString();
const env = (s) => Buffer.from(s).toString("base64url");
const pair = (x, y) => (x < y ? [x, y] : [y, x]);

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c] = [uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c].map((id) => [id, uuid()]));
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
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C] = await Promise.all([a, b, c].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  // Direct pulse service whose resolve() advances the shared
  // clock, simulating auth/lock delay receipt -> processing.
  const delayedPulse = (advanceMs, accountId = a) =>
    pulseService(db,
      async () => { now += advanceMs; return { accountId }; },
      () => now);
  return { db, s, a, b, c, dev, A, B, C, rows, query, issue,
    delayedPulse, setNow: (v) => { now = v; },
    getNow: () => now };
}

test("BA49-1 pulse is dated at processing, not receipt", async (t) => {
  const f = await fixture(t);
  await f.s.pulse.optInSet(f.A, { on: true });
  await f.s.pulse.optInSet(f.B, { on: true });
  await f.s.pulse.send(f.B, { clientId: uuid(), kind: "here" });
  // today received 23:59 Dhaka 28th, processed 00:01 29th:
  // must report the 29th with yesterday's received pulse gone,
  // never a stale 28th page served after midnight.
  f.setNow(Date.UTC(2026, 11, 28, 17, 59));
  const today = await f.delayedPulse(2 * 60000).today("x");
  assert.equal(today.date, "2026-12-29");
  assert.deepEqual(today.received, []);
  assert.equal(today.own, null);
  // Queued send stamped 23:59 28th, processed 00:01 29th:
  // id_conflict at processing, never back-dated into the 28th
  // slot after that day has ended.
  f.setNow(Date.UTC(2026, 11, 28, 17, 59));
  await assert.rejects(f.delayedPulse(2 * 60000).send("x",
    { clientId: uuid(), kind: "here",
      clientAt: iso(Date.UTC(2026, 11, 28, 17, 59)) }),
    code("id_conflict"));
  assert.equal(await f.rows("orbit_pulses"), 1); // only B's
  // Fresh send received 23:59, processed 00:01 counts to the
  // processing day (29th), not the receipt day.
  f.setNow(Date.UTC(2026, 11, 28, 17, 59));
  const sent = await f.delayedPulse(2 * 60000).send("x",
    { clientId: uuid(), kind: "busy_today" });
  assert.equal(sent.date, "2026-12-29");
});

test("BA49-2 pulse broken/absurd clock fails unavailable, no writes", async (t) => {
  const f = await fixture(t);
  const resolve = async () => ({ accountId: f.a });
  for (const clock of [() => 1e20, () => -1e20, () => NaN,
      () => { throw new Error("clock boom"); },
      () => Date.UTC(10000, 0, 1), () => Date.UTC(999, 0, 1)]) {
    const svc = pulseService(f.db, resolve, clock);
    await assert.rejects(svc.today("x"), code("unavailable"));
    await assert.rejects(svc.optInSet("x", { on: true }),
      code("unavailable"));
    await assert.rejects(svc.send("x",
      { clientId: uuid(), kind: "here" }), code("unavailable"));
  }
  assert.equal(await f.rows("orbit_pulse_optins"), 0);
  assert.equal(await f.rows("orbit_pulses"), 0);
});

test("BA49-3 flipping/shapeless principal cannot retarget pulse or jump", async (t) => {
  const f = await fixture(t);
  // B opted in, A not. A principal whose accountId flips A->B
  // after the lock read must still act as A (unavailable),
  // never mint B's pulse.
  await f.s.pulse.optInSet(f.B, { on: true });
  let reads = 0;
  const flipping = {};
  Object.defineProperty(flipping, "accountId",
    { enumerable: true, get: () => (++reads === 1 ? f.a : f.b) });
  const svc = pulseService(f.db, async () => flipping, () => NOW);
  await assert.rejects(svc.send("x",
    { clientId: uuid(), kind: "here" }), code("unavailable"));
  assert.equal(await f.rows("orbit_pulses"), 0);
  // Shapeless principal is a pinned refusal, not a raw pg error.
  const shapeless = pulseService(f.db, async () => ({}), () => NOW);
  await assert.rejects(shapeless.today("x"), code("sign_in"));
  await assert.rejects(shapeless.optInSet("x", { on: true }),
    code("sign_in"));

  // F11: A joined after seq3 (floor 3), B floor 0, device is
  // A's. accountId flipping A->B after the device check must
  // not widen the floor to B's and leak pre-join events.
  const room = uuid();
  await f.query(
    "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
    [room, f.b]);
  for (const [id, floor] of [[f.a, 3], [f.b, 0]])
    await f.query(
      `INSERT INTO orbit_members(room_id,account_id,joined_after)
       VALUES($1,$2,$3)`, [room, id, floor]);
  for (const label of ["one", "two", "three", "four"])
    await f.s.delivery.send(f.B, { room, rev: 1,
      clientId: uuid(), envelope: env(label) });
  let jumpReads = 0;
  const jumpPrincipal = { deviceId: f.dev.get(f.a) };
  Object.defineProperty(jumpPrincipal, "accountId",
    { enumerable: true,
      get: () => (++jumpReads <= 2 ? f.a : f.b) });
  const direct = delivery(f.db, async () => jumpPrincipal);
  const page = await direct.historyJump("x",
    { room, at: { seq: 1 } });
  assert.equal(page.floor, 3);
  assert.equal(page.resolvedSeq, 4);
  assert.deepEqual(page.events.map((e) => e.seq), [4]);
});

test("BA49-4 history_jump date does not oracle hidden events", async (t) => {
  const f = await fixture(t);
  const room = uuid();
  await f.query(
    "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
    [room, f.a]);
  for (const id of [f.a, f.b])
    await f.query(
      "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, id]);
  const events = [];
  for (const label of ["one", "two", "three"])
    events.push((await f.s.delivery.send(f.A, { room, rev: 1,
      clientId: uuid(), envelope: env(label) })).event);
  // seq2 compacted on the 27th (hidden stub, no timestamp in
  // sync/history); seq1 26th, seq3 28th, both visible.
  const at = [Date.UTC(2026, 11, 26, 4, 0),
    Date.UTC(2026, 11, 27, 4, 0), Date.UTC(2026, 11, 28, 4, 0)];
  for (const [i, ms] of at.entries())
    await f.query(
      "UPDATE orbit_events SET created_at=$1 WHERE room_id=$2 AND seq=$3",
      [new Date(ms), room, i + 1]);
  await f.query(
    "UPDATE orbit_events SET envelope=NULL WHERE room_id=$1 AND seq=2",
    [room]);
  // Date resolution anchors at the first VISIBLE event at or
  // after the date: jumping to the 27th must not resolve to
  // the hidden seq2 (that would pinpoint its Dhaka date,
  // which the stub deliberately withholds).
  const page = await f.s.delivery.historyJump(f.A,
    { room, at: { date: "2026-12-27" } });
  assert.equal(page.resolvedSeq, 3);
  assert.deepEqual(page.events.map((e) => e.seq), [3]);
  // Seq jump to the stub itself is unchanged (seq is already
  // known from sync continuity).
  const bySeq = await f.s.delivery.historyJump(f.A,
    { room, at: { seq: 2 } });
  assert.equal(bySeq.resolvedSeq, 2);
  assert.deepEqual(bySeq.events.map((e) => [e.seq, e.kind]),
    [[2, "hidden"], [3, "message"]]);
});

test("BA49-5 provider finish validates callback before exchange", async () => {
  const p = await provider(true, { ADDA_MODE: "lab" });
  const { url, proof } = await p.begin(
    "https://client.invalid/orbit/callback", "Rokib");
  const good = new URL(url);
  const pinned = (e) => e.message === "unavailable" &&
    e.message !== "getter boom";
  // Duplicate code/state, wrong state, error param, fragment
  // and unreadable url shapes are the pinned refusal, and
  // none of them burns the single-use code at the IdP.
  const dup = new URL(url);
  dup.searchParams.append("code", "second-code");
  await assert.rejects(p.finish(dup, proof), pinned);
  const dupState = new URL(url);
  dupState.searchParams.append("state", proof.state);
  await assert.rejects(p.finish(dupState, proof), pinned);
  const wrong = new URL(url);
  wrong.searchParams.set("state", "wrong-state");
  await assert.rejects(p.finish(wrong, proof), pinned);
  const err = new URL(url);
  err.searchParams.set("error", "access_denied");
  await assert.rejects(p.finish(err, proof), pinned);
  await assert.rejects(p.finish(new URL(url + "#frag"), proof),
    pinned);
  await assert.rejects(p.finish(
    { toString() { throw new Error("getter boom"); } }, proof),
    pinned);
  await assert.rejects(p.finish(null, proof), pinned);
  await assert.rejects(p.finish(42, proof), pinned);
  // The legitimate callback still succeeds afterwards: the
  // refusals above never reached the token exchange.
  const who = await p.finish(good, proof);
  assert.equal(who.subject, "Rokib");
  // A flipping toString is read once; the snapshot is used.
  const again = await p.begin(
    "https://client.invalid/orbit/callback", "Nila");
  let reads = 0;
  const flip = { toString: () =>
    (++reads === 1 ? again.url : "https://evil.example/steal") };
  const who2 = await p.finish(flip, again.proof);
  assert.equal(who2.subject, "Nila");
  assert.equal(reads, 1);
});
