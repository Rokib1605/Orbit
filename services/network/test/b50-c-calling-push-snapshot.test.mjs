// B50-C: provider/push/calling hardening, residual snapshot /
// fail-closed seams in notifications (push dispatch + synthetic
// provider), webrtc-signaling validators and calls (pure state
// machine + callService wiring). Getter/Proxy-shaped wiring or
// provider results must fail closed with the pinned error, never
// crash raw, and a value validated once must be the value used.
// No credentials, no network, no invented crypto/provider,
// gates unchanged (signal hardening/TURN still default OFF).
import assert from "node:assert/strict";
import test from "node:test";
import { notificationDispatcher, syntheticPushProvider }
  from "../notifications.mjs";
import { validateSignalPayload, validateSdp, validateIceServers }
  from "../webrtc-signaling.mjs";
import { createCall, transition, expireIfRinging, expireIfStale,
  callService } from "../calls.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = (c) => (e) => e?.code === c;
const HASH = "A".repeat(43);
const dispatcher = (over = {}) => notificationDispatcher({
  database: null,
  pushTokens: {
    targets: async () => [{ deviceId: "d1", provider: "fcm",
      tokenHash: HASH }],
    removeTarget: async () => {},
  },
  provider: { send: async () => ({ ok: true }) },
  clock: () => 1_000_000,
  ...over,
});

// ---------- notifications: wiring / clock / mute / quiet ----------
test("dispatcher: unreadable wiring/clock fail pinned, never raw", async () => {
  assert.throws(() => notificationDispatcher(
    { get provider() { throw new Error("opt boom"); } }),
    code("invalid_request"));
  assert.throws(() => dispatcher({ clock: 42 }),
    code("invalid_request"));
  assert.throws(() => dispatcher({ clock: null }),
    code("invalid_request"));
  const throwingClock = dispatcher(
    { clock: () => { throw new Error("clock boom"); } });
  await assert.rejects(throwingClock.dispatch("a", "k", "message"),
    code("unavailable"));
  await assert.rejects(throwingClock.runRetries(),
    code("unavailable"));
  // Shapeless database: mute check is pinned unavailable, and
  // the dedup key is not burned (a fixed dispatcher can resend
  // is out of scope; the same key must not read duplicate).
  const shapeless = dispatcher({ database: {} });
  await assert.rejects(
    shapeless.dispatch("a", "k", "message", "room1"),
    code("unavailable"));
  await assert.rejects(
    shapeless.dispatch("a", "k", "message", "room1"),
    code("unavailable"));
  // database.transaction is pinned at construction: swapping it
  // afterwards cannot retarget the mute query.
  let swapped = 0;
  const database = { transaction: async (fn) =>
    fn({ query: async () => ({ rows: [] }) }) };
  const pinned = dispatcher({ database });
  database.transaction = async () => { swapped++; return true; };
  assert.equal((await pinned.dispatch("a", "k2", "message", "r")).sent, 1);
  assert.equal(swapped, 0);
  // Only exact true from quietCheck suppresses; a truthy
  // "false" string previously suppressed the wake-up.
  assert.equal((await dispatcher({ quietCheck: async () => "false" })
    .dispatch("a", "k", "message")).sent, 1);
  assert.deepEqual(await dispatcher({ quietCheck: async () => true })
    .dispatch("a", "k", "message"), { sent: 0, quiet: true });
});

test("dispatcher: provider result + targets snapshotted once", async () => {
  // ok+expired both true is ambiguous: it must not prune a live
  // token; it takes the transient-retry path instead.
  let pruned = 0;
  const both = dispatcher({
    provider: { send: async () => ({ ok: true, expired: true }) },
    pushTokens: {
      targets: async () => [{ deviceId: "d1", provider: "fcm",
        tokenHash: HASH }],
      removeTarget: async () => { pruned++; },
    },
  });
  const r = await both.dispatch("a", "k", "message");
  assert.equal(r.sent, 0); assert.equal(r.expired, 0);
  assert.equal(pruned, 0); assert.equal(both.pendingRetries(), 1);
  // Flipping expired getter: first read decides, prune follows
  // the snapshot only.
  let reads = 0; pruned = 0;
  const flip = dispatcher({
    provider: { send: async () => ({
      ok: true,
      get expired() { return ++reads > 1; },
    }) },
    pushTokens: {
      targets: async () => [{ deviceId: "d1", provider: "fcm",
        tokenHash: HASH }],
      removeTarget: async () => { pruned++; },
    },
  });
  assert.equal((await flip.dispatch("a", "k", "message")).sent, 1);
  assert.equal(pruned, 0);
  // A throwing element getter in the target list is a malformed
  // entry to drop, not a raw crash losing earlier targets.
  const targets = [{ deviceId: "d1", provider: "fcm", tokenHash: HASH }];
  Object.defineProperty(targets, "1", { enumerable: true,
    get() { throw new Error("elem boom"); } });
  targets.length = 2;
  const elem = dispatcher({ pushTokens: {
    targets: async () => targets, removeTarget: async () => {} } });
  assert.equal((await elem.dispatch("a", "k", "message")).sent, 1);
});

test("synthetic provider: snapshot once, bounded log/options", async () => {
  assert.throws(() => syntheticPushProvider({ maxLog: 1e12 }),
    code("invalid_request"));
  assert.throws(() => syntheticPushProvider(
    { get expiredDevices() { throw new Error("opt boom"); } }),
    code("invalid_request"));
  // Flipping expiredDevices element: the validated device is
  // the expired device, never an unvalidated flip.
  let n = 0;
  const arr = [null];
  Object.defineProperty(arr, "0", { enumerable: true,
    get() { return ++n <= 1 ? "dev1" : "dev2"; } });
  const p = syntheticPushProvider({ expiredDevices: arr });
  assert.deepEqual(await p.send({ deviceId: "dev2", provider: "fcm",
    kind: "message", dedupKey: "k" }), { ok: true });
  assert.deepEqual(await p.send({ deviceId: "dev1", provider: "fcm",
    kind: "message", dedupKey: "k" }), { expired: true });
  // Flipping message field: the logged entry is the validated
  // snapshot, never a 5000-char flip past the bound.
  let m = 0;
  const p2 = syntheticPushProvider();
  const msg = { get deviceId() {
      return ++m <= 3 ? "dev1" : "x".repeat(5000); },
    provider: "fcm", kind: "message", dedupKey: "k" };
  assert.deepEqual(await p2.send(msg), { ok: true });
  assert.equal(p2.log[0].deviceId, "dev1");
  await assert.rejects(p2.send(
    { get deviceId() { throw new Error("msg boom"); },
      provider: "fcm", kind: "message", dedupKey: "k" }),
    code("invalid_request"));
});

// ---------- webrtc-signaling ----------
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const CAND = "candidate:1 1 udp 123 203.0.113.1 5000 typ host";

test("signal payload: ice metadata validated on every arm", () => {
  assert.throws(() => validateSignalPayload("ice",
    b64({ candidate: CAND, usernameFragment: { x: 1 } })),
    code("invalid_request"));
  assert.throws(() => validateSignalPayload("ice",
    b64({ candidate: CAND, usernameFragment: "x".repeat(500) })),
    code("invalid_request"));
  // End-of-candidates previously bypassed sdpMid/index checks.
  assert.throws(() => validateSignalPayload("ice",
    b64({ candidate: null, sdpMid: {}, sdpMLineIndex: 999 })),
    code("invalid_request"));
  assert.equal(validateSignalPayload("ice",
    b64({ candidate: null, sdpMid: "0", sdpMLineIndex: 0,
      usernameFragment: "abcd1234" })).endOfCandidates, true);
  assert.equal(validateSignalPayload("ice",
    b64({ candidate: CAND, usernameFragment: "abcd1234" }))
    .endOfCandidates, false);
});

const FP = "AA:".repeat(31) + "AA";
const sdp = (lines) => lines.join("\r\n");
const SDP_OK = ["v=0", "o=- 1 1 IN IP4 127.0.0.1", "s=-", "t=0 0",
  "a=group:BUNDLE 0", "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "c=IN IP4 0.0.0.0", `a=fingerprint:sha-256 ${FP}`,
  "a=ice-ufrag:abcd1234", `a=ice-pwd:${"a".repeat(22)}`,
  "a=setup:actpass", "a=mid:0"];

test("sdp: session lines/mids unambiguous, port non-zero", () => {
  assert.equal(validateSdp({ type: "offer", sdp: sdp(SDP_OK) })
    .candidateCount, 0);
  const dupOrigin = [...SDP_OK];
  dupOrigin.splice(2, 0, "o=- 2 2 IN IP4 127.0.0.1");
  assert.throws(() => validateSdp({ type: "offer", sdp: sdp(dupOrigin) }),
    code("invalid_request"));
  const dupMid = [...SDP_OK, "a=mid:0"];
  assert.throws(() => validateSdp({ type: "offer", sdp: sdp(dupMid) }),
    code("invalid_request"));
  const port0 = SDP_OK.map((l) => l.startsWith("m=")
    ? "m=audio 0 UDP/TLS/RTP/SAVPF 111" : l);
  assert.throws(() => validateSdp({ type: "offer", sdp: sdp(port0) }),
    code("invalid_request"));
  const badBundle = SDP_OK.map((l) => l.startsWith("a=group:")
    ? "a=group:BUNDLE 7" : l);
  assert.throws(() => validateSdp({ type: "offer", sdp: sdp(badBundle) }),
    code("invalid_request"));
});

test("ice servers: credential shape + duplicate urls refused", () => {
  const now = Date.now();
  const exp = Math.floor(now / 1000) + 300;
  const entry = { urls: ["turn:turn.example.com:3478"],
    username: `${exp}:abc123`, credential: "a".repeat(28) };
  assert.equal(validateIceServers([entry], { now }).ok, true);
  assert.throws(() => validateIceServers(
    [{ ...entry, credential: "x".repeat(5000) }], { now }),
    code("invalid_request"));
  assert.throws(() => validateIceServers(
    [{ ...entry, credential: "abcd\r\nInjected: 1" + "x".repeat(16) }],
    { now }), code("invalid_request"));
  assert.throws(() => validateIceServers(
    [{ urls: ["stun:a.example.com", "stun:a.example.com"] }], { now }),
    code("invalid_request"));
  assert.throws(() => validateIceServers([entry], { now: 1.5 }),
    code("invalid_request"));
});

// ---------- calls: pure machine ----------
test("calls pure: shapeless/flipping inputs fail pinned", () => {
  const invalidCall = (e) => e?.message === "invalid_call";
  assert.throws(() => createCall(null), invalidCall);
  assert.throws(() => createCall({
    get id() { throw new Error("id boom"); },
    caller: "a", callee: "b" }), invalidCall);
  assert.throws(() => transition(null, "ended"), invalidCall);
  assert.throws(() => expireIfRinging(null, 1000), invalidCall);
  assert.throws(() => expireIfStale(undefined, 1000), invalidCall);
  // Flipping createdAt: the snapshot validated is the stamp
  // retained; a future flip cannot resurrect/retain the call.
  let n = 0;
  const call = { id: "1", caller: "a", callee: "b", video: false,
    state: "ringing",
    get createdAt() { return ++n <= 1 ? 0 : 999_999_999; },
    stateSince: 0, ringDeadline: 100_000, endReason: null };
  const next = transition(call, "accepted", { now: 1000 });
  assert.equal(next.state, "accepted");
  assert.equal(next.createdAt, 0);
  // Unchanged/ended identity semantics preserved for plain calls.
  const plain = createCall({ id: "1", caller: "a", callee: "b",
    now: 0 });
  assert.equal(expireIfRinging(plain, 1000), plain);
  const ended = transition(plain, "ended", { now: 1000 });
  assert.equal(transition(ended, "ended", { now: 2000 }), ended);
});

// ---------- calls: service wiring ----------
test("callService: wiring pinned, shapeless fails unavailable", async () => {
  const callee = uuid(2);
  // Throwing options getter: construction survives, hardening
  // and TURN stay OFF (fail closed), never a raw crash.
  const fakeDb = { transaction: async (fn) =>
    fn({ query: async () => ({ rows: [{}] }) }) };
  const principal = { accountId: uuid(1), deviceId: uuid(3) };
  const svc = callService(fakeDb, async () => principal,
    () => 1_000_000,
    { get turn() { throw new Error("turn boom"); } });
  const call = await svc.invite("tok", { callee });
  assert.equal(call.state, "ringing");
  await assert.rejects(svc.iceServers("tok", { id: call.id }),
    code("unavailable"));
  // Shapeless database/resolve/clock: ops fail pinned
  // unavailable, not raw TypeError.
  const shapeless = callService({}, {}, 42);
  await assert.rejects(shapeless.invite("tok", { callee }),
    code("unavailable"));
  // database.transaction pinned at construction.
  let swapped = 0;
  const db2 = { transaction: async (fn) =>
    fn({ query: async () => ({ rows: [{}] }) }) };
  const svc2 = callService(db2, async () => principal,
    () => 2_000_000);
  db2.transaction = async () => { swapped++; throw new Error("swap"); };
  assert.equal((await svc2.invite("tok", { callee })).state, "ringing");
  assert.equal(swapped, 0);
  // Flipping principal: account/device snapshotted once, the
  // caller bound at invite is the validated account.
  let reads = 0;
  const flipping = {
    get accountId() { return ++reads <= 1 ? uuid(1) : uuid(9); },
    deviceId: uuid(3),
  };
  const svc3 = callService(fakeDb, async () => flipping,
    () => 3_000_000);
  const call3 = await svc3.invite("tok", { callee });
  assert.equal(call3.caller, uuid(1));
  // Throwing clock: op fails unavailable, call state retained.
  const svc4 = callService(fakeDb, async () => principal,
    () => { throw new Error("clock boom"); });
  await assert.rejects(svc4.invite("tok", { callee }),
    code("unavailable"));
});
