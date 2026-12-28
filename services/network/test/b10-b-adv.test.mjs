// B10-B adversarial next: AF1-AF6 (see REPORT.md). Embedded
// PGlite only; flags off, synthetic/plaintext-labelled. No
// push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { polls } from "../polls.mjs";
import { meetups } from "../meetups.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { planReminders } from "../reminders.mjs";
import { presence } from "../presence.mjs";
import { workers } from "../workers.mjs";

const Y10 = 10 * 365 * 86400_000;
async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dB = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, A]);
    for (const a of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, a]);
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA } : { accountId: B, deviceId: dB };
  return { db, A, B, dA, dB, room, resolve };
}

test("AF1 future-dated poll is closed, unvotable, unconvertible",
  async (t) => {
    const { db, room, resolve } = await fixture(t);
    const T = Date.now();
    let clock = T + Y10;
    const pollId = uuid();
    await polls(db, resolve, () => clock).create("A", {
      poll: pollId, room, rev: 1, question: "Q?", options: ["x", "y"],
      closesAt: T + Y10 + 3600_000 });
    clock = T;
    const now = polls(db, resolve, () => clock);
    // Pre-fix: closed:false and the vote was accepted at +10 y.
    assert.equal((await now.get("B", { poll: pollId })).closed, true);
    await assert.rejects(now.vote("B", { poll: pollId, option: 1 }),
      (e) => e.code === "unavailable");
    await assert.rejects(now.convert("A",
      { poll: pollId, option: 0, startsAt: T + 86400_000 }),
      (e) => e.code === "unavailable");
    // Sane poll still creates, votes and closes normally.
    const ok = uuid();
    await now.create("A", { poll: ok, room, rev: 1, question: "S?",
      options: ["x", "y"], closesAt: T + 3600_000 });
    assert.equal((await now.vote("B", { poll: ok, option: 0 })).closed,
      false);
    assert.equal((await now.close("A", { poll: ok })).closed, true);
  });

test("AF2 future-dated meetup is unlisted and un-RSVP-able",
  async (t) => {
    const { db, room, resolve } = await fixture(t);
    const T = Date.now();
    let clock = T + Y10;
    const m = await meetups(db, resolve, () => clock,
      { remindersEnabled: true }).create("A", {
        room, startsAt: new Date(T + Y10 + 86400_000).toISOString(),
        title: "Future", location: "Dhaka", clientId: uuid() });
    clock = T;
    const now = meetups(db, resolve, () => clock,
      { remindersEnabled: true });
    // Pre-fix: listed, RSVP accepted, 2 reminder jobs pending.
    assert.deepEqual(await now.list("B", { room }), []);
    await assert.rejects(now.rsvp("B", { id: m.id, going: true }),
      (e) => e.code === "unavailable");
    const { rows } = await db.transaction((c) => c.query(
      `SELECT count(*)::int AS n FROM orbit_reminder_jobs
       WHERE plan_id=$1 AND status='pending'`, [m.id]));
    assert.equal(rows[0].n, 0);
    // Creator cancel remains the cleanup path.
    assert.ok((await now.cancel("A", { id: m.id })).cancelledAt);
    // Sane meetup still lists and RSVPs.
    const ok = await now.create("A", {
      room, startsAt: new Date(T + 86400_000).toISOString(),
      title: "Soon", clientId: uuid() });
    assert.equal((await now.list("B", { room })).length, 1);
    assert.deepEqual(await now.rsvp("B", { id: ok.id, going: true }),
      { id: ok.id, going: true });
  });

test("AF3 future-dated scheduled jobs burn no cap and settle failed",
  async (t) => {
    const { db, A, dA, room, resolve } = await fixture(t);
    const T = Date.now();
    await db.transaction(async (c) => {
      for (let i = 0; i < 100; i++)
        await c.query(
          `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,
             revision,client_id,envelope,send_at)
           VALUES($1,$2,$3,$4,1,$5,'env',$6)`,
          [uuid(), A, dA, room, uuid(), new Date(T + Y10 + i * 1000)]);
    });
    const sq = scheduledQueue(db, resolve, () => T);
    // Pre-fix: rate_limited (100 future jobs filled the cap).
    const sane = await sq.schedule("A", { room, clientId: uuid(),
      envelope: "sane", sendAt: new Date(T + 3600_000).toISOString() });
    assert.equal(sane.status, "pending");
    // dispatchDue settles future jobs in bounded batches of 50.
    const first = await sq.dispatchDue(() => null, T);
    assert.equal(first.length, 50);
    assert.ok(first.every((r) => r.status === "failed" &&
      r.failure === "invalid_clock"));
    const second = await sq.dispatchDue(() => null, T);
    assert.equal(second.length, 50);
    const listed = await sq.list("A");
    assert.equal(listed.filter((j) => j.status === "pending").length, 1);
    assert.equal(listed.filter((j) => j.failure === "invalid_clock")
      .length, 99); // list LIMIT 100: 1 pending + 99 settled
  });

test("AF4 reminder planner refuses far-future plans", () => {
  const T = Date.now();
  const plan = { id: "p1", revision: 1, confirmed: true,
    cancelled: false, startsAt: T + 100 * 365 * 86400_000 };
  const attendees = [{ accountId: "a1", going: true, muted: false }];
  // Pre-fix: 2 jobs minted a century out.
  assert.deepEqual(planReminders(plan, attendees, T), []);
  assert.equal(planReminders(
    { ...plan, startsAt: T + 3600_000 }, attendees, T).length, 2);
  assert.equal(planReminders(
    { ...plan, startsAt: T + 366 * 86400_000 }, attendees, T).length, 2);
});

test("AF5 pure presence bounds ids and map growth", () => {
  const T = Date.now();
  const p = presence();
  const big = "x".repeat(100000);
  p.setVisible(big, true, T);
  p.setTyping(big, big, T);
  // Pre-fix: both retained verbatim.
  assert.equal(p.isOnline(big, T), false);
  assert.deepEqual(p.typingIn(big, T), []);
  for (let i = 0; i < 20000; i++) p.setTyping("room" + i, "acct" + i, T);
  assert.deepEqual(p.typingIn("room19999", T), []); // past the cap
  assert.deepEqual(p.typingIn("room0", T), ["acct0"]);
  // Expired entries prune at capacity, so fresh signals land.
  p.setTyping("fresh", "acct", T + 60000);
  assert.deepEqual(p.typingIn("fresh", T + 60000), ["acct"]);
  // Normal flow unchanged.
  p.setVisible("a", true, T);
  assert.equal(p.isOnline("a", T), true);
  p.setTyping("r", "a", T);
  assert.deepEqual(p.typingIn("r", T), ["a"]);
});

test("AF6 workers bounds claimed list and survives bad shapes",
  async (t) => {
    const { db } = await fixture(t);
    const T = Date.now();
    let notified = 0;
    const mk = (claimDue) => workers({
      database: db, scheduled: { dispatchDue: async () => [] },
      reminders: { claimDue, markSent: async () => true,
        markSkipped: async () => true, defer: async () => false },
      clock: () => T });
    // Pre-fix: 5,000 validate/notify calls in one tick.
    const w = mk(async () => Array.from({ length: 5000 },
      (_, i) => ({ jobId: "j" + i, at: T, offsetMinutes: 10 })));
    const r = await w.runOnce({ validateReminder: async () => true,
      notify: async () => { notified++; return { sent: 1 }; } });
    assert.equal(notified, 100);
    assert.equal(r.remindersSent, 100);
    // Pre-fix: TypeError crashed the tick; now the reminders
    // stage fails visibly and other stages still ran.
    const bad = mk(async () => null);
    await assert.rejects(bad.runOnce({
      validateReminder: async () => true,
      notify: async () => ({ sent: 1 }) }),
      (e) => e.workerFailed?.includes("reminders") &&
        e.workerResult.scheduled.length === 0);
    // Pre-fix: runOnce(null) threw on destructuring.
    assert.equal((await w.runOnce(null)).remindersSent, 0);
    // Far-future deferUntil settles skipped, never claimed-loop.
    const deferring = mk(async () =>
      [{ jobId: "j", at: T, offsetMinutes: 10 }]);
    const dr = await deferring.runOnce({
      validateReminder: async () => ({ deferUntil: T + Y10 }),
      notify: async () => ({ sent: 1 }) });
    assert.equal(dr.remindersDeferred, 0);
    assert.equal(dr.remindersSkipped, 1);
    // Sweeps shape validated at wiring time.
    assert.throws(() => workers({ database: db,
      scheduled: { dispatchDue: async () => [] },
      reminders: {}, sweeps: {} }), /sweeps/);
  });
