// B5-B adversarial next: AA1-AA6 (see REPORT.md). Embedded
// PGlite/pure/SQLite only; flags off, synthetic. No push/device/
// production claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { meetups } from "../meetups.mjs";
import { chatControls } from "../chat-controls.mjs";
import { availabilityService } from "../availability.mjs";
import { reminderWorker } from "../reminders.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { store } from "../../identity/store.mjs";

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const code = (e) => e.code;

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), C = uuid();
  const dA = uuid(), dB = uuid(), dC = uuid();
  const room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[A, dA], [B, dB], [C, dC]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev, id]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, A]);
    for (const id of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [A, B].sort());
  });
  const principals = { A: { accountId: A, deviceId: dA },
    B: { accountId: B, deviceId: dB }, C: { accountId: C, deviceId: dC } };
  return { db, A, B, C, dA, dB, room,
    resolve: async (_db, a) => principals[a] };
}

test("AA1 meetup cancel cannot read a retired-revision meetup",
  async (t) => {
    const { db, A, C, room, resolve } = await fixture(t);
    const mu = meetups(db, resolve, () => NOW);
    const m = await mu.create("A", { room,
      startsAt: iso(NOW + 86400_000),
      title: "SecretTitle", location: "SecretPlace" });
    // Roster moves twice: C joins, then becomes owner. The
    // meetup is retired for everyone (list is empty).
    await db.transaction(async (c) => {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, C]);
      await c.query("UPDATE orbit_rooms SET owner=$2,revision=3 WHERE id=$1",
        [room, C]);
    });
    assert.deepEqual(await mu.list("C", { room }), []);
    // Pre-fix: cancel returned the plaintext title/location.
    await assert.rejects(mu.cancel("C", { id: m.id }),
      (e) => code(e) === "unavailable");
    await assert.rejects(mu.cancel("A", { id: m.id }),
      (e) => code(e) === "unavailable");
    // Current-revision cancel still works for the creator.
    const live = await mu.create("C", { room,
      startsAt: iso(NOW + 2 * 86400_000), title: "Live" });
    const cancelled = await mu.cancel("C", { id: live.id });
    assert.equal(cancelled.title, "Live");
    assert.ok(cancelled.cancelledAt);
    void A;
  });

test("AA2 unsave works after removal from the room", async (t) => {
  const { db, A, B, dB, room, resolve } = await fixture(t);
  const eventId = uuid();
  await db.transaction(async (c) => {
    await c.query(`INSERT INTO orbit_events(room_id,seq,id,sender,
        device_id,client_id,revision,envelope,kind)
      VALUES($1,1,$2,$3,$4,$5,1,'aGVsbG8','message')`,
      [room, eventId, B, dB, uuid()]);
    await c.query("UPDATE orbit_rooms SET last_seq=1 WHERE id=$1", [room]);
  });
  const cc = chatControls(db, resolve, () => NOW);
  assert.equal((await cc.save("A",
    { room, eventId, saved: true })).saved, true);
  await db.transaction((c) => c.query(
    "UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
    [room, A]));
  // Pre-fix: unavailable, and the row kept consuming the cap.
  assert.deepEqual(await cc.save("A", { room, eventId, saved: false }),
    { eventId, saved: false });
  const { rows } = await db.transaction((c) => c.query(
    "SELECT count(*)::int AS n FROM orbit_saved_messages WHERE account_id=$1",
    [A]));
  assert.equal(rows[0].n, 0);
  // Unsave is idempotent and cannot touch another account's row.
  assert.equal((await cc.save("A",
    { room, eventId, saved: false })).saved, false);
});

test("AA3 availability NaN clock: friends fail closed, disconnect recovers",
  async (t) => {
    const { db, B, resolve } = await fixture(t);
    let clockMs = NOW;
    const av = availabilityService(db, resolve, () => clockMs);
    await av.set("B", { status: "busy", ttlMinutes: 60,
      quietStart: 0, quietEnd: 60 });
    clockMs = NaN;
    // Pre-fix: expired-as-live read, or RangeError with a
    // quiet window.
    await assert.rejects(av.friends("A"),
      (e) => code(e) === "unavailable");
    av.disconnect(B);
    // The NaN tombstone is bounded by the entry expiry
    // (NOW+60m), not permanent: once past it, a fresh set
    // applies again.
    clockMs = NOW + 3600_000 + 1000;
    const applied = await av.set("B", { status: "away",
      ttlMinutes: 60, clientAt: NOW + 3600_000 + 500 });
    assert.equal(applied.status, "away");
    av.disconnect(B);
    assert.ok(av.sweep(NOW + 10 * 365 * 86400_000) >= 0);
    // After a finite disconnect the tombstone is the disconnect
    // stamp, so a fresh clientAt applies.
    const again = await av.set("B", { status: "busy", ttlMinutes: 5,
      clientAt: NOW + 3600_000 + 2000 });
    assert.equal(again.status, "busy");
  });

test("AA4 reminder deferral cannot park a job past its window",
  async (t) => {
    const { db, A } = await fixture(t);
    const rw = reminderWorker(db, () => NOW);
    await db.transaction((c) => c.query(
      `INSERT INTO orbit_reminder_jobs(job_id,plan_id,revision,
         account_id,offset_minutes,at,status,claimed_at)
       VALUES('job-aa4','plan',1,$1,10,$2,'claimed',$3)`,
      [A, new Date(NOW - 60_000), new Date(NOW)]));
    const job = { jobId: "job-aa4", claimedAt: NOW,
      at: NOW - 60_000, offsetMinutes: 10 };
    // Pre-fix: true, and the row stayed pending for 10 years.
    assert.equal(await rw.defer(job, NOW + 10 * 365 * 86400_000), false);
    assert.equal(await rw.defer(job, NOW + 60_000), true);
    // A pre-existing far-future deferral is stale-skipped once
    // the dispatch window has passed.
    await db.transaction((c) => c.query(
      `UPDATE orbit_reminder_jobs SET status='pending',
         next_attempt_at=$1 WHERE job_id='job-aa4'`,
      [new Date(NOW + 10 * 365 * 86400_000)]));
    assert.deepEqual(await rw.claimDue(NOW + 3600_000), []);
    const { rows } = await db.transaction((c) => c.query(
      "SELECT status FROM orbit_reminder_jobs WHERE job_id='job-aa4'"));
    assert.equal(rows[0].status, "skipped");
  });

test("AA5 identity block needs no friendship; unblock validates id",
  () => {
    const st = store(":memory:", () => NOW);
    try {
      const u1 = st.account("iss", "s1", "One");
      const u2 = st.account("iss", "s2", "Two");
      const reg = st.register(u1.id,
        { id: "cred1", publicKey: Buffer.from([1, 2, 3]), counter: 0 },
        "phone");
      // Pre-fix: 403 unavailable (not friends yet).
      assert.deepEqual(
        st.mutate(reg.tokens.access, { op: "block", id: u2.id }), {});
      assert.deepEqual(st.state(reg.tokens.access).blocked
        .map((b) => b.id), [u2.id]);
      // Unknown target still refuses (no unbounded block rows).
      assert.throws(() => st.mutate(reg.tokens.access,
        { op: "block", id: uuid() }), (e) => e.status === 403);
      // Pre-fix: opaque SQLite TypeError.
      assert.throws(() => st.mutate(reg.tokens.access,
        { op: "unblock", id: {} }), (e) => e.status === 400);
      assert.deepEqual(
        st.mutate(reg.tokens.access, { op: "unblock", id: u2.id }), {});
    } finally { st.close(); }
  });

test("AA6 scheduled reschedule resets the retry budget", async (t) => {
  const { db, A, dA, room, resolve } = await fixture(t);
  const sq = scheduledQueue(db, resolve, () => NOW);
  const id = uuid();
  await db.transaction((c) => c.query(
    `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,
       revision,client_id,envelope,send_at,status,attempts,failure)
     VALUES($1,$2,$3,$4,1,$5,'aGVsbG8',$6,'pending',4,'internal_error')`,
    [id, A, dA, room, uuid(), new Date(NOW + 3600_000)]));
  // Pre-fix: attempts stayed 4, failure stayed internal_error.
  const moved = await sq.reschedule("A",
    { id, sendAt: iso(NOW + 7200_000) });
  assert.equal(moved.attempts, 0);
  assert.equal(moved.failure, null);
  assert.equal(moved.status, "pending");
});
