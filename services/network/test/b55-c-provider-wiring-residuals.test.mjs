// B55-C: provider/auth/MLS/media/push/calling wiring
// residuals not fixed in B53-C/B54-C -- delivery (MLS
// envelope append/sync), scheduled queue (dispatch into
// delivery), invisible-call preference, refresh limiter
// (auth admission), transfer object store + notification
// queue (media/push prototypes), database postgres/migrate
// wiring, scheduled pure dispatch helpers. Wiring is
// snapshotted/pinned exactly once; swapping or flipping it
// after construction is inert; unreadable wiring fails
// closed with the pinned error, never raw and never a
// synthetic/mock fallback. Test doubles only; no provider,
// credential or crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { delivery } from "../delivery.mjs";
import { scheduledQueue, scheduleJob, dueJobs,
  dispatchDecision, cancelJob, rescheduleJob }
  from "../scheduled.mjs";
import { invisibleCallService } from "../invisible-call.mjs";
import { createRefreshLimiter } from "../refresh-limiter.mjs";
import { memoryObjectStore, notificationQueue }
  from "../transfer.mjs";
import { postgres, migrate } from "../database.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = (c) => (e) => e?.code === c;
const NOW = Date.now();
const fakeDb = (rows = []) => ({
  transaction: async (fn) =>
    fn({ query: async () => ({ rows }) }),
});
const evilSwap = (db) => {
  let evil = 0;
  db.transaction = async () => { evil++; throw new Error("EVIL"); };
  return () => evil;
};
const throwing = (field) => Object.defineProperty({}, field,
  { get() { throw new Error("RAW"); } });

test("delivery: pinned tx/resolve, snapshot options, input getters",
  async () => {
    const db = fakeDb();
    const api = delivery(db,
      async () => ({ accountId: uuid(1), deviceId: uuid(2) }));
    const evil = evilSwap(db);
    // Pinned transaction runs; authorize then refuses the
    // empty fake rows as sign_in, never EVIL.
    await assert.rejects(api.sync("x", { room: uuid(3) }),
      code("sign_in"));
    assert.equal(evil(), 0);
    // Throwing digestEnabled getter / shapeless options:
    // construction survives with digest off, never raw.
    assert.ok(delivery(fakeDb(), async () => ({}),
      throwing("digestEnabled")));
    assert.ok(delivery(fakeDb(), async () => ({}), null));
    // Shapeless database / resolve: pinned codes, never raw.
    await assert.rejects(
      delivery({}, async () => ({})).sync("x", { room: uuid(3) }),
      code("unavailable"));
    await assert.rejects(
      delivery(fakeDb(), "nope").sync("x", { room: uuid(3) }),
      code("sign_in"));
    // Throwing input getter on sync/read/history/remove:
    // pinned invalid_request (append parity, B52-A).
    const ok = delivery(fakeDb(), async () => ({}));
    await assert.rejects(ok.sync("x",
      Object.defineProperty({ room: uuid(3) }, "after",
        { get() { throw new Error("RAW"); } })),
      code("invalid_request"));
    await assert.rejects(ok.read("x", throwing("room")),
      code("invalid_request"));
    await assert.rejects(ok.history("x", throwing("room")),
      code("invalid_request"));
    await assert.rejects(ok.remove("x", throwing("room")),
      code("invalid_request"));
  });

test("scheduled: pinned wiring, broken clock, principal/data once",
  async () => {
    const db = fakeDb();
    const q = scheduledQueue(db,
      async () => ({ accountId: uuid(1), deviceId: uuid(2) }),
      () => NOW);
    const evil = evilSwap(db);
    assert.deepEqual(await q.list("x"), []);
    assert.equal(evil(), 0);
    // Shapeless wiring: pinned codes, never raw.
    await assert.rejects(scheduledQueue({}, async () => ({}),
      () => NOW).list("x"), code("unavailable"));
    await assert.rejects(scheduledQueue(fakeDb(), "nope",
      () => NOW).list("x"), code("sign_in"));
    // Throwing / non-function clock: pinned refusals.
    const sendAt = new Date(NOW + 60_000).toISOString();
    const job = { room: uuid(3), clientId: uuid(4),
      envelope: "aGVsbG8", sendAt };
    await assert.rejects(scheduledQueue(fakeDb(),
      async () => ({}), () => { throw new Error("RAW"); })
      .schedule("x", job), code("invalid_request"));
    await assert.rejects(scheduledQueue(fakeDb(),
      async () => ({}), "nope").dispatchDue(), /invalid clock/);
    await assert.rejects(scheduledQueue(fakeDb(),
      async () => ({}), () => { throw new Error("RAW"); })
      .dispatchDue(), /invalid clock/);
    // Flipping data getters: the validated snapshot is what
    // is stored; a later evil envelope/room never inserts.
    const inserts = [];
    const capDb = { transaction: async (fn) => fn({
      query: async (sql, params) => {
        if (sql.includes("INSERT")) {
          inserts.push(params);
          return { rows: [{ id: uuid(9), room_id: params[3],
            revision: 1, client_id: params[5],
            send_at: params[8], status: "pending",
            attempts: 0, failure: null }] };
        }
        if (sql.includes("count(*)")) return { rows: [{ n: 0 }] };
        if (sql.includes("orbit_rooms"))
          return { rows: [{ revision: 1 }] };
        if (sql.includes("orbit_members"))
          return { rows: [{ joined_after: 0 }] };
        return { rows: [] };
      } }) };
    let envReads = 0, roomReads = 0;
    const flipData = { clientId: uuid(4), sendAt,
      get room() { return ++roomReads === 1 ? uuid(3) : "evil"; },
      get envelope() {
        return ++envReads === 1 ? "aGVsbG8" : "!!!evil!!!";
      } };
    let principalReads = 0;
    const flipPrincipal = Object.defineProperties(
      { deviceId: uuid(2) },
      { accountId: { get() {
        return uuid(++principalReads);
      } } });
    const flipQ = scheduledQueue(capDb,
      async () => flipPrincipal, () => NOW);
    const saved = await flipQ.schedule("x", flipData);
    assert.equal(saved.status, "pending");
    assert.equal(envReads, 1);
    assert.equal(roomReads, 1);
    assert.equal(principalReads, 1);
    assert.equal(inserts[0][1], uuid(1)); // account
    assert.equal(inserts[0][3], uuid(3)); // room
    assert.equal(inserts[0][6], "aGVsbG8"); // envelope
    // Throwing data getter: pinned invalid_request.
    await assert.rejects(q.schedule("x", throwing("room")),
      code("invalid_request"));
  });

test("invisible-call: pinned tx/resolve, shapeless wiring",
  async () => {
    const db = fakeDb();
    const svc = invisibleCallService(db,
      async () => ({ accountId: uuid(1), deviceId: uuid(2) }),
      () => NOW);
    const evil = evilSwap(db);
    assert.deepEqual(await svc.get("x"),
      { invisible: false, joinMuted: true, version: 0,
        clientAt: null });
    assert.equal(evil(), 0);
    await assert.rejects(invisibleCallService({},
      async () => ({}), () => NOW).get("x"), code("unavailable"));
    await assert.rejects(invisibleCallService(fakeDb(), "nope",
      () => NOW).get("x"), code("sign_in"));
  });

test("refresh limiter: snapshot options, broken clock denies",
  () => {
    assert.throws(() => createRefreshLimiter(throwing("clock")),
      { name: "TypeError",
        message: "Invalid refresh limiter configuration" });
    assert.throws(() => createRefreshLimiter(null),
      { name: "TypeError",
        message: "Invalid refresh limiter configuration" });
    // Throwing clock: admission denied, never a raw crash
    // in the auth refresh path.
    assert.equal(createRefreshLimiter(
      { clock: () => { throw new Error("RAW"); } }).allow("t"),
      false);
    // Options read exactly once.
    let reads = 0;
    const limiter = createRefreshLimiter(
      { get perToken() { return ++reads === 1 ? 1 : 999; } });
    assert.equal(reads, 1);
    assert.equal(limiter.allow("t"), true);
    assert.equal(limiter.allow("t"), false);
  });

test("transfer/queue: snapshot options, broken clock, one reading",
  () => {
    assert.throws(() => memoryObjectStore(throwing("clock")),
      code("invalid_request"));
    assert.throws(() => memoryObjectStore(null),
      code("invalid_request"));
    assert.throws(() => notificationQueue(throwing("clock")),
      code("invalid_request"));
    assert.throws(() => notificationQueue(null),
      code("invalid_request"));
    // Throwing clock: pinned unavailable / empty drain.
    const broken = memoryObjectStore(
      { clock: () => { throw new Error("RAW"); } });
    assert.throws(() => broken.sweep(), code("unavailable"));
    const brokenQ = notificationQueue(
      { clock: () => { throw new Error("RAW"); } });
    assert.throws(() => brokenQ.enqueue("a", "k", "call"),
      code("unavailable"));
    assert.deepEqual(brokenQ.drain("a"), []);
    // Throwing begin argument getter: pinned invalid_request.
    assert.throws(() => memoryObjectStore().forOwner("a")
      .begin(throwing("sizeBytes")), code("invalid_request"));
    assert.throws(() => memoryObjectStore().forOwner("a")
      .begin(null), code("invalid_request"));
    // One clock reading per begin: sweep and expiry agree,
    // so a flipping clock cannot mint an already-dead object
    // that still holds quota.
    let calls = 0;
    const store = memoryObjectStore(
      { clock: () => (++calls === 1 ? NOW : NOW - 30 * 60_000) });
    const handle = store.forOwner("a");
    const begun = handle.begin({ sizeBytes: 10, ttlMs: 60_000 });
    assert.equal(calls, 1);
    assert.equal(handle.status(begun.id).expiresAt, NOW + 60_000);
  });

test("database: snapshot postgres options, pinned migrate tx",
  async () => {
    assert.throws(() => postgres(
      "postgres://u@localhost/db", throwing("schema")),
      /options/i);
    // Swapping transaction after migrate() is called (while
    // migration files load) cannot retarget the migration.
    const db = fakeDb();
    let ran = 0;
    // Every version already applied.
    db.transaction = async (fn) => {
      ran++;
      return fn({ query: async (sql, params) =>
        // B97-B: ledger read now also selects checksum.
        sql.includes("FROM orbit_migrations WHERE version=$1")
          ? { rows: [{ version: params[0] }] } : { rows: [] } });
    };
    const pending = migrate(db);
    const evil = evilSwap(db);
    await pending;
    assert.equal(ran, 1);
    assert.equal(evil(), 0);
    // Shapeless / unreadable wiring: pinned refusal, not raw.
    await assert.rejects(migrate({}), /migration.*unavailable/i);
    await assert.rejects(migrate(throwing("transaction")),
      /migration.*unavailable/i);
  });

test("scheduled pure helpers: snapshot-once, unreadable fails closed",
  () => {
    const job = { id: "j1", room: "r1", rev: 1, clientId: "c1",
      envelope: "aGVsbG8", sendAt: NOW + 60_000 };
    assert.throws(() => scheduleJob(throwing("id"), NOW),
      /invalid_job/);
    // dispatchDecision reads job/roomState exactly once: a
    // flipping rev cannot validate one revision and send
    // against another.
    let revReads = 0;
    const flipJob = { status: "pending", room: "r1",
      sendAt: NOW - 1,
      get rev() { return ++revReads === 1 ? 1 : 2; } };
    assert.deepEqual(dispatchDecision(flipJob,
      { room: "r1", closed: false, member: true, rev: 1 }, NOW),
      { action: "send" });
    assert.equal(revReads, 1);
    assert.deepEqual(dispatchDecision(throwing("status"),
      { room: "r1", closed: false, member: true, rev: 1 }, NOW),
      { action: "fail", reason: "invalid_time" });
    // dueJobs: one snapshot per job; unreadable job is never
    // due, flipping sendAt cannot reorder past the snapshot.
    let sendReads = 0;
    const due = dueJobs([
      { id: "a", status: "pending",
        get sendAt() { return ++sendReads === 1 ? NOW - 5 : NOW + 5; } },
      throwing("status"),
      { id: "b", status: "pending", sendAt: NOW - 1 },
    ], NOW);
    assert.deepEqual(due.map((j) => j.id), ["a", "b"]);
    assert.equal(sendReads, 1);
    // cancel/reschedule snapshot the job once.
    let statusReads = 0;
    const cancellable = { ...job,
      get status() { return ++statusReads === 1 ? "pending" : "sent"; } };
    assert.equal(cancelJob(cancellable).status, "cancelled");
    assert.equal(statusReads, 1);
    assert.throws(() => rescheduleJob(throwing("status"),
      NOW + 120_000, NOW), /not_pending/);
  });
