// B52-B F02 Invisible Call (f02_invisible_call, migration
// 053) + F08 Teleport (f08_teleport, migration 054).
// Embedded PGlite only; no real-PG/device/push/two-phone or
// media claim, 0/56 promoted. Queue pri 13/14 (F03/F13 pri
// 11/12 are blocked design-only). F02: durable own pref
// {invisible, joinMuted}; while invisible and in a live
// call, room presence hides online+typing from other
// members (call peer still knows via the call itself; no
// caller-identity hiding, no recording). F08: durable
// one-time device handover for a live call -- hashed token,
// 60 s expiry, target-device claim moves the call device
// binding and clears the signal queue; source device loses
// the call. Signalling only: no WebRTC media/TURN claim.
// Prefs/handover metadata are server-readable plaintext
// until P01+P05.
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
const F02_OPS = ["invisible_call_set", "invisible_call_get"];
const F08_OPS = ["teleport_offer", "teleport_pending",
  "teleport_claim", "teleport_cancel"];
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const iso = (ms) => new Date(ms).toISOString();

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c] = [uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c].map((id) => [id, uuid()]));
  const dev2 = uuid(); // a's second device
  const room = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [dev2, a]);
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
  });
  const s = sessions(db, () => now);
  const issue = async (id, deviceId = dev.get(id)) => (await s.issue(
    { issuer: "test", subject: id, deviceId })).access;
  const [A, B, C, A2] = await Promise.all(
    [issue(a), issue(b), issue(c), issue(a, dev2)]);
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, A, B, C, A2, dev, dev2, room, rows,
    query, setNow: (v) => { now = v; }, now: () => now };
}

test("flags: f02_invisible_call + f08_teleport default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B)
  for (const [flag, ops] of [["f02_invisible_call", F02_OPS],
      ["f08_teleport", F08_OPS]]) {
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
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const flag of ["f02_invisible_call", "f08_teleport"]) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F02 pref: default, monotonic set/replay/conflict, exact fields, own-account only", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.s.invisibleCall.get(f.A),
    { invisible: false, joinMuted: true, version: 0,
      clientAt: null });
  const set1 = await f.s.invisibleCall.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW) });
  assert.deepEqual(set1, { invisible: true, joinMuted: true,
    version: 1, clientAt: iso(NOW) });
  // Idempotent replay, no version bump; same stamp new value
  // and stale stamp both conflict; future >5min invalid.
  assert.deepEqual(await f.s.invisibleCall.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW) }),
    set1);
  await assert.rejects(f.s.invisibleCall.set(f.A,
    { invisible: false, joinMuted: true, clientAt: iso(NOW) }),
    code("id_conflict"));
  await assert.rejects(f.s.invisibleCall.set(f.A,
    { invisible: false, joinMuted: false,
      clientAt: iso(NOW - 1000) }), code("id_conflict"));
  await assert.rejects(f.s.invisibleCall.set(f.A,
    { invisible: false, joinMuted: false,
      clientAt: iso(NOW + 6 * 60000) }), code("invalid_request"));
  // Second device sees the same durable pref; peer does not.
  assert.deepEqual(await f.s.invisibleCall.get(f.A2), set1);
  assert.equal((await f.s.invisibleCall.get(f.B)).invisible,
    false);
  // Exact fields / types / getter-flip snapshot.
  await assert.rejects(f.s.invisibleCall.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW + 1),
      extra: 1 }), code("invalid_request"));
  await assert.rejects(f.s.invisibleCall.set(f.A,
    { invisible: "yes", joinMuted: true,
      clientAt: iso(NOW + 1) }), code("invalid_request"));
  let reads = 0;
  const evil = { joinMuted: false, clientAt: iso(NOW + 2000),
    get invisible() { return ++reads === 1 ? false : true; } };
  const set2 = await f.s.invisibleCall.set(f.A, evil);
  assert.equal(set2.invisible, false);
  assert.equal(set2.version, 2);
});

test("F02 presence: invisible + in live call hides online/typing from others, not self, not when idle or visible", async (t) => {
  const f = await fixture(t);
  await f.s.invisibleCall.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW) });
  await f.s.presence.setPresence(f.A, { visible: true });
  await f.s.presence.setTyping(f.A, { room: f.room });
  // Idle: invisible pref alone does not hide presence.
  let state = await f.s.presence.roomState(f.B, { room: f.room });
  assert.ok(state.online.includes(f.a));
  assert.ok(state.typing.includes(f.a));
  // In a live call with B: C sees neither online nor typing
  // for A; A still sees itself online.
  const call = await f.s.calls.invite(f.A, { callee: f.b });
  state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(!state.online.includes(f.a), JSON.stringify(state));
  assert.ok(!state.typing.includes(f.a));
  state = await f.s.presence.roomState(f.A, { room: f.room });
  assert.ok(state.online.includes(f.a));
  // Call ends: presence visible again.
  await f.s.calls.cancel(f.A, { id: call.id });
  state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(state.online.includes(f.a));
  // Visible pref: in-call presence shows.
  await f.s.invisibleCall.set(f.A,
    { invisible: false, joinMuted: true,
      clientAt: iso(NOW + 1000) });
  const call2 = await f.s.calls.invite(f.A, { callee: f.b });
  state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(state.online.includes(f.a));
  await f.s.calls.cancel(f.A, { id: call2.id });
});

test("F08 teleport: offer/pending/claim moves binding, source loses call, queue cleared, replay + wrong token/device refused", async (t) => {
  const f = await fixture(t);
  const call = await f.s.calls.invite(f.A, { callee: f.b });
  await f.s.calls.accept(f.B, { id: call.id });
  await f.s.calls.signal(f.A,
    { id: call.id, kind: "offer", payload: "b2ZmZXI" });
  const clientId = uuid();
  const offer = await f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev2, clientId });
  assert.equal(offer.duplicate, false);
  assert.match(offer.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Date.parse(offer.expiresAt), NOW + 60000);
  // Token is hashed at rest, never stored raw.
  const stored = await f.query(
    "SELECT token_hash FROM orbit_teleport_handovers");
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].token_hash, offer.token);
  // Replay same clientId: same handover, token not re-issued.
  const replay = await f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev2, clientId });
  assert.equal(replay.handover, offer.handover);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.token, null);
  await assert.rejects(f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev.get(f.b), clientId }),
    code("id_conflict"));
  // Pending visible only to the target device of the account.
  assert.equal((await f.s.teleport.pending(f.A2)).handovers.length, 1);
  assert.equal((await f.s.teleport.pending(f.A)).handovers.length, 0);
  assert.equal((await f.s.teleport.pending(f.B)).handovers.length, 0);
  // Wrong token / wrong device (source) / peer all unavailable.
  await assert.rejects(f.s.teleport.claim(f.A2,
    { handover: offer.handover, token: "A".repeat(43) }),
    code("unavailable"));
  await assert.rejects(f.s.teleport.claim(f.A,
    { handover: offer.handover, token: offer.token }),
    code("unavailable"));
  await assert.rejects(f.s.teleport.claim(f.B,
    { handover: offer.handover, token: offer.token }),
    code("unavailable"));
  const claimed = await f.s.teleport.claim(f.A2,
    { handover: offer.handover, token: offer.token });
  assert.deepEqual(claimed, { handover: offer.handover,
    call: call.id, state: "claimed", duplicate: false });
  // Source device lost the call; target device owns it and
  // the pre-move signal queue was cleared for renegotiation.
  await assert.rejects(f.s.calls.state(f.A, { id: call.id }),
    code("unavailable"));
  assert.equal((await f.s.calls.state(f.A2, { id: call.id })).id,
    call.id);
  const poll = await f.s.calls.signalPoll(f.B,
    { id: call.id, after: 0 });
  assert.deepEqual(poll.signals, []);
  // Claim replay by same target+token is duplicate, not error.
  assert.equal((await f.s.teleport.claim(f.A2,
    { handover: offer.handover, token: offer.token })).duplicate,
    true);
  await f.s.calls.hangup(f.A2, { id: call.id });
});

test("F08 guards: no live call, peer/unknown target, self-target, cancel, expiry, supersede", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.s.teleport.offer(f.A,
    { call: uuid(), targetDevice: f.dev2, clientId: uuid() }),
    code("unavailable"));
  const call = await f.s.calls.invite(f.A, { callee: f.b });
  // Callee before accept has no bound device to move.
  await assert.rejects(f.s.teleport.offer(f.B,
    { call: call.id, targetDevice: f.dev2, clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev.get(f.a),
      clientId: uuid() }), code("invalid_request"));
  await assert.rejects(f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev.get(f.b),
      clientId: uuid() }), code("unavailable"));
  await assert.rejects(f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: uuid(), clientId: uuid() }),
    code("unavailable"));
  const o1 = await f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev2, clientId: uuid() });
  // A fresh offer supersedes the pending one.
  const o2 = await f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev2, clientId: uuid() });
  await assert.rejects(f.s.teleport.claim(f.A2,
    { handover: o1.handover, token: o1.token }),
    code("unavailable"));
  // Cancel is account-level + idempotent; peer cannot cancel.
  await assert.rejects(f.s.teleport.cancel(f.B,
    { handover: o2.handover }), code("unavailable"));
  assert.deepEqual(await f.s.teleport.cancel(f.A,
    { handover: o2.handover }),
    { handover: o2.handover, cancelled: true });
  assert.deepEqual(await f.s.teleport.cancel(f.A,
    { handover: o2.handover }),
    { handover: o2.handover, cancelled: false });
  // Expiry: claim after 60 s unavailable.
  const o3 = await f.s.teleport.offer(f.A,
    { call: call.id, targetDevice: f.dev2, clientId: uuid() });
  f.setNow(NOW + 61000);
  await assert.rejects(f.s.teleport.claim(f.A2,
    { handover: o3.handover, token: o3.token }),
    code("unavailable"));
  assert.equal((await f.s.teleport.pending(f.A2)).handovers.length, 0);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of [...F02_OPS, ...F08_OPS]) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_invisible_call_prefs"), 0);
  assert.equal(await f.rows("orbit_teleport_handovers"), 0);
  const on = rpc(f.s, featureFlags(
    "f02_invisible_call:on,f08_teleport:on,b03:on", "lab", false));
  const set = await on(f.A, { version: 1,
    op: "invisible_call_set",
    data: { invisible: true, joinMuted: true,
      clientAt: iso(NOW) } });
  assert.equal(set.status, 200);
  assert.equal(set.body.result.invisible, true);
  const call = await f.s.calls.invite(f.A, { callee: f.b });
  const offer = await on(f.A, { version: 1, op: "teleport_offer",
    data: { call: call.id, targetDevice: f.dev2,
      clientId: uuid() } });
  assert.equal(offer.status, 200);
  // Privacy counts both new categories.
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.equal(preview.categories.invisibleCallPref, 1);
  assert.equal(preview.categories.teleportHandovers, 1);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  assert.equal(deletion.wouldDelete.invisibleCallPref, 1);
  assert.equal(deletion.wouldDelete.teleportHandovers, 1);
  // Cleanup expires the pending handover after 60 s and
  // reaps terminal rows at 30 days.
  const cleanup = databaseCleanup(f.db, () => f.now());
  f.setNow(NOW + 61000);
  const counts = await cleanup.runOnce();
  assert.equal(counts.teleportExpired, 1);
  assert.equal((await f.query(
    "SELECT state FROM orbit_teleport_handovers"))[0].state,
    "expired");
  await f.query(
    "UPDATE orbit_teleport_handovers SET terminal_at=$1",
    [new Date(NOW - 31 * 86400_000)]);
  const counts2 = await databaseCleanup(f.db,
    () => NOW).runOnce();
  assert.equal(counts2.teleportReaped, 1);
  assert.equal(await f.rows("orbit_teleport_handovers"), 0);
});
