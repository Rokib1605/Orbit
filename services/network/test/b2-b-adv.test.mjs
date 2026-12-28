// B2-B adversarial next: W1-W6 (see REPORT-B2-B.md). Embedded
// PGlite/stub only; flags off except f26Reminders synthetic in
// the reminder tests. No push/device/production claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { createReminderDispatcher } from "../reminders.mjs";
import { workers } from "../workers.mjs";

async function fixture(t, sessionOptions = {}) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
    const [x, y] = a < b ? [a, b] : [b, a];
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x, y]);
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,2)",
      [room, a]);
    for (const id of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, id]);
    await c.query(`INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
      VALUES($1,$2,'fcm','0123456789abcdef')`, [dbd, b]);
  });
  let now = Date.now();
  const s = sessions(db, () => now, sessionOptions);
  const issue = async (id, dev) =>
    (await s.issue({ issuer: "test", subject: id, deviceId: dev })).access;
  return { db, s, a, b, da, dbd, room, issue,
    now: () => now, advance: (ms) => { now += ms; } };
}
const iso = (ms) => new Date(ms).toISOString();

test("W1 queued set created before expiry cannot resurrect after expiry", async (t) => {
  const f = await fixture(t);
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  await f.s.availability.set(B, { status: "busy", ttlMinutes: 5, clientAt: f.now() });
  const queuedClientAt = f.now() + 60_000;
  f.advance(6 * 60_000); // expired; nobody materialized it
  const B2 = await f.issue(f.b, f.dbd);
  await assert.rejects(
    f.s.availability.set(B2, { status: "available", ttlMinutes: 60,
      clientAt: queuedClientAt }),
    (e) => e.code === "id_conflict");
  assert.deepEqual(await f.s.availability.friends(A), []);
  // A genuinely fresh set still works.
  await f.s.availability.set(B2, { status: "available", ttlMinutes: 60,
    clientAt: f.now() });
  assert.equal((await f.s.availability.friends(A))[0].status, "available");
});

test("W2 concurrent notification dispatch dedups; muted does not burn key", async (t) => {
  const f = await fixture(t);
  let sends = 0;
  const d = notificationDispatcher({ database: f.db,
    pushTokens: { targets: async () => [{ deviceId: "d1", provider: "fcm" }] },
    provider: { async send() { sends++; return { ok: true }; } },
    clock: f.now });
  const r = await Promise.all([
    d.dispatch(f.b, "evt1", "message", f.room),
    d.dispatch(f.b, "evt1", "message", f.room)]);
  assert.equal(sends, 1);
  assert.equal(r.filter((x) => x.duplicate).length, 1);
  // Muted dispatch unburns: after unmute the same key sends.
  await f.db.transaction((c) => c.query(
    `INSERT INTO orbit_chat_prefs(account_id,room_id,mute_until)
     VALUES($1,$2,$3)`, [f.b, f.room, new Date(f.now() + 3600_000)]));
  assert.deepEqual(await d.dispatch(f.b, "evt2", "message", f.room),
    { sent: 0, muted: true });
  await f.db.transaction((c) => c.query(
    "DELETE FROM orbit_chat_prefs WHERE account_id=$1", [f.b]));
  assert.equal((await d.dispatch(f.b, "evt2", "message", f.room)).sent, 1);
  assert.equal(sends, 2);
});

test("W3 retired poll/meetup rows do not brick current-revision caps", async (t) => {
  const f = await fixture(t);
  const A = await f.issue(f.a, f.da);
  await f.db.transaction(async (c) => {
    for (let i = 0; i < 100; i++)
      await c.query(`INSERT INTO orbit_polls(id,room_id,creator,question,options,closes_at,revision)
        VALUES($1,$2,$3,'q','["x","y"]',NULL,1)`, [uuid(), f.room, f.a]);
    for (let i = 0; i < 50; i++)
      await c.query(`INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,revision)
        VALUES($1,$2,$3,$4,1)`, [uuid(), f.room, new Date(f.now() + 86400_000), f.a]);
  });
  const poll = await f.s.polls.create(A, { poll: uuid(), room: f.room, rev: 2,
    question: "new?", options: ["x", "y"] });
  assert.equal(poll.rev, 2);
  const meetup = await f.s.meetups.create(A,
    { room: f.room, startsAt: iso(f.now() + 2 * 86400_000) });
  assert.ok(meetup.id);
  // Current-revision cap still exact: 49 more rev-2 meetups fill
  // it, the next is rate_limited (direct inserts for speed).
  await f.db.transaction(async (c) => {
    for (let i = 0; i < 49; i++)
      await c.query(`INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,revision)
        VALUES($1,$2,$3,$4,2)`, [uuid(), f.room, new Date(f.now() + 86400_000), f.a]);
  });
  await assert.rejects(
    f.s.meetups.create(A, { room: f.room, startsAt: iso(f.now() + 3 * 86400_000) }),
    (e) => e.code === "rate_limited");
});

test("W4 in-window sync keeps deferred 30m job for still-going attendee", async (t) => {
  const f = await fixture(t, { f26Reminders: true });
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    startsAt: iso(f.now() + 35 * 60000) });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  f.advance(6 * 60000); // inside 30m window
  await f.db.transaction((c) => c.query(
    `UPDATE orbit_reminder_jobs SET next_attempt_at=$1 WHERE offset_minutes=30`,
    [new Date(f.now() + 5 * 60000)])); // quiet-deferred/backoff
  const A2 = await f.issue(f.a, f.da);
  await f.s.meetups.rsvp(A2, { id: m.id, going: true }); // unrelated sync
  const rows = (await f.db.transaction((c) => c.query(
    `SELECT account_id,offset_minutes,status FROM orbit_reminder_jobs
     WHERE plan_id=$1`, [m.id]))).rows;
  const b30 = rows.find((r) => r.account_id === f.b && r.offset_minutes === 30);
  assert.equal(b30.status, "pending");
  // RSVP-off still invalidates that attendee's jobs.
  const B2 = await f.issue(f.b, f.dbd);
  await f.s.meetups.rsvp(B2, { id: m.id, going: false });
  const after = (await f.db.transaction((c) => c.query(
    `SELECT status FROM orbit_reminder_jobs
     WHERE plan_id=$1 AND account_id=$2`, [m.id, f.b]))).rows;
  assert.ok(after.every((r) => r.status === "skipped"));
});

test("W5 reminder partial failure retries only unsent device; all-expired suppressed", async () => {
  const sentTo = [];
  let failOnce = true;
  const provider = { synthetic: true, async send(p) {
    if (p.deviceId === "d2" && failOnce) { failOnce = false; throw new Error("boom"); }
    sentTo.push(p.deviceId); return { ok: true }; } };
  const dispatch = createReminderDispatcher({ provider,
    pushTokens: { targets: async () => [
      { deviceId: "d1", provider: "fcm" },
      { deviceId: "d1", provider: "fcm" }, // duplicate target deduped
      { deviceId: "d2", provider: "fcm" }] } });
  const job = { accountId: "acct", jobId: "job-w5" };
  await assert.rejects(dispatch(job), /boom/);
  const retry = await dispatch(job);
  assert.deepEqual(sentTo, ["d1", "d2"]); // d1 not re-notified
  assert.equal(retry.sent, 1);
  const exp = createReminderDispatcher({
    provider: { synthetic: true, async send() { return { expired: true }; } },
    pushTokens: { targets: async () => [{ deviceId: "d1", provider: "fcm" }] } });
  const r = await exp(job);
  assert.equal(r.sent, 0);
  assert.equal(r.suppressed, "all_expired");
});

test("W5/W6 worker: {sent:0} settles skipped, past deferUntil does not loop", async (t) => {
  const f = await fixture(t);
  const settled = [];
  const job = { jobId: "j1", claimedAt: f.now(), at: f.now(), offsetMinutes: 30 };
  const mk = (validateReminder, notify) => workers({
    database: f.db,
    scheduled: { dispatchDue: async () => [] },
    reminders: {
      claimDue: async () => [job],
      defer: async () => { settled.push("defer"); return true; },
      markSent: async () => { settled.push("sent"); return true; },
      markSkipped: async () => { settled.push("skipped"); return true; },
      recordFailure: async () => false,
    },
    clock: f.now }).runOnce({ validateReminder, notify });
  let tick = await mk(async () => true,
    async () => ({ sent: 0, expired: 1, targets: 1 }));
  assert.equal(tick.remindersSent, 0);
  assert.equal(tick.remindersSkipped, 1);
  tick = await mk(async () => ({ deferUntil: f.now() - 1000 }),
    async () => ({ sent: 1 }));
  assert.equal(tick.remindersDeferred, 0);
  assert.equal(tick.remindersSkipped, 1);
  assert.deepEqual(settled, ["skipped", "skipped"]);
});

test("W6 non-finite clock fails closed in sessions/availability/reminders", async (t) => {
  const f = await fixture(t);
  const B = await f.issue(f.b, f.dbd);
  const sNaN = sessions(f.db, () => NaN);
  await assert.rejects(sNaN.scope(B), (e) => e.code === "sign_in");
  await assert.rejects(
    sNaN.availability.set(B, { status: "busy", ttlMinutes: 60 }),
    (e) => e.code === "unavailable");
  await assert.rejects(sNaN.logout(B), (e) => e.code === "sign_in");
  assert.equal(sNaN.availability.quietInfo(f.b, NaN).quiet, true);
  await assert.rejects(f.s.reminders.claimDue(NaN), /invalid clock/);
  assert.equal(await f.s.reminders.recordFailure(
    { jobId: "x", claimedAt: 1, at: NaN, offsetMinutes: 30 }, f.now()), false);
  // Real session untouched by the NaN-clock logout attempt.
  assert.equal((await f.s.scope(B)).accountId, f.b);
});
