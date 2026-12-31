// B63-C: array/function database.transaction residuals in
// the feature services (B62-C residual: the B57-C set and
// kin explicitly allowed a function database and, via
// typeof-object, an array one), plus the unchecked
// database?.transaction pins (availability/durable/cleanup),
// workers/rpc/http/inbox method pins, config readiness,
// database migrate, cleanup MLS-retention policy shape, and
// reminders validateReminderJob availability/job/result
// shapes. Direct construction only; integrated wiring
// passes plain objects / frozen facades. Test doubles only;
// no provider/credential/crypto claim, gates unchanged
// (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { bluffMeterService } from "../bluff-meter.mjs";
import { chatControls } from "../chat-controls.mjs";
import { delivery } from "../delivery.mjs";
import { fusionService } from "../fusion.mjs";
import { groupShotService } from "../group-shot.mjs";
import { inbox } from "../inbox.mjs";
import { invisibleCallService } from "../invisible-call.mjs";
import { meetups } from "../meetups.mjs";
import { moodService } from "../mood.mjs";
import { multiverseService } from "../multiverse.mjs";
import { mysteryService } from "../mystery.mjs";
import { nearbyMeshService } from "../nearby-mesh.mjs";
import { polls } from "../polls.mjs";
import { presenceService } from "../presence.mjs";
import { relationships } from "../relationships.mjs";
import { reminderWorker, validateReminderJob }
  from "../reminders.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { timeShieldService } from "../time-shield.mjs";
import { availabilityService } from "../availability.mjs";
import { durableAvailabilityService }
  from "../availability-durable.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { readiness } from "../config.mjs";
import { migrate, schemaVersion } from "../database.mjs";
import { workers } from "../workers.mjs";
import { rpc } from "../rpc.mjs";

const code = (c) => (e) => e?.code === c;
const arrayWith = (fields) => Object.assign([], fields);
const fnWith = (fields) => {
  const fn = () => {};
  for (const [k, v] of Object.entries(fields))
    Object.defineProperty(fn, k, { value: v, enumerable: true });
  return fn;
};
const UUID = "123e4567-e89b-42d3-a456-426614174000";
const NOW = 1_700_000_000_000;
const resolve = async () => ({ accountId: UUID, deviceId: UUID });
// Recording transaction: never runs the callback, so which
// transaction function was invoked is the whole question.
const recording = (shape) => {
  const calls = { tx: 0 };
  const db = shape({ transaction: async () => {
    calls.tx++; return "GOOD";
  } });
  return { db, calls };
};
const plain = (fields) => ({ ...fields });

test("feature services: shapeless database never pins tx", async () => {
  const cases = [
    ["bluff", (db) => bluffMeterService(db, resolve, () => NOW),
      (s) => s.state("a", { room: UUID, round: UUID })],
    ["chat-controls", (db) => chatControls(db, resolve, () => NOW),
      (s) => s.list("a")],
    ["delivery", (db) => delivery(db, resolve, () => NOW),
      (s) => s.history("a", { room: UUID })],
    ["fusion", (db) => fusionService(db, resolve, () => NOW),
      (s) => s.state("a", { room: UUID, session: UUID })],
    ["group-shot", (db) => groupShotService(db, resolve, () => NOW),
      (s) => s.state("a", { room: UUID, session: UUID })],
    ["inbox", (db) => inbox(db, resolve),
      (s) => s.summary("a", {})],
    ["invisible-call",
      (db) => invisibleCallService(db, resolve, () => NOW),
      (s) => s.get("a")],
    ["meetups", (db) => meetups(db, resolve, () => NOW),
      (s) => s.list("a", { room: UUID })],
    ["mood", (db) => moodService(db, resolve),
      (s) => s.list("a")],
    ["multiverse", (db) => multiverseService(db, resolve, () => NOW),
      (s) => s.state("a", { room: UUID, session: UUID })],
    ["mystery", (db) => mysteryService(db, resolve, () => NOW),
      (s) => s.state("a", { room: UUID, session: UUID })],
    ["nearby-mesh", (db) => nearbyMeshService(db, resolve, () => NOW),
      (s) => s.state("a", { envelope: UUID })],
    ["polls", (db) => polls(db, resolve, () => NOW),
      (s) => s.close("a", { poll: UUID })],
    ["presence", (db) => presenceService(db, resolve, () => NOW),
      (s) => s.setPresence("a", { visible: false })],
    ["relationships", (db) => relationships(db, resolve, () => NOW),
      (s) => s.profile("a")],
    ["reminderWorker", (db) => reminderWorker(db, () => NOW),
      (s) => s.claimDue(NOW)],
    ["scheduled", (db) => scheduledQueue(db, resolve, () => NOW),
      (s) => s.list("a", {})],
    ["time-shield", (db) => timeShieldService(db, resolve, () => NOW),
      (s) => s.list("a", { room: UUID })],
  ];
  for (const [name, build, op] of cases) {
    for (const shape of [arrayWith, fnWith]) {
      const { db, calls } = recording(shape);
      await assert.rejects(async () => op(build(db)),
        (e) => e?.code === "unavailable" ||
          /reminder database unavailable/.test(e?.message ?? ""),
        name);
      assert.equal(calls.tx, 0, `${name}: shapeless tx ran`);
    }
    // Plain-object wiring still reaches the transaction.
    const { db, calls } = recording(plain);
    assert.equal(await op(build(db)), "GOOD", name);
    assert.ok(calls.tx >= 1, name);
  }
});

test("availability/durable: shapeless db/store/principal", async () => {
  for (const shape of [arrayWith, fnWith]) {
    const a = recording(shape);
    const svc = availabilityService(a.db, resolve, () => NOW);
    await assert.rejects(svc.friends("a"), code("unavailable"));
    assert.equal(a.calls.tx, 0);
    const d = recording(shape);
    const durable = durableAvailabilityService(d.db, resolve,
      () => NOW);
    // quietInfo stays fail-closed quiet, never the shapeless tx.
    const quiet = await durable.quietInfo(UUID);
    assert.equal(quiet.quiet, true);
    assert.equal(d.calls.tx, 0);
    // Shapeless store is refused at construction, not pinned.
    assert.throws(() => availabilityService(
      { transaction: async () => "GOOD" }, resolve, () => NOW,
      { store: shape({ get: () => undefined, set: () => {},
        delete: () => {}, entries: () => [][Symbol.iterator]() }) }),
      code("invalid_request"));
    // Shapeless principal binds no identity (plain running db).
    const running = { transaction: async (fn) =>
      fn({ query: async () => ({ rows: [] }) }) };
    const badResolve = async () => shape({ accountId: UUID });
    await assert.rejects(
      availabilityService(running, badResolve, () => NOW)
        .friends("a"), code("sign_in"));
    await assert.rejects(
      durableAvailabilityService(running, badResolve, () => NOW)
        .friends("a"), code("sign_in"));
  }
});

test("cleanup/readiness/migrate: shapeless db + MLS policy", async () => {
  for (const shape of [arrayWith, fnWith]) {
    const c = recording(shape);
    await assert.rejects(
      databaseCleanup(c.db, () => NOW).runOnce(),
      /cleanup database unavailable/);
    assert.equal(c.calls.tx, 0);
    await assert.rejects(migrate(c.db),
      /migration database unavailable/);
    assert.equal(c.calls.tx, 0);
    // Shapeless MLS-retention policy must not arm pruning.
    const ok = recording(plain);
    const counts = await databaseCleanup(ok.db, () => NOW,
      { mlsRetention: shape({ enabled: true, retentionDays: 90,
        dryRun: false }) }).runOnce();
    assert.equal(counts.mlsRetention.enabled, false);
  }
  // Readiness: array database / array client / array row are
  // not a migrated database.
  let tx = 0;
  const arrayDb = arrayWith({ transaction: async (fn) => {
    tx++; return fn({ query: async () => ({ rows: [
      { n: schemaVersion, first: 1, v: schemaVersion }] }) });
  } });
  assert.deepEqual(await readiness(arrayDb),
    { ready: false, migrations: 0 });
  assert.equal(tx, 0);
  const arrayClient = { transaction: async (fn) => fn(
    arrayWith({ query: async () => ({ rows: [
      { n: schemaVersion, first: 1, v: schemaVersion }] }) })) };
  assert.deepEqual(await readiness(arrayClient),
    { ready: false, migrations: 0 });
  const arrayRow = { transaction: async (fn) => fn({
    query: async () => ({ rows: [arrayWith(
      { n: schemaVersion, first: 1, v: schemaVersion })] }) }) };
  assert.deepEqual(await readiness(arrayRow),
    { ready: false, migrations: 0 });
  const good = { transaction: async (fn) => fn({
    query: async () => ({ rows: [
      { n: schemaVersion, first: 1, v: schemaVersion }] }) }) };
  assert.deepEqual(await readiness(good),
    { ready: true, migrations: schemaVersion });
});

test("workers: shapeless stage wiring never runs", async () => {
  for (const shape of [arrayWith, fnWith]) {
    const calls = { tx: 0, dispatch: 0, claim: 0, cleanup: 0,
      notify: 0, validate: 0 };
    const w = workers({
      database: shape({ transaction: async () => {
        calls.tx++; return 0;
      } }),
      scheduled: shape({ dispatchDue: async () => {
        calls.dispatch++; return [];
      } }),
      reminders: shape({ claimDue: async () => {
        calls.claim++; return [];
      } }),
      cleanup: shape({ runOnce: async () => {
        calls.cleanup++; return {};
      } }),
      reminderDispatch: shape({
        validateReminder: async () => {
          calls.validate++; return true;
        },
        notify: async () => { calls.notify++; },
      }),
      clock: () => NOW,
    });
    await assert.rejects(w.runOnce({}));
    assert.deepEqual(calls, { tx: 0, dispatch: 0, claim: 0,
      cleanup: 0, notify: 0, validate: 0 });
  }
});

test("rpc/inbox: shapeless session/flags/facade/deliveryApi",
  async () => {
    const ACCESS = "A".repeat(43);
    const admission = async () =>
      ({ accountId: UUID, deviceId: UUID });
    for (const shape of [arrayWith, fnWith]) {
      let gets = 0;
      const get = async () => { gets++; return { ok: "poll" }; };
      // Shapeless sub-facade.
      let handler = rpc(
        { admissionIdentity: admission, polls: shape({ get }) },
        { opEnabled: () => true });
      let res = await handler(ACCESS,
        { version: 1, op: "poll_get", data: {} });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, "unavailable");
      // Shapeless session container.
      handler = rpc(shape({ admissionIdentity: admission,
        polls: { get } }), { opEnabled: () => true });
      res = await handler(ACCESS,
        { version: 1, op: "poll_get", data: {} });
      // Admission identity is shapeless too: sign_in.
      assert.equal(res.status, 401);
      // Shapeless flags container must not enable the op.
      handler = rpc({ admissionIdentity: admission,
        polls: { get } }, shape({ opEnabled: () => true }));
      res = await handler(ACCESS,
        { version: 1, op: "poll_get", data: {} });
      assert.equal(res.status, 403);
      assert.equal(gets, 0, "shapeless wiring dispatched");
      // Shapeless inbox deliveryApi sync never fabricates pages.
      let syncs = 0;
      const running = { transaction: async (fn) =>
        fn({ query: async () => ({ rows: [] }) }) };
      await assert.rejects(
        inbox(running, resolve, shape({ sync: async () => {
          syncs++; return { events: [], rev: 0, floor: 0,
            next: 0 };
        } })).syncAll("a", { cursors: {}, waitMs: 0 }),
        code("unavailable"));
      assert.equal(syncs, 0);
    }
    // Plain wiring still dispatches.
    const handler = rpc({ admissionIdentity: admission,
      polls: { get: async () => ({ ok: "poll" }) } },
      { opEnabled: () => true });
    const res = await handler(ACCESS,
      { version: 1, op: "poll_get", data: {} });
    assert.equal(res.status, 200);
    assert.equal(res.body.result.ok, "poll");
  });

test("validateReminderJob: shapeless db/availability/job/result",
  async () => {
    const job = { planId: UUID, revision: 1, accountId: UUID,
      offsetMinutes: 10, at: NOW };
    for (const shape of [arrayWith, fnWith]) {
      const c = recording(shape);
      const validate = validateReminderJob(
        { database: c.db, clock: () => NOW });
      assert.equal(await validate(job), false);
      assert.equal(c.calls.tx, 0);
      // Shapeless availability: wired-but-unreadable quiet
      // check validates false, never dispatches.
      let quietCalls = 0;
      const ok = recording(plain);
      const v2 = validateReminderJob({ database: ok.db,
        clock: () => NOW,
        availability: shape({ quietInfo: async () => {
          quietCalls++; return { quiet: false, until: null };
        } }) });
      assert.equal(await v2(job), false);
      assert.equal(quietCalls, 0);
      // Shapeless job fields are not a validated job.
      const ok2 = recording(plain);
      const v3 = validateReminderJob(
        { database: ok2.db, clock: () => NOW });
      assert.equal(await v3(shape({ ...job })), false);
      assert.equal(ok2.calls.tx, 0);
      // Shapeless quiet result is not a deferral/dispatch
      // decision: fail closed false.
      const v4 = validateReminderJob({
        database: { transaction: async () => true },
        clock: () => NOW,
        availability: { quietInfo: async () =>
          shape({ quiet: true, until: NOW + 60_000 }) } });
      assert.equal(await v4(job), false);
      // Shapeless worker job fence settles nothing.
      const ok3 = recording(plain);
      const worker = reminderWorker(ok3.db, () => NOW);
      assert.equal(await worker.markSent(shape(
        { jobId: UUID, claimedAt: NOW, at: NOW,
          offsetMinutes: 10, attempts: 0 })), false);
      assert.equal(ok3.calls.tx, 0);
    }
    // Plain wiring still validates.
    const validate = validateReminderJob({
      database: { transaction: async () => true },
      clock: () => NOW,
      availability: { quietInfo: async () =>
        ({ quiet: false, until: null }) } });
    assert.equal(await validate(job), true);
  });
