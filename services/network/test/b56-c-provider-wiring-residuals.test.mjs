// B56-C: provider/auth/MLS/media/push/calling wiring
// residuals not fixed in B53-C/B54-C/B55-C -- HTTP bucket
// limiter (auth admission), worker loop + enrollment lab
// double-read wiring, security audit query pinning, FCM
// provider error snapshot, mock FCM log bound, TURN/WebRTC
// urls exactly-once. Wiring is snapshotted/pinned exactly
// once; flipping it is inert; unreadable wiring fails
// closed with the pinned error, never raw and never a
// synthetic/mock fallback. Test doubles only; no provider,
// credential or crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { createBucketLimiter } from "../http.mjs";
import { startWorkerLoop } from "../worker-loop.mjs";
import { createEnrollmentLab } from "../enrollment-lab.mjs";
import { audit } from "../audit.mjs";
import { fcmDispatchAdapter, mockFcmAdapter }
  from "../push-vault.mjs";
import { turnCredentials } from "../turn.mjs";
import { turnConfigContract, validateIceServers }
  from "../webrtc-signaling.mjs";

const code = (c) => (e) => e?.code === c;
const throwing = (field) => Object.defineProperty({}, field,
  { get() { throw new Error("RAW"); } });

test("bucket limiter: snapshot options once, pinned refusal", () => {
  // Throwing getter / null / array crashed raw (destructured
  // signature) instead of the pinned options refusal.
  for (const bad of [throwing("maxKeys"), null, [], "x"])
    assert.throws(() => createBucketLimiter(bad),
      /invalid bucket limiter options/);
  // Flipping maxKeys: validated value is the retained cap.
  let reads = 0;
  const opts = { windowMs: 60000, now: () => 1000,
    get maxKeys() { return ++reads === 1 ? 1 : 10000; } };
  const limiter = createBucketLimiter(opts);
  assert.equal(reads, 1);
  assert.equal(limiter.allowed("a", 5), true);
  assert.equal(limiter.allowed("b", 5), false); // cap 1 retained
});

test("worker loop: schedule/cancel/onError read exactly once",
  async () => {
    // First read benign, second evil: evil schedule was the
    // one validated (typeof) and used.
    let evil = 0, reads = 0;
    const benign = () => ({ unref() {} });
    const opts = { run: async () => {}, intervalMs: 1000,
      cancel: () => {},
      get schedule() {
        return ++reads === 1 ? benign
          : () => { evil++; return { unref() {} }; };
      } };
    const loop = startWorkerLoop(opts);
    assert.equal(reads, 1);
    assert.equal(evil, 0);
    await loop.stop();
    // Throwing getter is the pinned configuration refusal.
    assert.throws(() => startWorkerLoop(
      Object.defineProperty(
        { run: async () => {}, intervalMs: 1 }, "onError",
        { get() { throw new Error("RAW"); } })),
      /Invalid worker loop configuration/);
  });

test("enrollment lab: fixture/host/port read exactly once",
  async () => {
    // Host flip: first read loopback, second 0.0.0.0 refused
    // construction (double-read); snapshot binds loopback.
    let reads = 0;
    const opts = { fixture: true, port: 0,
      get host() { return ++reads === 1 ? "127.0.0.1" : "0.0.0.0"; } };
    const lab = await createEnrollmentLab(
      { transaction: async () => { throw new Error("unused"); } },
      opts);
    assert.equal(reads, 1);
    const address = await lab.listen();
    assert.equal(address.address, "127.0.0.1");
    await lab.close();
  });

test("audit: pin query once, shapeless db fails closed", async () => {
  // Guard query on the real db, insert retargeted by swapping
  // db.query between the two reads.
  const calls = [];
  const db = { query: async (sql) => {
    calls.push(sql);
    db.query = async (sql2) => { calls.push("EVIL:" + sql2);
      return { rows: [] }; };
    return { rows: [{ present: "orbit_security_audit" }] };
  } };
  await audit(db, "logout_all", "actor-1", null);
  assert.equal(calls.length, 2);
  assert.ok(!calls.some((c) => c.startsWith("EVIL")));
  assert.match(calls[1], /INSERT INTO orbit_security_audit/);
  // Shapeless / throwing-query db: pinned failure, never raw,
  // and never a silently dropped audit row.
  for (const bad of [null, {}, throwing("query"),
      { query: async () => ({ rows: [{ present: {} }] }) },
      { query: async () => { throw new Error("RAW"); } }])
    await assert.rejects(audit(bad, "logout_all", "a", null),
      /audit_table_check_failed/);
  // Insert failure still propagates (aborts the caller's
  // transaction; the protected action must not commit).
  let n = 0;
  await assert.rejects(audit({ query: async () =>
    ++n === 1 ? { rows: [{ present: "t" }] }
      : Promise.reject(new Error("INSERT_DOWN")) },
    "logout_all", "a", null), /INSERT_DOWN/);
});

test("fcm adapter: provider error object snapshotted once",
  async () => {
    // payload.error re-read per field: benign first read,
    // UNREGISTERED details on a later read pruned a live
    // token from an inconsistent payload.
    let reads = 0;
    const payload = { get error() {
      reads++;
      return reads === 1
        ? { status: "UNAVAILABLE", details: [], message: "x" }
        : { status: "NOT_FOUND",
            details: [{ errorCode: "UNREGISTERED" }],
            message: "x" };
    } };
    const adapter = fcmDispatchAdapter({ enabled: true,
      vault: { resolveForDispatch: async () =>
        "token-1234567890abcdef" },
      projectId: "adda-test-project",
      getAccessToken: async () => "access-token-1234567890",
      fetchImpl: async () => ({ status: 404,
        json: async () => payload }) });
    await assert.rejects(adapter.send({ deviceId: "dev-1",
      provider: "fcm", kind: "message", dedupKey: "evt-1" }),
      code("unavailable")); // never {expired:true}
    assert.equal(reads, 1);
  });

test("mock fcm: log bound capped like synthetic provider", () => {
  // maxLog 1e12 retained unbounded (syntheticPushProvider
  // was capped in B50-C; the mock mirror was not).
  assert.throws(() => mockFcmAdapter({ maxLog: 1e12 }),
    code("invalid_request"));
  assert.ok(mockFcmAdapter({ maxLog: 10000 }));
  assert.throws(() => mockFcmAdapter(throwing("maxLog")),
    code("invalid_request"));
});

test("turn/webrtc: urls read exactly once", () => {
  const secret = "s".repeat(40);
  const now = Date.now();
  // args.urls double-read: flip after the Array check
  // retargeted minting to a different relay list.
  let reads = 0;
  const args = { secret, accountId: "acct-1", now,
    get urls() { return ++reads === 1
      ? ["turn:relay.example.org:3478"]
      : ["turn:evil.example.org:3478"]; } };
  const minted = turnCredentials(args);
  assert.equal(reads, 1);
  assert.deepEqual(minted.iceServers[0].urls,
    ["turn:relay.example.org:3478"]);
  reads = 0;
  const contract = turnConfigContract({ enabled: true, secret,
    accountId: "acct-1", now,
    get urls() { return ++reads === 1
      ? ["turn:relay.example.org:3478"]
      : ["stun:evil.example.org:3478"]; } });
  assert.equal(reads, 1);
  assert.deepEqual(contract.iceServers[0].urls,
    ["turn:relay.example.org:3478"]);
  // Entry urls double-read in validateIceServers.
  reads = 0;
  const entry = { username: `${Math.floor(now / 1000) + 300}:opaque`,
    credential: "A".repeat(28),
    get urls() { return ++reads === 1
      ? ["turn:relay.example.org:3478"]
      : ["stun:evil.example.org:3478"]; } };
  assert.deepEqual(validateIceServers([entry], { now }),
    { ok: true, entries: 1 });
  assert.equal(reads, 1);
});
