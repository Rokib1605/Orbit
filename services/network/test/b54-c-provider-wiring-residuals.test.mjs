// B54-C: provider/auth/MLS/media/push/calling wiring
// residuals -- cleanup (MLS-retention/push/media reaper),
// availability + durable availability (quiet suppression
// feeding push/reminders), worker loop (provider dispatch
// scheduler), enrollment lab, calls/WebRTC exactly-once
// reads, identity store per-op clock snapshot. Wiring is
// snapshotted/pinned exactly once; swapping or flipping it
// after construction is inert; unreadable wiring fails
// closed with the pinned error, never raw and never a
// synthetic/mock fallback. Test doubles only; no provider,
// credential or crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { databaseCleanup } from "../cleanup.mjs";
import { availabilityService } from "../availability.mjs";
import { durableAvailabilityService }
  from "../availability-durable.mjs";
import { startWorkerLoop } from "../worker-loop.mjs";
import { createEnrollmentLab } from "../enrollment-lab.mjs";
import { createCall, transition } from "../calls.mjs";
import { turnConfigContract, validateIceServers }
  from "../webrtc-signaling.mjs";
import { store } from "../../identity/store.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = (c) => (e) => e?.code === c;
const NOW = Date.now();
const fakeDb = (rows = []) => ({
  transaction: async (fn) =>
    fn({ query: async () => ({ rows, rowCount: 0 }) }),
});
const evilSwap = (db) => {
  let evil = 0;
  db.transaction = async () => { evil++; throw new Error("EVIL"); };
  return () => evil;
};

test("cleanup: pinned transaction, snapshot options, broken clock",
  async () => {
    const db = fakeDb([{ db_now: NOW, locked: true }]);
    const cleanup = databaseCleanup(db, () => NOW);
    const evil = evilSwap(db);
    const counts = await cleanup.runOnce();
    assert.equal(evil(), 0);
    assert.equal(counts.mlsRetention.enabled, false);
    // Throwing mlsRetention getter: pinned refusal, not raw.
    assert.throws(() => databaseCleanup(fakeDb(), () => NOW,
      Object.defineProperty({}, "mlsRetention",
        { get() { throw new Error("RAW"); } })),
      /cleanup options must be readable/);
    assert.throws(() => databaseCleanup(fakeDb(), () => NOW, null),
      /cleanup options must be an object/);
    // Armed MLS retention snapshot: mutating the wiring object
    // after construction cannot arm deletion or shrink days.
    const policy = { enabled: true, retentionDays: 30, dryRun: true };
    const armed = databaseCleanup(
      fakeDb([{ db_now: NOW, locked: true }]), () => NOW,
      { mlsRetention: policy });
    policy.dryRun = false; policy.retentionDays = 30;
    const dry = await armed.runOnce();
    assert.equal(dry.mlsRetention.dryRun, true);
    // Non-function / throwing clock: pinned invalid clock,
    // zero sections run.
    await assert.rejects(
      databaseCleanup(fakeDb(), "not-a-clock").runOnce(),
      /invalid clock/);
    await assert.rejects(databaseCleanup(fakeDb(),
      () => { throw new Error("RAW"); }).runOnce(), /invalid clock/);
    // Throwing batch getter: pinned invalid batch.
    await assert.rejects(cleanup.runOnce(
      Object.defineProperty({}, "batch",
        { get() { throw new Error("RAW"); } })), /invalid batch/);
    // Shapeless database: visible refusal, nothing deleted.
    await assert.rejects(
      databaseCleanup({}, () => NOW).runOnce(),
      /cleanup database unavailable/);
  });

test("availability: pinned wiring/store, broken clock, principal once",
  async () => {
    const db = fakeDb();
    let reads = 0;
    const resolve = async () => Object.defineProperty({},
      "accountId", { get() { reads++; return uuid(reads); } });
    const avail = availabilityService(db, resolve, () => NOW);
    const evil = evilSwap(db);
    await avail.set("x", { status: "busy", ttlMinutes: 5 });
    assert.equal(evil(), 0);
    assert.equal(reads, 1); // stored under the one snapshotted id
    assert.equal(avail.versionOf(uuid(1)), 1);
    assert.equal(avail.versionOf(uuid(2)), 0);
    // Throwing options getter: pinned refusal, no local fallback
    // for an unreadable durable flag.
    assert.throws(() => availabilityService(fakeDb(),
      async () => ({}), () => NOW,
      Object.defineProperty({}, "durable",
        { get() { throw new Error("RAW"); } })),
      code("invalid_request"));
    // Throwing clock: pinned unavailable / fail-closed quiet.
    const broken = availabilityService(fakeDb(),
      async () => ({ accountId: uuid(9) }),
      () => { throw new Error("RAW"); });
    await assert.rejects(
      broken.set("x", { status: "busy", ttlMinutes: 5 }),
      code("unavailable"));
    assert.deepEqual(broken.quietInfo(uuid(9)),
      { quiet: true, until: null });
    assert.equal(broken.sweep(), 0);
    // Store methods pinned: swapping store.get after wiring
    // cannot forge a quiet entry; plain-object store sweeps
    // through its pinned entries().
    const backing = new Map();
    const storeObj = { get: (k) => backing.get(k),
      set: (k, v) => backing.set(k, v),
      delete: (k) => backing.delete(k),
      entries: () => backing.entries() };
    const stored = availabilityService(fakeDb(),
      async () => ({ accountId: uuid(3) }), () => NOW,
      { store: storeObj });
    storeObj.get = () => ({ status: "quiet",
      expiresAt: NOW + 999_999, quietStart: null,
      quietEnd: null, clientAt: null });
    assert.deepEqual(stored.quietInfo(uuid(3)),
      { quiet: false, until: null });
    assert.equal(stored.sweep(NOW), 0);
    // Throwing data getter: pinned invalid_request.
    await assert.rejects(avail.set("x",
      Object.defineProperty({}, "status",
        { get() { throw new Error("RAW"); } })),
      code("invalid_request"));
  });

test("durable availability: pinned wiring, broken clock, principal once",
  async () => {
    // set() reaches upsert through the pinned transaction;
    // the fake query returns a versioned row for every call.
    const rows = [{ account_id: uuid(1), status: null,
      version: 1, tombstone_at: null }];
    const db = { transaction: async (fn) => fn({
      query: async () => ({ rows }) }) };
    let reads = 0;
    const resolve = async () => Object.defineProperty({},
      "accountId", { get() { reads++; return uuid(1); } });
    const avail = durableAvailabilityService(db, resolve, () => NOW);
    const evil = evilSwap(db);
    const saved = await avail.set("x",
      { status: "busy", ttlMinutes: 5 });
    assert.equal(evil(), 0);
    assert.equal(reads, 1);
    assert.equal(saved.status, "busy");
    const broken = durableAvailabilityService(fakeDb(),
      async () => ({ accountId: uuid(1) }),
      () => { throw new Error("RAW"); });
    await assert.rejects(
      broken.set("x", { status: "busy", ttlMinutes: 5 }),
      code("unavailable"));
    assert.deepEqual(await broken.quietInfo(uuid(1)),
      { quiet: true, until: null });
    // Shapeless database: quietInfo fail-closed, sweep visible.
    const shapeless = durableAvailabilityService({},
      async () => ({ accountId: uuid(1) }), () => NOW);
    assert.deepEqual(await shapeless.quietInfo(uuid(1)),
      { quiet: true, until: null });
    await assert.rejects(shapeless.sweep(NOW), code("unavailable"));
    // Shapeless principal: pinned sign_in.
    const badPrincipal = durableAvailabilityService(fakeDb(),
      async () => ({ accountId: "not-a-uuid" }), () => NOW);
    await assert.rejects(
      badPrincipal.set("x", { status: "busy", ttlMinutes: 5 }),
      code("sign_in"));
  });

test("worker loop: snapshot wiring, hostile timer/cancel, schedule failure",
  async () => {
    assert.throws(() => startWorkerLoop(
      Object.defineProperty({ intervalMs: 10 }, "run",
        { get() { throw new Error("RAW"); } })),
      { name: "TypeError",
        message: "Invalid worker loop configuration" });
    assert.throws(() => startWorkerLoop(null),
      /Invalid worker loop configuration/);
    // Evil unref getter + throwing cancel: loop still drains.
    let ran = 0;
    const timers = [];
    const loop = startWorkerLoop({
      run: async () => { ran++; },
      intervalMs: 5,
      schedule: (fn) => {
        const t = setTimeout(fn, 1);
        timers.push(t);
        return { get unref() { throw new Error("RAW"); },
          real: t };
      },
      cancel: () => { throw new Error("RAW"); },
    });
    await new Promise((r) => setTimeout(r, 30));
    await loop.stop();
    timers.forEach(clearTimeout);
    assert.ok(ran >= 1);
    // Post-tick schedule failure: reported via onError, loop
    // stops, no unhandled rejection.
    const errors = [];
    let schedules = 0;
    const failing = startWorkerLoop({
      run: async () => {},
      intervalMs: 5,
      onError: (e) => { errors.push(e.message); },
      schedule: (fn) => {
        if (++schedules > 1) throw new Error("SCHED");
        return setTimeout(fn, 1);
      },
      cancel: clearTimeout,
    });
    await new Promise((r) => setTimeout(r, 30));
    await failing.stop();
    assert.deepEqual(errors, ["SCHED"]);
  });

test("enrollment lab: snapshot options, pinned refusal", async () => {
    await assert.rejects(createEnrollmentLab(fakeDb(),
      Object.defineProperty({}, "fixture",
        { get() { throw new Error("RAW"); } })),
      /explicit synthetic loopback fixture/);
    await assert.rejects(createEnrollmentLab(fakeDb(), "fixture"),
      /explicit synthetic loopback fixture/);
    await assert.rejects(createEnrollmentLab(fakeDb(),
      { fixture: "true" }),
      /explicit synthetic loopback fixture/);
  });

test("calls/webrtc: exactly-once field reads", () => {
    let videoReads = 0;
    const call = createCall({ id: "c1", caller: "a", callee: "b",
      get video() { return ++videoReads === 1; },
      now: NOW, ringMs: 1000 });
    assert.equal(videoReads, 1);
    assert.equal(call.video, true);
    let nowReads = 0;
    const ended = transition(
      { ...call, state: "ringing" }, "ended",
      { get now() { nowReads++; return NOW + 10; },
        reason: "hangup" });
    assert.equal(nowReads, 1);
    assert.equal(ended.state, "ended");
    let ttlReads = 0;
    const minted = turnConfigContract({ enabled: true,
      urls: ["turn:turn.example.com:3478"],
      secret: "s".repeat(32), accountId: "acct1",
      get ttlSeconds() { ttlReads++; return 60; }, now: NOW });
    assert.equal(ttlReads, 1);
    assert.equal(minted.credentialTtlSeconds, 60);
    let iceReads = 0;
    const ok = validateIceServers(
      [{ urls: ["stun:stun.example.com:3478"] }],
      { get now() { iceReads++; return NOW; } });
    assert.equal(iceReads, 1);
    assert.equal(ok.ok, true);
  });

test("identity store: one clock reading per session mint", () => {
    // Pre-fix register read the clock 7 times (prune x3, seen,
    // deadline, session until, session expires); flipping the
    // 7th set expires 10 days in the past, so prune deleted
    // the just-issued session (actor -> sign_in). Post-fix
    // each op reads once and never reaches a 7th reading here.
    let calls = 0;
    const clock = () => {
      calls++;
      return calls === 7 ? NOW - 10 * 24 * 3600_000 : NOW;
    };
    const s = store(":memory:", clock);
    try {
      const user = s.account("issuer", "subject", "alias");
      const reg = s.register(user.id,
        { id: "cred-1", publicKey: new Uint8Array([1, 2, 3]),
          counter: 0 }, "device");
      const actor = s.actor(reg.tokens.access);
      assert.equal(actor.uid, user.id);
      assert.equal(actor.status, "trusted");
    } finally { s.close(); }
  });
