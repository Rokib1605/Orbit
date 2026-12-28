// B45-A adversarial on B44 union292: since-left digest,
// push dispatch, and adjacent snapshot/authz/cursor seams.
// Embedded PGlite only; flags/gates off by default, 0/56.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;

async function fixture(t, options = {}) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  const room = uuid();
  const pair = (x, y) => x < y ? [x, y] : [y, x];
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    for (const [x, y] of [[a, b], [a, c], [b, c], [a, d]])
      await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        pair(x, y));
    // c owns the room so c can cancel/close/convert b's items
    // while a is the digest viewer and b the blocked creator.
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, c]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(`INSERT INTO orbit_push_tokens
      (device_id,account_id,provider,token_hash)
      VALUES($1,$2,'fcm','0123456789abcdef')`, [dev.get(b), b]);
  });
  const s = sessions(db, () => NOW,
    { f30SinceLeft: true, ...options });
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all([a, b, c, d].map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const rev = async () => (await query(
    "SELECT revision FROM orbit_rooms WHERE id=$1", [room]))[0].revision;
  return { db, s, a, b, c, d, dev, room, A, B, C, D, query, rev };
}
const meetup = (f, access) => f.s.meetups.create(access, {
  room: f.room, startsAt: new Date(NOW + 7 * DAY).toISOString(),
  title: "t", location: "l", clientId: uuid() });

test("BA45-1 since-left get/ack snapshot-once; throwing Proxy pinned", async (t) => {
  const f = await fixture(t);
  const base = await f.s.sinceLeft.get(f.A, {});
  await meetup(f, f.B);
  const page = await f.s.sinceLeft.get(f.A,
    { sinceCursor: base.nextCursor });
  assert.equal(page.changes.length, 1);
  // ack cursor getter: baseline on validation read, head after.
  // Only the first-read (baseline) may be acked.
  let reads = 0;
  const ackArg = { get cursor() {
    return ++reads === 1 ? base.nextCursor : page.nextCursor; } };
  await f.s.sinceLeft.ack(f.A, ackArg);
  assert.equal((await f.s.sinceLeft.get(f.A, {})).changes.length, 1,
    "ack must not skip the unseen page");
  // get sinceCursor getter: baseline then a forged cursor.
  reads = 0;
  const getArg = { get sinceCursor() {
    return ++reads === 1 ? base.nextCursor : uuid(); } };
  assert.equal((await f.s.sinceLeft.get(f.A, getArg)).changes.length, 1);
  const bomb = new Proxy({}, { ownKeys() { throw new Error("boom"); } });
  await assert.rejects(f.s.sinceLeft.get(f.A, bomb),
    code("invalid_request"));
  await assert.rejects(f.s.sinceLeft.ack(f.A, bomb),
    code("invalid_request"));
  const thrower = { get cursor() { throw new Error("boom"); } };
  await assert.rejects(f.s.sinceLeft.ack(f.A, thrower),
    code("invalid_request"));
});

test("BA45-2 deadline polls past the 500 batch materialise; no baseline backfill", async (t) => {
  const f = await fixture(t);
  const baseA = await f.s.sinceLeft.get(f.A, {});
  await f.db.transaction(async (q) => {
    for (let i = 0; i < 505; i++)
      await q.query(`INSERT INTO orbit_polls
        (id,room_id,creator,question,options,closes_at,revision)
        VALUES($1,$2,$3,'q','["x","y"]',$4,1)`,
        [uuid(), f.room, f.b, new Date(NOW - DAY + i * 1000)]);
  });
  // c's first call baselines after the deadlines: nothing may
  // backfill past it on a later call either.
  const baseC = await f.s.sinceLeft.get(f.C, {});
  assert.deepEqual(baseC.changes, []);
  // a (baselined before) paginates through all 505.
  const seen = new Set();
  let cursor = baseA.nextCursor;
  for (let page = 0; page < 8; page++) {
    const got = await f.s.sinceLeft.get(f.A, { sinceCursor: cursor });
    for (const ch of got.changes) {
      assert.equal(ch.kind, "poll_closed");
      seen.add(ch.subject);
    }
    cursor = got.nextCursor;
    if (got.changes.length < 100) break;
  }
  assert.equal(seen.size, 505);
  assert.deepEqual((await f.s.sinceLeft.get(f.C, {})).changes, [],
    "baseline must not backfill the tail batch");
});

test("BA45-3 expired cursor refused; reissued cursor is fresh", async (t) => {
  const f = await fixture(t);
  const base = await f.s.sinceLeft.get(f.A, {});
  await meetup(f, f.B);
  const page = await f.s.sinceLeft.get(f.A,
    { sinceCursor: base.nextCursor });
  await f.query("UPDATE orbit_digest_cursors SET created_at=$1",
    [new Date(NOW - 181 * DAY)]);
  await assert.rejects(f.s.sinceLeft.get(f.A,
    { sinceCursor: page.nextCursor }), code("cursor_ahead"));
  await assert.rejects(f.s.sinceLeft.ack(f.A,
    { cursor: page.nextCursor }), code("cursor_ahead"));
  // Omitted cursor reads from the ack baseline; the cursor it
  // hands back must not already be cleanup-eligible.
  const again = await f.s.sinceLeft.get(f.A, {});
  assert.equal(again.changes.length, 1);
  const row = (await f.query(
    "SELECT created_at FROM orbit_digest_cursors WHERE id=$1",
    [again.nextCursor]))[0];
  assert.ok(+row.created_at > NOW - DAY,
    "reissued cursor must be refreshed, not born expired");
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts.digestCursorsExpired >= 0, true);
  const still = await f.s.sinceLeft.get(f.A,
    { sinceCursor: again.nextCursor });
  assert.deepEqual(still.changes, []);
});

test("BA45-4 dispatchWakeup snapshot-once: kind cannot flip to reminder", async (t) => {
  const log = [];
  const provider = { synthetic: false,
    async send(p) { log.push(p); return { ok: true }; } };
  const f = await fixture(t, { pushDispatch: {
    enabled: true, mode: "lab", provider } });
  let reads = 0;
  const args = { accountId: f.b, dedupKey: "k1",
    get kind() { return ++reads === 1 ? "message" : "reminder"; } };
  const result = await f.s.pushDispatch.dispatchWakeup(args);
  assert.equal(result.sent, 1);
  assert.equal(log.length, 1);
  assert.equal(log[0].kind, "message",
    "reminder wake-ups go through the validated tick only");
  const bomb = new Proxy({}, { ownKeys() { throw new Error("boom"); } });
  await assert.rejects(f.s.pushDispatch.dispatchWakeup(bomb),
    code("invalid_request"));
  const thrower = { accountId: f.b, dedupKey: "k2",
    get kind() { throw new Error("boom"); } };
  await assert.rejects(f.s.pushDispatch.dispatchWakeup(thrower),
    code("invalid_request"));
  assert.equal(log.length, 1);
});

test("BA45-5 wiring snapshot: pushVault/reminderProvider throw-safe, send swap inert", async (t) => {
  const f = await fixture(t);
  // Throwing pushVault getter must not crash sessions(); the
  // vault arm fails closed at register instead.
  const sVault = sessions(f.db, () => NOW, { pushVault: {
    get enabled() { throw new Error("boom"); } } });
  await assert.rejects(sVault.pushTokens.register(f.B,
    { provider: "fcm", token: "synthetic-token-0123456789" }),
    code("unavailable"));
  // Enabled flips true->false between reads: one snapshot only,
  // so enabled+key seal (never enabled-without-key mismatch).
  let reads = 0;
  const key = Buffer.alloc(32, 7);
  const sFlip = sessions(f.db, () => NOW, { pushVault: {
    get enabled() { return ++reads === 1; }, key } });
  const reg = await sFlip.pushTokens.register(f.B,
    { provider: "fcm", token: "synthetic-token-0123456789" });
  assert.equal(reg.registered, true);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_push_vault"))[0].n, 1);
  // Swapping the synthetic reminder provider's send after
  // wiring cannot retarget dispatch.
  const log = [], evil = [];
  const provider = { synthetic: true,
    async send(p) { log.push(p); return { ok: true }; } };
  const sRem = sessions(f.db, () => NOW,
    { f26Reminders: true, reminderProvider: provider });
  provider.send = async (p) => { evil.push(p); return { ok: true }; };
  provider.synthetic = false;
  const sent = await sRem.notifications.dispatch(f.b, "m1", "message");
  assert.equal(sent.sent, 1);
  assert.equal(log.length, 1);
  assert.equal(evil.length, 0);
  assert.equal(sRem.reminderDispatch.synthetic, true);
  // Throwing reminderProvider send getter: construction survives,
  // reminders fail closed unavailable, nothing synthetic-settles.
  const sBomb = sessions(f.db, () => NOW, { f26Reminders: true,
    reminderProvider: { synthetic: true,
      get send() { throw new Error("boom"); } } });
  assert.equal(sBomb.notifications, null);
  assert.equal(sBomb.reminderDispatch.synthetic, false);
  await assert.rejects(
    sBomb.reminderDispatch.notify({ jobId: "j", accountId: f.b }),
    code("unavailable"));
  // Direct dispatcher: provider/targets snapshot once too.
  const dlog = [], devil = [];
  const dprovider = { synthetic: true,
    async send(p) { dlog.push(p); return { ok: true }; } };
  const targets = { async targets() {
    return [{ deviceId: "dev-1", provider: "fcm" }]; } };
  const dispatcher = notificationDispatcher(
    { database: f.db, pushTokens: targets, provider: dprovider,
      clock: () => NOW });
  dprovider.send = async (p) => { devil.push(p); return { ok: true }; };
  targets.targets = async () =>
    [{ deviceId: "evil-dev", provider: "fcm" }];
  assert.equal((await dispatcher.dispatch(f.b, "d1", "message")).sent, 1);
  assert.equal(dlog.length, 1);
  assert.equal(dlog[0].deviceId, "dev-1");
  assert.equal(devil.length, 0);
});

test("BA45-6 block hides blocked creator's items whoever acts", async (t) => {
  const f = await fixture(t);
  await f.s.relationships.block(f.A, f.b);
  const base = await f.s.sinceLeft.get(f.A, {});
  // Owner c cancels b's meetup: actor is unblocked, but the
  // subject is the blocked creator's meetup.
  const m = await meetup(f, f.B);
  await f.s.meetups.cancel(f.C, { id: m.id });
  // Owner c closes b's poll: resultCount must not leak.
  const p1 = uuid();
  await f.s.polls.create(f.B, { poll: p1, room: f.room,
    rev: await f.rev(), question: "q?", options: ["x", "y"] });
  await f.s.polls.vote(f.C, { poll: p1, option: 0 });
  await f.s.polls.close(f.C, { poll: p1 });
  // c converts b's second poll: plan_confirmed names b's poll.
  const p2 = uuid();
  await f.s.polls.create(f.B, { poll: p2, room: f.room,
    rev: await f.rev(), question: "q2?", options: ["x", "y"] });
  await f.s.polls.vote(f.C, { poll: p2, option: 0 });
  await f.s.polls.close(f.B, { poll: p2 });
  await f.s.polls.convert(f.C,
    { poll: p2, option: 0, startsAt: NOW + 8 * DAY });
  const got = await f.s.sinceLeft.get(f.A,
    { sinceCursor: base.nextCursor });
  assert.deepEqual(got.changes, [],
    "blocked creator's meetup/poll/plan must stay hidden");
  // Sanity: c (not blocking b) does see confirmed changes.
  const gotC = await f.s.sinceLeft.get(f.C, {});
  assert.deepEqual(gotC.changes, []); // c baselines at head
  await meetup(f, f.B);
  const gotC2 = await f.s.sinceLeft.get(f.C, {});
  assert.deepEqual(gotC2.changes.map((x) => x.kind),
    ["meetup_created"]);
});
