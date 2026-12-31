// B53-A adversarial: F02/F08/provider surfaces merged in
// B52 (union342). Embedded PGlite only; flags/gates OFF by
// default unchanged, 0/56 production-promoted, no
// production/crypto/auth/media/push claim.
// BA53-1 ringing callee is not "in a call" yet: an invite
//   must not hide (or oracle) an invisible-opted callee.
// BA53-2 typing stored during an invisible call must not
//   reappear when the call ends / pref flips (blind parity).
// BA53-3 inCall probe integrity: post-wiring swap of
//   session.calls.inCall must not retarget presence hiding,
//   and a throwing / non-boolean probe fails closed
//   (opted-in members stay hidden), never exposes them.
// BA53-4 absurd clock: F02/F08 nowMs used the pre-BA52-1
//   |now|<=8.64e15 bound, so teleport offer built an
//   Invalid Date expiry (raw pg error) and invisible set
//   accepted a Date-maximum clock. YYYY-range parity.
// BA53-5 teleport provider: evil teleportBinding/moveDevice
//   throwing a fake {code}, a throwing binding.device
//   getter, or a truthy non-true move result must be the
//   pinned unavailable with the handover left pending,
//   never a caller-chosen code or a claimed-without-move.
// BA53-6 principal snapshot: invisible/teleport re-read
//   principal.accountId/deviceId per query, so a flipping
//   resolve() getter wrote one account's pref / broke the
//   handover binding checks (blind/live-thoughts parity).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { presenceService } from "../presence.mjs";
import { invisibleCallService } from "../invisible-call.mjs";
import { teleportService } from "../teleport.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const iso = (ms) => new Date(ms).toISOString();

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c] = [uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c].map((id) => [id, uuid()]));
  const dev2 = uuid();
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

test("BA53-1 ringing callee stays visible until accept", async (t) => {
  const f = await fixture(t);
  await f.s.invisibleCall.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW) });
  await f.s.presence.setPresence(f.A, { visible: true });
  await f.s.presence.setTyping(f.A, { room: f.room });
  // B rings A: A has not joined a call, so C still sees A.
  // (Pre-fix busy() hid the callee from invite time, letting
  // any caller suppress/oracle an opted-in victim's presence
  // for the whole ring window.)
  const call = await f.s.calls.invite(f.B, { callee: f.a });
  let state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(state.online.includes(f.a), JSON.stringify(state));
  assert.ok(state.typing.includes(f.a), JSON.stringify(state));
  // After accept A is in a live call: hidden from C.
  await f.s.calls.accept(f.A, { id: call.id });
  state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(!state.online.includes(f.a), JSON.stringify(state));
  assert.ok(!state.typing.includes(f.a), JSON.stringify(state));
  await f.s.calls.hangup(f.A, { id: call.id });
});

test("BA53-2 typing during invisible call never reappears", async (t) => {
  const f = await fixture(t);
  await f.s.invisibleCall.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW) });
  await f.s.presence.setPresence(f.A, { visible: true });
  const call = await f.s.calls.invite(f.A, { callee: f.b });
  await f.s.calls.accept(f.B, { id: call.id });
  // Typing signalled while hidden: stored pre-fix, then the
  // call ending (inside the 6 s typing TTL) exposed it.
  await f.s.presence.setTyping(f.A, { room: f.room });
  await f.s.calls.hangup(f.A, { id: call.id });
  let state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(state.online.includes(f.a), JSON.stringify(state));
  assert.ok(!state.typing.includes(f.a), JSON.stringify(state));
  // Same leak via pref flip mid-call.
  const call2 = await f.s.calls.invite(f.A, { callee: f.b });
  await f.s.calls.accept(f.B, { id: call2.id });
  await f.s.presence.setTyping(f.A, { room: f.room });
  await f.s.invisibleCall.set(f.A,
    { invisible: false, joinMuted: true,
      clientAt: iso(NOW + 1000) });
  state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(!state.typing.includes(f.a), JSON.stringify(state));
  await f.s.calls.hangup(f.A, { id: call2.id });
});

test("BA53-3 inCall swap / throwing probe cannot expose", async (t) => {
  const f = await fixture(t);
  await f.s.invisibleCall.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW) });
  await f.s.presence.setPresence(f.A, { visible: true });
  const call = await f.s.calls.invite(f.A, { callee: f.b });
  await f.s.calls.accept(f.B, { id: call.id });
  let state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(!state.online.includes(f.a), JSON.stringify(state));
  // Post-wiring swap on the exposed calls facade: presence
  // re-read callsApiRef.inCall per roomState pre-fix.
  const realInCall = f.s.calls.inCall;
  f.s.calls.inCall = () => false;
  state = await f.s.presence.roomState(f.C, { room: f.room });
  assert.ok(!state.online.includes(f.a), JSON.stringify(state));
  f.s.calls.inCall = realInCall;
  await f.s.calls.hangup(f.A, { id: call.id });
  // Direct presence: throwing / truthy-non-boolean probe
  // fails closed for opted-in members (pre-fix: visible).
  const principals = new Map([
    [f.A, { accountId: f.a, deviceId: f.dev.get(f.a) }],
    [f.C, { accountId: f.c, deviceId: f.dev.get(f.c) }],
  ]);
  const resolve = async (db, access) => principals.get(access);
  for (const probe of [
    () => { throw { code: "rate_limited" }; },
    () => "false",
  ]) {
    const p = presenceService(f.db, resolve, () => NOW,
      { inCall: probe });
    await p.setPresence(f.A, { visible: true });
    await p.setTyping(f.A, { room: f.room });
    const st = await p.roomState(f.C, { room: f.room });
    assert.ok(!st.online.includes(f.a), JSON.stringify(st));
    assert.ok(!st.typing.includes(f.a), JSON.stringify(st));
  }
});

test("BA53-4 absurd clock pinned unavailable, zero writes", async (t) => {
  const f = await fixture(t);
  const resolveA = async () =>
    ({ accountId: f.a, deviceId: f.dev.get(f.a) });
  const callsApi = {
    teleportBinding: () => ({ device: f.dev.get(f.a) }),
    moveDevice: () => true,
  };
  for (const badNow of [8.64e15, Date.UTC(10000, 0, 1),
      -8.64e15]) {
    const tp = teleportService(f.db, resolveA, () => badNow,
      callsApi);
    await assert.rejects(tp.offer(f.A,
      { call: uuid(), targetDevice: f.dev2, clientId: uuid() }),
      code("unavailable"));
    await assert.rejects(tp.pending(f.A), code("unavailable"));
    const inv = invisibleCallService(f.db, resolveA,
      () => badNow);
    await assert.rejects(inv.set(f.A,
      { invisible: true, joinMuted: true, clientAt: iso(NOW) }),
      code("unavailable"));
  }
  assert.equal(await f.rows("orbit_teleport_handovers"), 0);
  assert.equal(await f.rows("orbit_invisible_call_prefs"), 0);
});

test("BA53-5 evil binding/move pinned, no claimed-without-move", async (t) => {
  const f = await fixture(t);
  const resolveA = async () =>
    ({ accountId: f.a, deviceId: f.dev.get(f.a) });
  const resolveA2 = async () =>
    ({ accountId: f.a, deviceId: f.dev2 });
  let bindingMode = "throw";
  let moveMode = "string";
  const callsApi = {
    teleportBinding: () => {
      if (bindingMode === "throw")
        throw { code: "rate_limited" };
      if (bindingMode === "getter")
        return { get device() { throw { code: "rate_limited" }; } };
      return { device: f.dev.get(f.a) };
    },
    moveDevice: () => {
      if (moveMode === "throw") throw { code: "rate_limited" };
      if (moveMode === "string") return "false";
      return true;
    },
  };
  const tp = teleportService(f.db, resolveA, () => NOW, callsApi);
  const tp2 = teleportService(f.db, resolveA2, () => NOW, callsApi);
  for (const mode of ["throw", "getter"]) {
    bindingMode = mode;
    await assert.rejects(tp.offer(f.A,
      { call: uuid(), targetDevice: f.dev2, clientId: uuid() }),
      code("unavailable"));
  }
  assert.equal(await f.rows("orbit_teleport_handovers"), 0);
  bindingMode = "ok";
  const offer = await tp.offer(f.A,
    { call: uuid(), targetDevice: f.dev2, clientId: uuid() });
  // Truthy non-true and throwing move: unavailable, and the
  // handover stays pending (pre-fix "false" claimed it).
  for (const mode of ["string", "throw"]) {
    moveMode = mode;
    await assert.rejects(tp2.claim(f.A2,
      { handover: offer.handover, token: offer.token }),
      code("unavailable"));
    assert.equal((await f.query(
      "SELECT state FROM orbit_teleport_handovers"))[0].state,
      "pending");
  }
  moveMode = "ok";
  const claimed = await tp2.claim(f.A2,
    { handover: offer.handover, token: offer.token });
  assert.equal(claimed.duplicate, false);
});

test("BA53-6 flipping principal cannot cross accounts", async (t) => {
  const f = await fixture(t);
  // Invisible: accountId reads a,a then b -- pre-fix the
  // INSERT landed on b (lock/existing-check saw a).
  let reads = 0;
  const flipInv = async () => ({
    get accountId() { return ++reads <= 2 ? f.a : f.b; },
    deviceId: f.dev.get(f.a),
  });
  const inv = invisibleCallService(f.db, flipInv, () => NOW);
  const set = await inv.set(f.A,
    { invisible: true, joinMuted: true, clientAt: iso(NOW) });
  assert.equal(set.invisible, true);
  const prefs = await f.query(
    "SELECT account_id FROM orbit_invisible_call_prefs");
  assert.deepEqual(prefs.map((r) => r.account_id), [f.a]);
  // Teleport: accountId reads a x3 then b -- pre-fix the
  // target-device check ran as b and refused a valid offer
  // (the same flip in another order writes as b).
  reads = 0;
  const flipTp = async () => ({
    get accountId() { return ++reads <= 3 ? f.a : f.b; },
    deviceId: f.dev.get(f.a),
  });
  const tp = teleportService(f.db, flipTp, () => NOW, {
    teleportBinding: () => ({ device: f.dev.get(f.a) }),
    moveDevice: () => true,
  });
  const offer = await tp.offer(f.A,
    { call: uuid(), targetDevice: f.dev2, clientId: uuid() });
  assert.equal(offer.duplicate, false);
  const handovers = await f.query(
    `SELECT account_id, source_device
     FROM orbit_teleport_handovers`);
  assert.deepEqual(handovers, [{ account_id: f.a,
    source_device: f.dev.get(f.a) }]);
  // Shapeless principal is the pinned sign_in, not a raw
  // pg uuid error.
  const bad = invisibleCallService(f.db,
    async () => ({ accountId: "nope", deviceId: null }),
    () => NOW);
  await assert.rejects(bad.get(f.A), code("sign_in"));
});
