// B43-B F44 Date Keeper (flag f44_date_keeper, default OFF,
// migration 039). Embedded PGlite only; no real-PG, device,
// push, or two-phone claim, 0/56 promoted. Dates are
// server-readable plaintext metadata; year never shown to
// viewers, age never computed anywhere.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { observedDay, zonedTimeToUtc } from "../datekeeper.mjs";

const code = (c) => (e) => e.code === c;
const OPS = ["date_set", "date_list", "date_delete",
  "date_remind_set", "date_timezone_set"];
// 2026-12-28 10:00 Asia/Dhaka.
const NOW = Date.UTC(2026, 11, 28, 4, 0);

async function fixture(t, clock = () => NOW) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d, e].map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  const pair = (x, y) => x < y ? [x, y] : [y, x];
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d, e]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    // b is a's friend; e was a friend, now blocked by a.
    await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      pair(a, b));
    await q.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
      [a, e]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, a]);
    for (const id of [a, d])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const s = sessions(db, clock);
  const issue = async (svc, id) => (await svc.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(
    [a, b, c, d, e].map((id) => issue(s, id)));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, e, room, room2, A, B, C, D, E,
    issue, rows, query };
}
const set = (f, access = f.A, over = {}) =>
  f.s.dateKeeper.set(access, { kind: "birthday", month: 1, day: 2,
    year: 1990, visibility: "friends", remindDaysBefore: 3,
    clientId: uuid(), ...over });

test("f44_date_keeper flag: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B)
  assert.equal(parseFlags("f44_date_keeper:on")
    .get("f44_date_keeper"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const fl = featureFlags("", mode, ack);
      assert.equal(fl.enabled("f44_date_keeper"), false, mode);
      for (const op of OPS)
        assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
    }
  for (const op of OPS) {
    assert.equal(featureFlags("f44_date_keeper:on", "lab", false)
      .opEnabled(op), true, op);
    assert.equal(featureFlags("f44_date_keeper:on", "staging", false)
      .opEnabled(op), false, op);
    assert.equal(featureFlags("f44_date_keeper:on", "staging", true)
      .opEnabled(op), true, op);
    for (const mode of ["production", "unknown"])
      assert.equal(featureFlags("f44_date_keeper:on", mode, true)
        .opEnabled(op), false, `${mode} ${op}`);
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f44_date_keeper:on" }),
    /f44_date_keeper in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "f44_date_keeper:on" }), /f44_date_keeper/);
});

test("pure date math: Feb29 observed Feb28 non-leap, DST zone conversion", () => {
  assert.equal(observedDay(2, 29, 2027), 28);
  assert.equal(observedDay(2, 29, 2028), 29);
  assert.equal(observedDay(1, 2, 2027), 2);
  // Asia/Dhaka UTC+6, no DST: Jan 2 09:00 = 03:00Z.
  assert.equal(zonedTimeToUtc("Asia/Dhaka", 2027, 1, 2, 9, 0),
    Date.UTC(2027, 0, 2, 3, 0));
  // America/New_York: Mar 7 2026 09:00 EST = 14:00Z;
  // Mar 9 2026 09:00 EDT (DST from Mar 8) = 13:00Z.
  assert.equal(zonedTimeToUtc("America/New_York", 2026, 3, 7, 9, 0),
    Date.UTC(2026, 2, 7, 14, 0));
  assert.equal(zonedTimeToUtc("America/New_York", 2026, 3, 9, 9, 0),
    Date.UTC(2026, 2, 9, 13, 0));
});

test("visibility matrix: private/friends/rooms, block hides, year hidden from viewers, replay+conflict, restart, privacy", async (t) => {
  const f = await fixture(t);
  const clientId = uuid();
  const made = await set(f, f.A, { clientId });
  assert.equal(made.duplicate, false);
  assert.equal(made.date.year, 1990); // owner sees own year
  assert.equal(made.date.visibility, "friends");
  assert.deepEqual(made.date.nextOccurrence,
    { year: 2027, month: 1, day: 2 });
  const id = made.date.id;
  // Replay dedupes; same clientId other payload conflicts.
  const replay = await set(f, f.A, { clientId });
  assert.deepEqual([replay.duplicate, replay.date.id], [true, id]);
  await assert.rejects(set(f, f.A, { clientId, day: 3 }),
    code("id_conflict"));
  // Friend b sees it, without year/age/visibility scope.
  const bList = await f.s.dateKeeper.list(f.B);
  assert.equal(bList.dates.length, 1);
  const seen = bList.dates[0];
  assert.equal(seen.owner, f.a);
  assert.equal("year" in seen, false);
  assert.equal("age" in seen, false);
  assert.equal("visibility" in seen, false);
  assert.equal(seen.remindOn, false); // visibility != reminder consent
  assert.equal(bList.myTimezone, "Asia/Dhaka");
  // Room member c (not friend), stranger d, blocked e: nothing.
  for (const access of [f.C, f.D, f.E])
    assert.equal((await f.s.dateKeeper.list(access)).dates.length, 0);
  // Private date: owner only.
  await set(f, f.A, { kind: "custom", label: "Exam day",
    month: 6, day: 15, year: undefined, visibility: "private" });
  assert.equal((await f.s.dateKeeper.list(f.A)).dates.length, 2);
  assert.equal((await f.s.dateKeeper.list(f.B)).dates.length, 1);
  // Rooms date: c (member of room) sees, d (room2 only) does not.
  await set(f, f.A, { kind: "anniversary", month: 3, day: 10,
    year: undefined, visibility: "rooms", rooms: [f.room] });
  assert.equal((await f.s.dateKeeper.list(f.C)).dates.length, 1);
  assert.equal((await f.s.dateKeeper.list(f.D)).dates.length, 0);
  assert.equal((await f.s.dateKeeper.list(f.B)).dates.length, 2);
  // Revoke instant: edit friends -> private, b loses it at once.
  const edited = await set(f, f.A, { id, visibility: "private" });
  assert.equal(edited.date.visibility, "private");
  assert.equal((await f.s.dateKeeper.list(f.B)).dates.length, 1);
  // Restart persistence + privacy counts.
  const s2 = sessions(f.db, () => NOW);
  const A2 = await f.issue(s2, f.a);
  assert.equal((await s2.dateKeeper.list(A2)).dates.length, 3);
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.datesOwned, 3);
  assert.equal(exp.categories.dateReminders, 0);
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.datesOwned, 3);
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap((x) =>
    Object.keys(x.counts));
  assert.equal(new Set(picked).size, picked.length);
  assert.deepEqual([...picked].sort(),
    Object.keys(manifest.categories).sort());
});

test("reminder opt-in separate, dedup job, edit/delete invalidate, opt-out deletes", async (t) => {
  const f = await fixture(t);
  const { date } = await set(f);
  const id = date.id;
  // No job from visibility alone.
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 0);
  // b opts in: Jan 2 2027 occurrence, 3 days before, 09:00 Dhaka
  // = Dec 30 2026 03:00Z.
  const on = await f.s.dateKeeper.remindSet(f.B, { id, on: true });
  assert.equal(on.remindOn, true);
  assert.equal(+on.nextReminderAt, Date.UTC(2026, 11, 30, 3, 0));
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 1);
  const [job] = await f.query(
    "SELECT * FROM orbit_date_reminder_jobs");
  assert.deepEqual([job.occurrence_year, job.remind_days_before,
    job.status], [2027, 3, "pending"]);
  // Retry/reinstall dedup: same opt-in again, still one job.
  await f.s.dateKeeper.remindSet(f.B, { id, on: true });
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 1);
  assert.equal((await f.s.dateKeeper.list(f.B)).dates[0].remindOn,
    true);
  // Stranger cannot opt in to a date they cannot see.
  await assert.rejects(
    f.s.dateKeeper.remindSet(f.D, { id, on: true }),
    code("unavailable"));
  await assert.rejects(
    f.s.dateKeeper.remindSet(f.B, { id: uuid(), on: true }),
    code("unavailable"));
  // Edit lead 3 -> 1 day: pending job invalidated + rescheduled
  // Jan 1 2027 09:00 Dhaka = 03:00Z, still exactly one.
  await set(f, f.A, { id, remindDaysBefore: 1 });
  const jobs = await f.query(
    "SELECT * FROM orbit_date_reminder_jobs WHERE status='pending'");
  assert.equal(jobs.length, 1);
  assert.equal(+jobs[0].at, Date.UTC(2027, 0, 1, 3, 0));
  assert.equal(jobs[0].remind_days_before, 1);
  // Visibility shrink to private prunes b's opt-in + job.
  await set(f, f.A, { id, remindDaysBefore: 1,
    visibility: "private" });
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 0);
  assert.equal(await f.rows("orbit_date_remind_optins"), 0);
  // Back to friends, b re-opts, then opts out: job gone.
  await set(f, f.A, { id, remindDaysBefore: 1 });
  await f.s.dateKeeper.remindSet(f.B, { id, on: true });
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 1);
  const off = await f.s.dateKeeper.remindSet(f.B, { id, on: false });
  assert.deepEqual([off.remindOn, off.nextReminderAt], [false, null]);
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 0);
  // Owner opt-in + delete: rows and jobs gone, idempotent delete
  // for owner, unavailable for others.
  await f.s.dateKeeper.remindSet(f.A, { id, on: true });
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 1);
  await assert.rejects(f.s.dateKeeper.delete(f.B, { id }),
    code("unavailable"));
  assert.deepEqual(await f.s.dateKeeper.delete(f.A, { id }),
    { id, deleted: true });
  assert.equal(await f.rows("orbit_dates"), 0);
  assert.equal(await f.rows("orbit_date_reminder_jobs"), 0);
  assert.deepEqual(await f.s.dateKeeper.delete(f.A, { id }),
    { id, deleted: true });
});

test("Feb29 + timezone override: observed Feb28, viewer zone drives occurrence/reminder", async (t) => {
  // 2027-02-01 10:00 Dhaka.
  const f = await fixture(t, () => Date.UTC(2027, 1, 1, 4, 0));
  const { date } = await set(f, f.A, { month: 2, day: 29,
    year: 2000, remindDaysBefore: 0 });
  assert.deepEqual(date.nextOccurrence,
    { year: 2027, month: 2, day: 28 });
  const on = await f.s.dateKeeper.remindSet(f.B,
    { id: date.id, on: true });
  assert.equal(+on.nextReminderAt, Date.UTC(2027, 1, 28, 3, 0));
  // b sets explicit timezone; stored, listed, job rescheduled
  // 09:00 New York Feb 28 = 14:00Z (EST).
  const tz = await f.s.dateKeeper.timezoneSet(f.B,
    { timezone: "America/New_York" });
  assert.equal(tz.timezone, "America/New_York");
  const bList = await f.s.dateKeeper.list(f.B);
  assert.equal(bList.myTimezone, "America/New_York");
  const [job] = await f.query(
    "SELECT at FROM orbit_date_reminder_jobs WHERE status='pending'");
  assert.equal(+job.at, Date.UTC(2027, 1, 28, 14, 0));
  await assert.rejects(f.s.dateKeeper.timezoneSet(f.B,
    { timezone: "Mars/Olympus" }), code("invalid_request"));
  await assert.rejects(f.s.dateKeeper.timezoneSet(f.B,
    { timezone: "Asia/Dhaka", account: f.a }),
    code("invalid_request"));
});

test("shape/authz: no target field, bad dates, label rules, rooms rules, cap, rpc flag-off uniform", async (t) => {
  const f = await fixture(t);
  const bad = [
    { account: f.b }, { target: f.b }, { owner: f.b },
    { month: 13 }, { month: 4, day: 31 }, { month: 2, day: 30 },
    { month: 2, day: 29, year: 2001 }, // non-leap year
    { year: 1800 }, { kind: "party" },
    { label: "x" }, // label custom-only
    { kind: "custom" }, // custom requires label
    { kind: "custom", label: "  " },
    { visibility: "public" },
    { visibility: "rooms" }, // rooms required
    { visibility: "rooms", rooms: [] },
    { visibility: "rooms", rooms: [f.room, f.room] },
    { rooms: [f.room] }, // rooms only with rooms visibility
    { remindDaysBefore: 2 }, { remindDaysBefore: -1 },
    { clientId: "nope" },
  ];
  for (const over of bad)
    await assert.rejects(set(f, f.A, over),
      code("invalid_request"), JSON.stringify(over));
  assert.equal(await f.rows("orbit_dates"), 0);
  // Room owner is not a member of: unavailable, no oracle.
  const foreign = uuid();
  await f.db.transaction(async (q) => {
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [foreign, f.d]);
    await q.query(
      "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [foreign, f.d]);
  });
  await assert.rejects(set(f, f.A,
    { visibility: "rooms", rooms: [foreign] }),
    code("unavailable"));
  await assert.rejects(set(f, "garbage"), code("sign_in"));
  // Cap: 100 dates/owner.
  for (let i = 0; i < 100; i++)
    await set(f, f.A, { kind: "custom", label: "d" + i,
      month: 1, day: 1, year: undefined, visibility: "private" });
  await assert.rejects(set(f, f.A, { kind: "custom", label: "x",
    month: 1, day: 1, year: undefined, visibility: "private" }),
    code("rate_limited"));
  // RPC: flag off uniform unavailable (even malformed), zero
  // writes; flag on round-trip; extra field refused.
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of OPS) {
    const res = await off(f.A,
      { version: 1, op, data: { bogus: true } });
    assert.deepEqual([res.status, res.body.error.code],
      [403, "unavailable"], op);
  }
  const onRpc = rpc(f.s,
    featureFlags("f44_date_keeper:on", "lab", false));
  const listed = await onRpc(f.B,
    { version: 1, op: "date_list", data: {} });
  assert.equal(listed.status, 200);
  const extra = await onRpc(f.B, { version: 1, op: "date_list",
    data: { account: f.a } });
  assert.equal(extra.body.error.code, "invalid_request");
  const made = await onRpc(f.B, { version: 1, op: "date_set",
    data: { kind: "birthday", month: 5, day: 5,
      visibility: "private", remindDaysBefore: 0,
      clientId: uuid() } });
  assert.equal(made.status, 200);
  assert.equal(made.body.result.date.owner, f.b);
});
