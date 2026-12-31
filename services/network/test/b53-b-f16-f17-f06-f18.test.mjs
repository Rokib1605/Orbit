// B53-B F16 Digital Touch (pri15) + F17 Parallel Watching
// (pri16) + F06 Ghost (pri17) + F18 Secret Mutual Wishes
// (pri18); F03/F13 pri11/12 blocked design-only, skipped.
// Embedded PGlite only; no real-PG/device/push/two-phone,
// media-streaming or anonymity claim, 0/56 promoted.
// Ghost is disappearing, NOT anonymous: sender is known to
// recipients and server. Wishes reveal only on mutual
// same-kind match; mismatch is indistinguishable from
// absence and probing is cooldown-bound. All payloads /
// metadata server-readable plaintext until P01+P02 (+P05
// for watch sync beside calls); base64 is not encryption.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
const FLAGS = [
  ["f16_digital_touch", ["touch_opt_in_set", "touch_send",
    "touch_inbox", "touch_ack"]],
  ["f17_parallel_watching", ["watch_start", "watch_join",
    "watch_control", "watch_state", "watch_leave"]],
  ["p3_ghost", ["ghost_send", "ghost_list", "ghost_revoke"]],
  ["f18_mutual_wishes", ["wish_set", "wish_state",
    "wish_clear"]],
];
const ALL_OPS = FLAGS.flatMap(([, ops]) => ops);
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const b64 = (s) => Buffer.from(s).toString("base64url");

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
    for (const [x, y] of [pair(a, b), pair(a, c)])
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
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const rev = async (r) => (await query(
    "SELECT revision FROM orbit_rooms WHERE id=$1", [r]))[0].revision;
  return { db, s, a, b, c, d, A, B, C, D, room, direct, rows, issue,
    query, rev, setNow: (v) => { now = v; }, now: () => now };
}

test("flags: all four default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B)
  for (const [flag, ops] of FLAGS) {
    assert.equal(parseFlags(`${flag}:on`).get(flag), true);
    for (const mode of ["lab", "staging", "production"])
      for (const ack of [false, true]) {
        const fl = featureFlags("", mode, ack);
        assert.equal(fl.enabled(flag), false, mode);
        for (const op of ops)
          assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
      }
    for (const op of ops) {
      assert.equal(featureFlags(`${flag}:on`, "lab", false)
        .opEnabled(op), true, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", false)
        .opEnabled(op), false, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", true)
        .opEnabled(op), true, op);
      for (const mode of ["production", "unknown"])
        assert.equal(featureFlags(`${flag}:on`, mode, true)
          .opEnabled(op), false, `${mode} ${op}`);
    }
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "synthetic-secret",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const [flag] of FLAGS) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F16 touch: mutual opt-in + friends only, idempotent, inbox/ack, expiry, exact fields", async (t) => {
  const f = await fixture(t);
  const clientId = uuid();
  // Neither opted in: uniform unavailable, no row.
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "tap", intensity: 3, clientId }),
    code("unavailable"));
  assert.deepEqual(await f.s.digitalTouch.optInSet(f.A,
    { on: true }), { on: true });
  // Peer not opted in yet.
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "tap", intensity: 3, clientId }),
    code("unavailable"));
  await f.s.digitalTouch.optInSet(f.B, { on: true });
  await f.s.digitalTouch.optInSet(f.D, { on: true });
  // Non-friend (even opted in), self, bad kind/intensity.
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.d, kind: "tap", intensity: 3, clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.a, kind: "tap", intensity: 3, clientId: uuid() }),
    code("invalid_request"));
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "zap", intensity: 3, clientId: uuid() }),
    code("invalid_request"));
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "tap", intensity: 6, clientId: uuid() }),
    code("invalid_request"));
  const sent = await f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "pulse", intensity: 4, clientId });
  assert.equal(sent.duplicate, false);
  assert.equal(Date.parse(sent.expiresAt), NOW + 5 * 60000);
  const replay = await f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "pulse", intensity: 4, clientId });
  assert.deepEqual(replay, { ...sent, duplicate: true });
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "tap", intensity: 4, clientId }),
    code("id_conflict"));
  // Inbox only for recipient; ack only recipient, idempotent.
  assert.deepEqual((await f.s.digitalTouch.inbox(f.A)).touches, []);
  const inbox = await f.s.digitalTouch.inbox(f.B);
  assert.equal(inbox.touches.length, 1);
  assert.equal(inbox.touches[0].from, f.a);
  assert.equal(inbox.touches[0].kind, "pulse");
  await assert.rejects(f.s.digitalTouch.ack(f.A,
    { id: sent.id }), code("unavailable"));
  assert.deepEqual(await f.s.digitalTouch.ack(f.B,
    { id: sent.id }), { id: sent.id, acked: true });
  assert.deepEqual(await f.s.digitalTouch.ack(f.B,
    { id: sent.id }), { id: sent.id, acked: true });
  assert.deepEqual((await f.s.digitalTouch.inbox(f.B)).touches, []);
  // Opt-out stops new touches; exact-field + getter flip.
  await f.s.digitalTouch.optInSet(f.B, { on: false });
  await assert.rejects(f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "tap", intensity: 1, clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(f.s.digitalTouch.optInSet(f.A,
    { on: true, extra: 1 }), code("invalid_request"));
  let reads = 0;
  const evil = { get on() { return ++reads === 1; } };
  assert.deepEqual(await f.s.digitalTouch.optInSet(f.C, evil),
    { on: true });
  // Expiry: unacked touch past TTL leaves inbox.
  await f.s.digitalTouch.optInSet(f.B, { on: true });
  await f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "wave", intensity: 2, clientId: uuid() });
  f.setNow(NOW + 5 * 60000 + 1);
  assert.deepEqual((await f.s.digitalTouch.inbox(f.B)).touches, []);
});

test("F17 watch: host start/join/control versioned, member-only, leave/end, expiry, no media claim shape", async (t) => {
  const f = await fixture(t);
  const rev = await f.rev(f.room);
  assert.deepEqual(await f.s.parallelWatch.state(f.A,
    { room: f.room }),
    { room: f.room, session: null, host: null, mediaRef: null,
      playing: false, positionMs: 0, ratePermille: 1000,
      version: 0, participants: [], expiresAt: null,
      updatedAt: null });
  await assert.rejects(f.s.parallelWatch.state(f.D,
    { room: f.room }), code("unavailable"));
  await assert.rejects(f.s.parallelWatch.start(f.A,
    { room: f.room, rev: rev + 1, clientId: uuid(),
      mediaRef: "movie-night-1" }), code("roster_changed"));
  await assert.rejects(f.s.parallelWatch.start(f.A,
    { room: f.room, rev, clientId: uuid(),
      mediaRef: "bad\u202eref" }), code("invalid_request"));
  const clientId = uuid();
  const started = await f.s.parallelWatch.start(f.A,
    { room: f.room, rev, clientId, mediaRef: "movie-night-1" });
  assert.equal(started.host, f.a);
  assert.equal(started.version, 1);
  assert.deepEqual(started.participants, [f.a]);
  assert.equal(Date.parse(started.expiresAt), NOW + 4 * 3600000);
  const replay = await f.s.parallelWatch.start(f.A,
    { room: f.room, rev, clientId, mediaRef: "movie-night-1" });
  assert.equal(replay.session, started.session);
  assert.equal(replay.duplicate, true);
  // Second distinct start while live conflicts.
  await assert.rejects(f.s.parallelWatch.start(f.B,
    { room: f.room, rev, clientId: uuid(), mediaRef: "other" }),
    code("id_conflict"));
  const joined = await f.s.parallelWatch.join(f.B,
    { room: f.room });
  assert.deepEqual(joined.participants.sort(), [f.a, f.b].sort());
  // Only host controls; version guard.
  await assert.rejects(f.s.parallelWatch.control(f.B,
    { room: f.room, playing: true, positionMs: 1000,
      ratePermille: 1000, expectedVersion: 1 }),
    code("unavailable"));
  await assert.rejects(f.s.parallelWatch.control(f.A,
    { room: f.room, playing: true, positionMs: 1000,
      ratePermille: 1000, expectedVersion: 9 }),
    code("id_conflict"));
  const controlled = await f.s.parallelWatch.control(f.A,
    { room: f.room, playing: true, positionMs: 61000,
      ratePermille: 1250, expectedVersion: 1 });
  assert.equal(controlled.version, 2);
  assert.equal(controlled.playing, true);
  assert.equal(controlled.positionMs, 61000);
  // Member non-participant can read state; leave is idempotent-ish.
  assert.equal((await f.s.parallelWatch.state(f.C,
    { room: f.room })).session, started.session);
  assert.deepEqual(await f.s.parallelWatch.leave(f.B,
    { room: f.room }), { room: f.room, left: true, ended: false });
  assert.deepEqual(await f.s.parallelWatch.leave(f.B,
    { room: f.room }), { room: f.room, left: false, ended: false });
  // Host leave ends for everyone.
  assert.deepEqual(await f.s.parallelWatch.leave(f.A,
    { room: f.room }), { room: f.room, left: true, ended: true });
  assert.equal((await f.s.parallelWatch.state(f.A,
    { room: f.room })).session, null);
  await assert.rejects(f.s.parallelWatch.join(f.B,
    { room: f.room }), code("unavailable"));
});

test("F06 ghost: sender known (not anonymous), member/rev-bound, revoke + expiry erase envelope", async (t) => {
  const f = await fixture(t);
  const rev = await f.rev(f.room);
  const clientId = uuid();
  const env = b64("synthetic ghost text");
  await assert.rejects(f.s.ghost.send(f.D,
    { room: f.room, rev, clientId: uuid(), envelope: env,
      ttlSeconds: 60 }), code("unavailable"));
  await assert.rejects(f.s.ghost.send(f.A,
    { room: f.room, rev: rev + 1, clientId: uuid(),
      envelope: env, ttlSeconds: 60 }), code("roster_changed"));
  await assert.rejects(f.s.ghost.send(f.A,
    { room: f.room, rev, clientId: uuid(), envelope: env,
      ttlSeconds: 5 }), code("invalid_request"));
  await assert.rejects(f.s.ghost.send(f.A,
    { room: f.room, rev, clientId: uuid(),
      envelope: "not canonical!!", ttlSeconds: 60 }),
    code("invalid_request"));
  const sent = await f.s.ghost.send(f.A,
    { room: f.room, rev, clientId, envelope: env,
      ttlSeconds: 60 });
  assert.equal(sent.duplicate, false);
  assert.equal(Date.parse(sent.expiresAt), NOW + 60000);
  const replay = await f.s.ghost.send(f.A,
    { room: f.room, rev, clientId, envelope: env,
      ttlSeconds: 60 });
  assert.deepEqual(replay, { ...sent, duplicate: true });
  await assert.rejects(f.s.ghost.send(f.A,
    { room: f.room, rev, clientId, envelope: b64("other"),
      ttlSeconds: 60 }), code("id_conflict"));
  const list = await f.s.ghost.list(f.B, { room: f.room });
  assert.equal(list.messages.length, 1);
  assert.equal(list.messages[0].sender, f.a); // NOT anonymous
  assert.equal(list.messages[0].envelope, env);
  await assert.rejects(f.s.ghost.list(f.D, { room: f.room }),
    code("unavailable"));
  // Only sender revokes; revoke nulls envelope at rest.
  await assert.rejects(f.s.ghost.revoke(f.B, { id: sent.id }),
    code("unavailable"));
  assert.deepEqual(await f.s.ghost.revoke(f.A, { id: sent.id }),
    { id: sent.id, revoked: true });
  assert.deepEqual(await f.s.ghost.revoke(f.A, { id: sent.id }),
    { id: sent.id, revoked: false });
  assert.equal((await f.query(
    "SELECT envelope FROM orbit_ghost_messages WHERE id=$1",
    [sent.id]))[0].envelope, null);
  assert.deepEqual((await f.s.ghost.list(f.B,
    { room: f.room })).messages, []);
  // Expiry: list hides, cleanup nulls envelope.
  const sent2 = await f.s.ghost.send(f.B,
    { room: f.room, rev, clientId: uuid(), envelope: env,
      ttlSeconds: 10 });
  f.setNow(NOW + 11000);
  assert.deepEqual((await f.s.ghost.list(f.A,
    { room: f.room })).messages, []);
  const counts = await databaseCleanup(f.db, () => f.now())
    .runOnce();
  assert.equal(counts.ghostExpired, 1);
  assert.equal((await f.query(
    "SELECT envelope,state FROM orbit_ghost_messages WHERE id=$1",
    [sent2.id]))[0].envelope, null);
});

test("F18 wishes: mutual same-kind reveal only, mismatch=absence, probing cooldown, clear/expiry", async (t) => {
  const f = await fixture(t);
  // Non-friend / self / bad kind.
  await assert.rejects(f.s.mutualWishes.set(f.A,
    { to: f.d, wish: "meet", clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(f.s.mutualWishes.set(f.A,
    { to: f.a, wish: "meet", clientId: uuid() }),
    code("invalid_request"));
  await assert.rejects(f.s.mutualWishes.set(f.A,
    { to: f.b, wish: "marry", clientId: uuid() }),
    code("invalid_request"));
  assert.deepEqual(await f.s.mutualWishes.state(f.A, { to: f.b }),
    { to: f.b, myWish: null, revealed: false, wish: null });
  const clientId = uuid();
  const setA = await f.s.mutualWishes.set(f.A,
    { to: f.b, wish: "meet", clientId });
  assert.deepEqual(setA, { to: f.b, myWish: "meet",
    revealed: false, wish: null, duplicate: false });
  // Peer sees nothing of A's wish (absence shape).
  assert.deepEqual(await f.s.mutualWishes.state(f.B, { to: f.a }),
    { to: f.a, myWish: null, revealed: false, wish: null });
  // Replay idempotent; change while locked = id_conflict
  // (probing guard), even with a fresh clientId.
  assert.equal((await f.s.mutualWishes.set(f.A,
    { to: f.b, wish: "meet", clientId })).duplicate, true);
  await assert.rejects(f.s.mutualWishes.set(f.A,
    { to: f.b, wish: "call", clientId: uuid() }),
    code("id_conflict"));
  // Mismatched peer wish: both still unrevealed, no oracle.
  await f.s.mutualWishes.set(f.B,
    { to: f.a, wish: "play", clientId: uuid() });
  assert.deepEqual(await f.s.mutualWishes.state(f.A, { to: f.b }),
    { to: f.b, myWish: "meet", revealed: false, wish: null });
  assert.deepEqual(await f.s.mutualWishes.state(f.B, { to: f.a }),
    { to: f.a, myWish: "play", revealed: false, wish: null });
  // Clear does not unlock probing: cooldown from set time.
  assert.deepEqual(await f.s.mutualWishes.clear(f.B, { to: f.a }),
    { to: f.a, cleared: true });
  await assert.rejects(f.s.mutualWishes.set(f.B,
    { to: f.a, wish: "meet", clientId: uuid() }),
    code("id_conflict"));
  assert.deepEqual(await f.s.mutualWishes.clear(f.B, { to: f.a }),
    { to: f.a, cleared: false });
  // After 7-day cooldown B can set the matching wish: reveal.
  f.setNow(NOW + 7 * 86400_000 + 1);
  const [A2, B2] = await Promise.all([f.issue(f.a), f.issue(f.b)]);
  const setB = await f.s.mutualWishes.set(B2,
    { to: f.a, wish: "meet", clientId: uuid() });
  assert.deepEqual(setB, { to: f.a, myWish: "meet",
    revealed: true, wish: "meet", duplicate: false });
  assert.deepEqual(await f.s.mutualWishes.state(A2, { to: f.b }),
    { to: f.b, myWish: "meet", revealed: true, wish: "meet" });
  // One side clears: reveal ends for both.
  await f.s.mutualWishes.clear(A2, { to: f.b });
  assert.deepEqual(await f.s.mutualWishes.state(B2, { to: f.a }),
    { to: f.a, myWish: "meet", revealed: false, wish: null });
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ALL_OPS) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  for (const table of ["orbit_touch_optins", "orbit_touches",
      "orbit_watch_sessions", "orbit_ghost_messages",
      "orbit_mutual_wishes"])
    assert.equal(await f.rows(table), 0, table);
  const on = rpc(f.s, featureFlags(
    "f16_digital_touch:on,f17_parallel_watching:on," +
    "p3_ghost:on,f18_mutual_wishes:on", "lab", false));
  const rev = await f.rev(f.room);
  for (const [op, data] of [
    ["touch_opt_in_set", { on: true }],
    ["watch_start", { room: f.room, rev, clientId: uuid(),
      mediaRef: "synthetic-1" }],
    ["ghost_send", { room: f.room, rev, clientId: uuid(),
      envelope: b64("hi"), ttlSeconds: 30 }],
    ["wish_set", { to: f.b, wish: "talk", clientId: uuid() }],
  ]) {
    const r = await on(f.A, { version: 1, op, data });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.equal(preview.categories.digitalTouches, 1);
  assert.equal(preview.categories.watchSessions, 1);
  assert.equal(preview.categories.ghostMessages, 1);
  assert.equal(preview.categories.mutualWishes, 1);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  for (const k of ["digitalTouches", "watchSessions",
      "ghostMessages", "mutualWishes"])
    assert.equal(deletion.wouldDelete[k], 1, k);
  // Cleanup: ghost expires (envelope nulled), watch ends at
  // 4 h, wishes expire at 30 d, touches deleted at TTL.
  await f.s.digitalTouch.optInSet(f.B, { on: true });
  await f.s.digitalTouch.send(f.A,
    { to: f.b, kind: "tap", intensity: 1, clientId: uuid() });
  f.setNow(NOW + 31000);
  let counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.ghostExpired, 1);
  f.setNow(NOW + 4 * 3600000 + 1);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.watchExpired, 1);
  assert.equal(counts.touchesExpired, 1);
  // Backdate terminal/expiry stamps (cleanup refuses a JS
  // clock ahead of the DB clock; teleport parity).
  await f.query("UPDATE orbit_ghost_messages SET terminal_at=$1",
    [new Date(NOW - 31 * 86400_000)]);
  await f.query("UPDATE orbit_watch_sessions SET terminal_at=$1",
    [new Date(NOW - 31 * 86400_000)]);
  await f.query(
    `UPDATE orbit_mutual_wishes SET created_at=$1,
       cooldown_until=$2, expires_at=$3`,
    [new Date(NOW - 31 * 86400_000),
     new Date(NOW - 24 * 86400_000), new Date(NOW - 1000)]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.wishesExpired, 1);
  assert.equal(counts.ghostReaped, 1);
  assert.equal(counts.watchReaped, 1);
});
