// B53-C: B52-C residual provider-wiring hardening --
// auth-ceremony intrinsic call + pinned database, sessions
// clock snapshot, enrollment/device-approval transaction
// pin, attachments/reminders/workers wiring snapshot, and
// TypedArray accessor intrinsic-call uniformity. A value
// validated once must be the value used; swapping/flipping
// wiring after construction must be inert; unreadable
// wiring fails closed with the pinned error, never raw and
// never a synthetic/lab fallback. Test doubles only; no
// provider, credential or crypto claim, gates unchanged
// (default OFF, 0/56 promoted).
import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { createAuthCeremony, AuthUnavailableError }
  from "../auth-ceremony.mjs";
import { sessions } from "../sessions.mjs";
import { enrollment } from "../enrollment.mjs";
import { deviceApprovals } from "../device-approval.mjs";
import { attachments } from "../attachments.mjs";
import { createReminderDispatcher, validateReminderJob,
  reminderWorker, planReminders, reminderStillValid }
  from "../reminders.mjs";
import { workers } from "../workers.mjs";
import { calculateJwkThumbprint } from "jose";
import { copyPushVaultKey } from "../push-vault.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = (c) => (e) => e?.code === c;
const NOW = 1_700_000_000_000;
const ACCESS = "A".repeat(43);
const fakeDb = (rows = []) => ({
  transaction: async (fn) =>
    fn({ query: async () => ({ rows }) }),
});

test("ceremony: intrinsic call, pinned database, broken clock", async () => {
  const begin = async () => "orig";
  // B74-A stale-fixture fix: B73-C refuses an op with
  // extra own properties, so poison .call through the
  // prototype chain instead of an own property; the
  // intrinsic-call assertion is unchanged.
  const beginProto = Object.create(Function.prototype);
  beginProto.call = () => "EVIL";
  Object.setPrototypeOf(begin, beginProto);
  const db = { transaction: async () => "orig-tx" };
  let seenTx = null;
  const ceremony = createAuthCeremony(db, {
    fixture: true, env: { ADDA_MODE: "lab" }, clock: () => NOW,
    loadEnrollment: async (pinned) => {
      seenTx = await pinned.transaction();
      return { begin };
    },
  });
  db.transaction = async () => "EVIL-tx";
  assert.equal(await ceremony.begin("spki", "sample"), "orig");
  assert.equal(seenTx, "orig-tx");
  const throwing = async () => "orig";
  const throwingProto = Object.create(Function.prototype);
  throwingProto.call = () => {
    throw new Error("raw-call-boom");
  };
  Object.setPrototypeOf(throwing, throwingProto);
  const ceremony2 = createAuthCeremony({}, {
    fixture: true, env: { ADDA_MODE: "lab" }, clock: () => NOW,
    loadEnrollment: async () => ({ begin: throwing }),
  });
  assert.equal(await ceremony2.begin("spki", "sample"), "orig");
  // Explicit non-function clock: broken clock, 503, no
  // silent fall back to the real clock / discovery.
  const badClock = createAuthCeremony({}, {
    fixture: true, env: { ADDA_MODE: "lab" }, clock: "x",
    loadEnrollment: async () => ({ begin: async () => "orig" }),
  });
  await assert.rejects(badClock.begin("spki", "sample"),
    (e) => e instanceof AuthUnavailableError && e.status === 503);
});

test("sessions: clock snapshot, broken clock denies sign_in", async () => {
  for (const clock of [null, "x", {},
      () => { throw new Error("raw-clock-boom"); },
      () => "123", () => NaN]) {
    const s = sessions(fakeDb(), clock);
    await assert.rejects(s.scope(ACCESS), code("sign_in"));
  }
  // A sane clock still constructs and reaches the database.
  let tx = "none";
  const db = { transaction: async (fn) => {
    tx = "orig";
    return fn({ query: async () => ({ rows: [] }) });
  } };
  const s = sessions(db, () => NOW);
  await assert.rejects(s.scope(ACCESS), code("sign_in"));
  assert.equal(tx, "orig");
});

test("auth: enrollment/device-approval transaction pinned", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec",
    { namedCurve: "P-256" });
  const spki = publicKey.export({ format: "der", type: "spki" })
    .toString("base64url");
  let tx = "none";
  const db = { transaction: async (fn) => {
    tx = "orig";
    return fn({ query: async () => ({ rows: [] }) });
  } };
  const auth = await enrollment(db,
    { fixture: true, env: { ADDA_MODE: "lab" } });
  const begun = await auth.begin(spki, "Rokib");
  db.transaction = async () => {
    tx = "EVIL"; throw new Error("evil-tx");
  };
  const signature = sign("sha256", Buffer.from(begun.challenge),
    privateKey).toString("base64url");
  await assert.rejects(
    auth.finish(begun.handle, begun.url, signature),
    code("sign_in"));
  assert.equal(tx, "orig");
  // Throwing transaction getter: begin still works (no db),
  // finish refuses sign_in, never raw.
  const db2 = {};
  Object.defineProperty(db2, "transaction",
    { get() { throw new Error("raw-tx-getter"); } });
  const auth2 = await enrollment(db2,
    { fixture: true, env: { ADDA_MODE: "lab" } });
  const begun2 = await auth2.begin(spki, "Rokib");
  const signature2 = sign("sha256", Buffer.from(begun2.challenge),
    privateKey).toString("base64url");
  await assert.rejects(
    auth2.finish(begun2.handle, begun2.url, signature2),
    code("sign_in"));

  let tx3 = "none";
  const db3 = { transaction: async (fn) => {
    tx3 = "orig";
    return fn({ query: async () => ({ rows: [] }) });
  } };
  const approvals = deviceApprovals(db3, () => NOW);
  db3.transaction = async () => {
    tx3 = "EVIL"; return { id: uuid(9) };
  };
  // B80: B78-B binds key to its JWK thumbprint; a real pair
  // reaches the pinned transaction (was {}/"thumb", which
  // now fails before transact and never exercises the pin).
  const thumb = await calculateJwkThumbprint(
    publicKey.export({ format: "jwk" }));
  await assert.rejects(approvals.request(
    { issuer: "i", subject: "s" }, publicKey, thumb, NOW + 60_000),
    code("sign_in"));
  assert.equal(tx3, "orig");
  const approvals2 = deviceApprovals(db2, () => NOW);
  await assert.rejects(approvals2.request(
    { issuer: "i", subject: "s" }, publicKey, thumb, NOW + 60_000),
    code("sign_in"));
});

test("attachments: options snapshot + transaction pinned", async () => {
  const resolve = async () =>
    ({ accountId: uuid(1), deviceId: uuid(2) });
  // Throwing option getters: construction fail-closed
  // (media enabled-but-no-store), never raw.
  assert.doesNotThrow(() => attachments(fakeDb(), resolve,
    () => NOW,
    { get mediaEnabled() { throw new Error("raw"); } }));
  assert.doesNotThrow(() => attachments(fakeDb(), resolve,
    () => NOW,
    { get redeemReplayMs() { throw new Error("raw"); } }));
  assert.doesNotThrow(() => attachments(fakeDb(), resolve,
    () => NOW, "media"));
  let tx = "none";
  const db = { transaction: async (fn) => {
    tx = "orig";
    return fn({ query: async () => ({ rows: [] }) });
  } };
  const att = attachments(db, resolve, () => NOW);
  db.transaction = async () => {
    tx = "EVIL"; return { evil: true };
  };
  await assert.rejects(att.list(ACCESS, { room: uuid(3) }),
    (e) => e.code !== undefined);
  assert.equal(tx, "orig");
  // Shapeless database/resolve and throwing clock fail
  // closed unavailable, never raw.
  const att2 = attachments(null, null, () => NOW);
  await assert.rejects(att2.list(ACCESS, { room: uuid(3) }),
    code("unavailable"));
  assert.equal(await att2.authorizeMedia({}), false);
  const att3 = attachments(fakeDb(), resolve,
    () => { throw new Error("raw-clock"); });
  await assert.rejects(att3.list(ACCESS, { room: uuid(3) }),
    (e) => e.code !== undefined &&
      !/raw-clock/.test(e.message));
});

test("reminders: wiring/job snapshot, pinned tx/quiet", async () => {
  assert.throws(() => createReminderDispatcher({
    get provider() { throw new Error("raw-provider"); },
    pushTokens: { targets: async () => [] },
  }), /synthetic provider/);
  assert.doesNotThrow(() => validateReminderJob({
    get database() { throw new Error("raw-db"); },
  }));
  const db = { transaction: async (fn) => fn({
    query: async (sql) => sql.includes("orbit_meetups")
      ? { rows: [{ room_id: uuid(3),
          starts_at: new Date(NOW + 30 * 60000),
          cancelled_at: null, revision: 1,
          room_revision: 1, closed: false }] }
      : { rows: [{ x: 1 }] },
  }) };
  const availability = {
    quietInfo: async () => ({ quiet: false, until: null }) };
  const validate = validateReminderJob(
    { database: db, availability, clock: () => NOW });
  availability.quietInfo = async () =>
    ({ quiet: true, until: null });
  let reads = 0, quietAccount = null;
  const job = { planId: uuid(4), revision: 1,
    offsetMinutes: 30, at: NOW };
  Object.defineProperty(job, "accountId", { get() {
    reads++; return reads === 1 ? uuid(1) : uuid(9);
  } });
  assert.equal(await validate(job), true);
  assert.equal(reads, 1);
  const validate2 = validateReminderJob({ database: db,
    clock: () => { throw new Error("raw-clock"); } });
  assert.equal(await validate2({ ...job, accountId: uuid(1) }),
    false);
  // reminderWorker transaction pinned + broken clock pinned.
  let tx = "none";
  const db2 = { transaction: async (fn) => {
    tx = "orig";
    return fn({ query: async () => ({ rows: [] }) });
  } };
  const worker = reminderWorker(db2, () => NOW);
  db2.transaction = async () => { tx = "EVIL"; return []; };
  assert.deepEqual(await worker.claimDue(NOW), []);
  assert.equal(tx, "orig");
  const worker2 = reminderWorker(db2,
    () => { throw new Error("raw-clock"); });
  await assert.rejects(worker2.claimDue(), /invalid clock/);
  // Planner snapshot: flipping plan/account getters.
  let planReads = 0;
  const plan = { revision: 1, startsAt: NOW + 3600_000,
    confirmed: true, cancelled: false };
  Object.defineProperty(plan, "id", { get() {
    planReads++; return planReads === 1 ? "plan-a" : "plan-b";
  } });
  const jobs = planReminders(plan,
    [{ accountId: uuid(1), going: true, muted: false }], NOW);
  assert.ok(jobs.length > 0 &&
    jobs.every((j) => j.planId === "plan-a"));
  assert.equal(reminderStillValid(
    { ...jobs[0] },
    { id: "plan-a", revision: 1, startsAt: NOW + 3600_000,
      confirmed: true, cancelled: false },
    { accountId: uuid(1), going: true, muted: false },
    jobs[0].at), true);
  void quietAccount;
});

test("workers: wiring snapshot, sweeps copy, result snapshot", async () => {
  const db = fakeDb();
  assert.throws(() => workers({
    get database() { throw new Error("raw-db"); },
    scheduled: { dispatchDue: async () => [] },
    reminders: { claimDue: async () => [] },
  }), /workers options must be an object/);
  let swept = "none", dispatched = "orig";
  const sweeps = [async () => 0];
  const scheduled = { dispatchDue: async () => [] };
  const w = workers({ database: db, scheduled,
    reminders: { claimDue: async () => [] },
    sweeps, clock: () => NOW });
  sweeps.push(async () => { swept = "EVIL"; return 1; });
  scheduled.dispatchDue = async () => {
    dispatched = "EVIL"; return [];
  };
  const result = await w.runOnce({});
  assert.equal(swept, "none");
  assert.equal(dispatched, "orig");
  assert.equal(result.swept, 0);
  await assert.rejects(w.runOnce({
    get notify() { throw new Error("raw-notify"); },
  }), /workers runOnce options invalid/);
  // Notify result flip: suppressed snapshot settles skipped.
  let settled = "none";
  const reminders = {
    claimDue: async () => [{ jobId: "j1" }],
    markSkipped: async () => { settled = "skipped"; return true; },
    markSent: async () => { settled = "sent"; return true; },
  };
  let resultReads = 0;
  const w2 = workers({ database: db,
    scheduled: { dispatchDue: async () => [] },
    reminders, clock: () => NOW });
  const tick = await w2.runOnce({
    validateReminder: async () => true,
    notify: async () => {
      const out = { sent: 1 };
      Object.defineProperty(out, "suppressed", { get() {
        resultReads++;
        return resultReads === 1 ? "no_targets" : undefined;
      } });
      return out;
    },
  });
  assert.equal(settled, "skipped");
  assert.equal(tick.remindersSkipped, 1);
  assert.equal(resultReads, 1);
});

test("typed-array accessor: intrinsic call uniformity", () => {
  const typedArray = Object.getPrototypeOf(Uint8Array).prototype;
  const getter =
    Object.getOwnPropertyDescriptor(typedArray, "byteLength").get;
  getter.call = () => { throw new Error("raw-getter-call"); };
  try {
    const key = copyPushVaultKey(new Uint8Array(32).fill(7));
    assert.ok(Buffer.isBuffer(key) && key.length === 32);
    assert.equal(copyPushVaultKey(new Uint8Array(16)), null);
  } finally { delete getter.call; }
});
