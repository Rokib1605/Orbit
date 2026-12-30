// B1-A F26/F09 wiring prep (flag f26_reminders, default OFF,
// synthetic dispatcher only). No real FCM/APNs, push delivery or
// OS alarm is exercised or claimed; provider payloads are
// content-free wake-ups and tokens remain hashed-only.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { dhakaMinutes } from "../availability.mjs";
import { notificationDispatcher } from "../notifications.mjs";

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
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    for (const id of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, id]);
    await c.query(`INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
      VALUES($1,$2,'fcm','0123456789abcdef')`, [dbd, b]);
  });
  let now = Date.now();
  const s = sessions(db, () => now, sessionOptions);
  const issue = async (id, dev) =>
    (await s.issue({ issuer: "test", subject: id, deviceId: dev })).access;
  const jobs = async () => (await db.transaction((c) => c.query(
    `SELECT plan_id,account_id,offset_minutes,status,attempts
     FROM orbit_reminder_jobs ORDER BY offset_minutes DESC,account_id`))).rows;
  return { db, s, a, b, da, dbd, room, issue, jobs,
    now: () => now, advance: (ms) => { now += ms; } };
}
const iso = (ms) => new Date(ms).toISOString();

test("f26_reminders flag: default off, staging ack only, production forced off", () => {
  assert.equal(parseFlags("f26_reminders:on").get("f26_reminders"), true);
  for (const mode of ["lab", "staging", "production"])
    assert.equal(featureFlags("", mode, true).enabled("f26_reminders"), false);
  assert.equal(featureFlags("f26_reminders:on", "lab", false)
    .enabled("f26_reminders"), true);
  assert.equal(featureFlags("f26_reminders:on", "staging", false)
    .enabled("f26_reminders"), false);
  assert.equal(featureFlags("f26_reminders:on", "staging", true)
    .enabled("f26_reminders"), true);
  assert.equal(featureFlags("f26_reminders:on", "production", true)
    .enabled("f26_reminders"), false);
  assert.equal(featureFlags("f26_reminders:on", "unknown", true)
    .enabled("f26_reminders"), false);
  assert.equal(featureFlags("", "lab", false).snapshot().f26_reminders, false);
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y", OIDC_REDIRECT_URI: "https://app.invalid/cb" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f26_reminders:on" }),
    /f26_reminders in staging requires ADDA_SYNTHETIC_DATA=1/);
});

test("flag-off: RSVP enqueues nothing and tick claims nothing", async (t) => {
  const f = await fixture(t);
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    startsAt: iso(f.now() + 35 * 60000) });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  assert.deepEqual(await f.jobs(), []);
  assert.equal(f.s.reminderDispatch, null);
  f.advance(6 * 60000);
  const tick = await f.s.workers.runOnce({});
  assert.equal(tick.remindersSent, 0);
});

test("enqueue on RSVP dedupes; RSVP-off and cancel invalidate; revive on re-RSVP", async (t) => {
  const f = await fixture(t, { f26Reminders: true });
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room, clientId: uuid(),
    title: "secret title", location: "secret place",
    startsAt: iso(f.now() + 2 * 3600_000) });
  assert.deepEqual(await f.jobs(), []); // creator not auto-RSVP'd
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  await f.s.meetups.rsvp(B, { id: m.id, going: true }); // replay dedupes
  let rows = await f.jobs();
  assert.deepEqual(rows.map((r) => [r.offset_minutes, r.status]),
    [[30, "pending"], [10, "pending"]]);
  await f.s.meetups.rsvp(B, { id: m.id, going: false });
  rows = await f.jobs();
  assert.ok(rows.every((r) => r.status === "skipped"));
  await f.s.meetups.rsvp(B, { id: m.id, going: true }); // revive
  rows = await f.jobs();
  assert.ok(rows.every((r) => r.status === "pending"));
  await f.s.meetups.cancel(A, { id: m.id });
  rows = await f.jobs();
  assert.ok(rows.every((r) => r.status === "skipped"));
});

test("dispatch: synthetic content-free 30m send once; no-target and mute skip", async (t) => {
  const log = [];
  const provider = { synthetic: true, log,
    async send(p) { log.push(p); return { ok: true }; } };
  const f = await fixture(t, { f26Reminders: true, reminderProvider: provider });
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    title: "secret title", location: "secret place",
    startsAt: iso(f.now() + 35 * 60000) });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  await f.s.meetups.rsvp(A, { id: m.id, going: true }); // a: no push target
  f.advance(6 * 60000); // 30m jobs due
  const tick = await f.s.workers.runOnce({});
  assert.equal(tick.remindersSent, 1);
  assert.equal(tick.remindersSkipped, 1); // no_targets, not fake-sent
  assert.equal(log.length, 1);
  assert.deepEqual(Object.keys(log[0]).sort(),
    ["dedupKey", "deviceId", "kind", "provider"]);
  assert.equal(log[0].kind, "reminder");
  assert.ok(!JSON.stringify(log[0]).includes("secret"));
  const again = await f.s.workers.runOnce({});
  assert.equal(again.remindersSent, 0);
  assert.equal(log.length, 1); // dedupe: settled job never re-sends

  // Mute set after enqueue suppresses the 10m dispatch.
  await f.db.transaction((c) => c.query(
    `INSERT INTO orbit_chat_prefs(account_id,room_id,mute_until)
     VALUES($1,$2,$3)`, [f.b, f.room, new Date(f.now() + 3600_000)]));
  f.advance(20 * 60000); // 10m jobs due
  const mutedTick = await f.s.workers.runOnce({});
  assert.equal(mutedTick.remindersSent, 0);
  assert.equal(log.length, 1);
  assert.ok((await f.jobs()).every((r) => r.status !== "pending"));
});

test("F09 quiet defers inside window, suppresses past window end", async (t) => {
  const log = [];
  const provider = { synthetic: true, log,
    async send(p) { log.push(p); return { ok: true }; } };
  const f = await fixture(t, { f26Reminders: true, reminderProvider: provider });
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    startsAt: iso(f.now() + 35 * 60000) });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  // Quiet window covering dispatch time, ending ~5 min later.
  const dispatchAt = f.now() + 6 * 60000;
  const startMin = (dhakaMinutes(dispatchAt) + 1430) % 1440;
  const endMin = (dhakaMinutes(dispatchAt) + 5) % 1440;
  await f.s.availability.set(B, { status: "available", ttlMinutes: 120,
    quietStart: startMin, quietEnd: endMin });
  f.advance(6 * 60000);
  const tick = await f.s.workers.runOnce({});
  assert.equal(tick.remindersSent, 0);
  assert.equal(tick.remindersDeferred, 1);
  assert.equal(log.length, 0);
  f.advance(6 * 60000); // quiet over, still inside 30m window
  const tick2 = await f.s.workers.runOnce({});
  assert.equal(tick2.remindersSent, 1);
  assert.equal(log.length, 1);

  // Status quiet until expiry past the 10m window: suppressed.
  const B2 = await f.issue(f.b, f.dbd);
  await f.s.availability.set(B2, { status: "quiet", ttlMinutes: 120 });
  f.advance(14 * 60000); // 10m job due (startsAt-10m = +25m)
  const tick3 = await f.s.workers.runOnce({});
  assert.equal(tick3.remindersSent, 0);
  assert.equal(tick3.remindersSkipped, 1);
  assert.equal(log.length, 1);
});

test("bounded retries: throwing synthetic provider exhausts at cap", async (t) => {
  let calls = 0;
  const provider = { synthetic: true,
    async send() { calls++; throw new Error("synthetic transient"); } };
  const f = await fixture(t, { f26Reminders: true,
    reminderProvider: provider, reminderMaxAttempts: 3 });
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    startsAt: iso(f.now() + 35 * 60000) });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  f.advance(6 * 60000);
  assert.equal((await f.s.workers.runOnce({})).remindersRetried, 1);
  f.advance(31_000);
  assert.equal((await f.s.workers.runOnce({})).remindersRetried, 1);
  f.advance(61_000);
  const last = await f.s.workers.runOnce({});
  assert.equal(last.remindersSkipped, 1); // exhausted
  assert.equal(calls, 3);
  f.advance(10 * 60000);
  await f.s.workers.runOnce({});
  assert.equal(calls, 3); // never retries past the cap
  const row = (await f.jobs()).find((r) => r.offset_minutes === 30);
  assert.equal(row.attempts, 3);
  assert.equal(row.status, "skipped");
});

test("non-synthetic provider is refused; cancelled-after-enqueue never sends", async (t) => {
  const db = await testDatabase(t);
  assert.throws(() => sessions(db, Date.now, { f26Reminders: true,
    reminderProvider: { async send() { return { ok: true }; } } }),
    /synthetic provider/);
  const log = [];
  const f = await fixture(t, { f26Reminders: true,
    reminderProvider: { synthetic: true, log,
      async send(p) { log.push(p); return { ok: true }; } } });
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    startsAt: iso(f.now() + 35 * 60000) });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  // Cancel bypassing the service (simulates a race / other writer):
  // dispatch validation must still refuse.
  await f.db.transaction((c) => c.query(
    "UPDATE orbit_meetups SET cancelled_at=clock_timestamp() WHERE id=$1",
    [m.id]));
  f.advance(6 * 60000);
  const tick = await f.s.workers.runOnce({});
  assert.equal(tick.remindersSent, 0);
  assert.equal(tick.remindersSkipped, 1);
  assert.equal(log.length, 0);
});

test("availability replay: clientAt monotonic, tombstone, stale clear", async (t) => {
  const f = await fixture(t);
  assert.equal(f.s.availability.processLocal, true);
  assert.equal(f.s.availability.durable, false);
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const t0 = f.now();
  await f.s.availability.set(A, { status: "busy", ttlMinutes: 60,
    clientAt: t0 });
  // Stale replay of an older set does not overwrite.
  await assert.rejects(f.s.availability.set(A,
    { status: "away", ttlMinutes: 60, clientAt: t0 - 1000 }),
    (e) => e.code === "id_conflict");
  // Stale clear does not delete the newer set.
  await assert.rejects(f.s.availability.clear(A, { clientAt: t0 - 1000 }),
    (e) => e.code === "id_conflict");
  assert.deepEqual((await f.s.availability.friends(B))
    .map((x) => x.status), ["busy"]);
  f.advance(60_000);
  await f.s.availability.clear(A, { clientAt: f.now() });
  assert.deepEqual(await f.s.availability.friends(B), []);
  // Queued set created before the clear cannot resurrect.
  await assert.rejects(f.s.availability.set(A,
    { status: "available", ttlMinutes: 60, clientAt: t0 + 1000 }),
    (e) => e.code === "id_conflict");
  assert.deepEqual(await f.s.availability.friends(B), []);
  // A genuinely newer set applies.
  f.advance(60_000);
  await f.s.availability.set(A, { status: "available", ttlMinutes: 60,
    clientAt: f.now() });
  assert.deepEqual((await f.s.availability.friends(B))
    .map((x) => x.status), ["available"]);
  // Future clientAt beyond skew bound is invalid.
  await assert.rejects(f.s.availability.set(A,
    { status: "busy", ttlMinutes: 60, clientAt: f.now() + 3600_000 }),
    (e) => e.code === "invalid_request");
});

test("logout semantics: one device keeps status, logout_all clears", async (t) => {
  const f = await fixture(t);
  const da2 = uuid();
  await f.db.transaction((c) => c.query(
    "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [da2, f.a]));
  const [A1, A2, B] = [await f.issue(f.a, f.da), await f.issue(f.a, da2),
    await f.issue(f.b, f.dbd)];
  await f.s.availability.set(A1, { status: "busy", ttlMinutes: 60 });
  await f.s.logout(A1); // other live session remains
  assert.deepEqual((await f.s.availability.friends(B))
    .map((x) => x.status), ["busy"]);
  await f.s.logoutAll(A2);
  assert.deepEqual(await f.s.availability.friends(B), []);
});

test("poll_convert counts the 50-upcoming cap; duplicate replay at cap ok", async (t) => {
  const f = await fixture(t, { f26Reminders: true });
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const pollId = uuid();
  await f.s.polls.create(A, { poll: pollId, room: f.room, rev: 1,
    question: "When?", options: ["Fri", "Sat"] });
  await f.s.polls.vote(B, { poll: pollId, option: 0 });
  await f.s.polls.close(A, { poll: pollId });
  // Fill the room to the cap with direct rows.
  await f.db.transaction(async (c) => {
    for (let i = 0; i < 50; i++)
      await c.query(`INSERT INTO orbit_meetups
        (id,room_id,starts_at,created_by,revision)
        VALUES($1,$2,$3,$4,1)`,
        [uuid(), f.room, new Date(f.now() + (i + 2) * 3600_000), f.a]);
  });
  const startsAt = f.now() + 86400_000;
  await assert.rejects(
    f.s.polls.convert(A, { poll: pollId, option: 0, startsAt }),
    (e) => e.code === "rate_limited");
  await f.db.transaction((c) => c.query(
    `UPDATE orbit_meetups SET cancelled_at=clock_timestamp()
     WHERE id=(SELECT id FROM orbit_meetups WHERE room_id=$1
       AND cancelled_at IS NULL LIMIT 1)`, [f.room]));
  const converted = await f.s.polls.convert(A,
    { poll: pollId, option: 0, startsAt });
  assert.equal(converted.duplicate, false);
  // Back at cap, but idempotent replay still returns the meetup.
  const replay = await f.s.polls.convert(A,
    { poll: pollId, option: 0, startsAt });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, converted.id);
});

test("notificationDispatcher F09 quiet suppresses without burning dedup", async () => {
  let quiet = true;
  const sent = [];
  const n = notificationDispatcher({
    database: null,
    pushTokens: { targets: async () => [{ deviceId: "d1", provider: "fcm" }] },
    provider: { synthetic: true,
      async send(p) { sent.push(p); return { ok: true }; } },
    quietCheck: () => quiet,
  });
  assert.deepEqual(await n.dispatch("a", "k1", "message"),
    { sent: 0, quiet: true });
  quiet = false;
  assert.equal((await n.dispatch("a", "k1", "message")).sent, 1);
  assert.equal(sent.length, 1);
});
