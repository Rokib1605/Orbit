// REV-05 regression tests: retention completion (event compaction,
// poll/meetup plaintext minimization, expired sessions, used
// refresh, reminder/rekey/attachment rows), worker-tick NaN guard,
// OIDC loopback seam refused in deployed modes, device-label Cf
// rejection. Embedded PGlite unless ORBIT_TEST_DATABASE_URL is
// disposable local PostgreSQL.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { loadConfig, workerTickMs } from "../config.mjs";
import { sessions } from "../sessions.mjs";

const DAY = 86400_000;
const ago = (days) => new Date(Date.now() - days * DAY);

test("REV-05 cleanup completes retention minimization, keeps live state", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), d = uuid(), room = uuid();
  const msg = uuid(), edit = uuid(), del = uuid(), live = uuid();
  const pollOld = uuid(), pollOpen = uuid();
  const meetOld = uuid(), meetFuture = uuid();
  const sessExpired = uuid(), sessLive = uuid();
  const attOld = uuid(), attGranted = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner,last_seq) VALUES($1,'group',$2,4)", [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, a]);
    const ev = (seq, id, kind, target, at) => c.query(
      `INSERT INTO orbit_events(room_id,seq,id,sender,device_id,client_id,revision,envelope,kind,target,created_at)
       VALUES($1,$2,$3,$4,$5,$6,1,'ZW52',$7,$8,$9)`,
      [room, seq, id, a, d, uuid(), kind, target, at]);
    await ev(1, msg, "message", null, ago(50));
    await ev(2, edit, "edit", msg, ago(49));
    await ev(3, del, "delete", msg, ago(40));
    await ev(4, live, "message", null, ago(50));
    await c.query(
      `INSERT INTO orbit_polls(id,room_id,creator,question,options,closed_at,revision)
       VALUES($1,$2,$3,'Lunch?','["a","b"]',$4,1)`, [pollOld, room, a, ago(200)]);
    await c.query(
      `INSERT INTO orbit_polls(id,room_id,creator,question,options,revision)
       VALUES($1,$2,$3,'Now?','["a","b"]',1)`, [pollOpen, room, a]);
    await c.query(
      `INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,title,location,revision)
       VALUES($1,$2,$3,$4,'Old plan','Secret place',1)`, [meetOld, room, ago(200), a]);
    await c.query(
      `INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,title,location,revision)
       VALUES($1,$2,$3,$4,'New plan','Park',1)`,
      [meetFuture, room, new Date(Date.now() + DAY), a]);
    await c.query(
      `INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,access_until,expires_at)
       VALUES($1,$2,$3,'h-expired',$4,$4)`, [sessExpired, a, d, ago(40)]);
    await c.query(
      `INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,access_until,expires_at)
       VALUES($1,$2,$3,'h-live',now()+interval '1 hour',now()+interval '1 day')`,
      [sessLive, a, d]);
    await c.query(
      "INSERT INTO orbit_refresh(hash,session_id,used_at) VALUES('r-used',$1,$2)",
      [sessLive, ago(40)]);
    await c.query(
      "INSERT INTO orbit_refresh(hash,session_id) VALUES('r-live',$1)", [sessLive]);
    await c.query(
      `INSERT INTO orbit_reminder_jobs(job_id,plan_id,revision,account_id,offset_minutes,at,status)
       VALUES('job-old','plan',1,$1,30,$2,'sent'),('job-new','plan',1,$1,30,now()+interval '1 day','pending')`,
      [a, ago(40)]);
    await c.query(
      "INSERT INTO orbit_mls_groups(room_id,roster_hash) VALUES($1,'rh')", [room]);
    await c.query(
      `INSERT INTO orbit_mls_rekey_queue(id,room_id,device_id,reason,status,created_at)
       VALUES($1,$2,$3,'device_revoked','done',$4),($5,$2,$3,'epoch_stale','pending',$4)`,
      [uuid(), room, d, ago(100), uuid()]);
    const att = (id) => c.query(
      `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,size_bytes,kind,status,expires_at)
       VALUES($1,$2,$3,$4,10,'file','expired',$5)`,
      [id, a, room, "blob-" + id.slice(0, 8), ago(100)]);
    await att(attOld); await att(attGranted);
    // B31-A pin fix: AZ6 reaps grants expiring beyond the 5-minute
    // grant TTL (+60 s skew) as future-dated, so a live grant fixture
    // must expire within that bound (was 1 day, now reaped, and its
    // attachment row then counted in attachmentRows).
    await c.query(
      `INSERT INTO orbit_attachment_grants(grant_hash,attachment_id,account_id,device_id,expires_at)
       VALUES('g-live',$1,$2,$3,now()+interval '4 minutes')`, [attGranted, a, d]);
  });

  const counts = await databaseCleanup(db).runOnce();
  assert.equal(counts.eventsCompacted, 2); // original + edit, not tombstone/live
  assert.equal(counts.pollsMinimized, 1);
  assert.equal(counts.meetupsMinimized, 1);
  assert.equal(counts.sessionsExpired, 1);
  assert.equal(counts.refreshUsed, 1);
  assert.equal(counts.reminderJobs, 1);
  assert.equal(counts.rekeyDone, 1);
  assert.equal(counts.attachmentRows, 1); // granted row survives

  const q = async (sql, p = []) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  const evs = await q("SELECT id,envelope,compacted_at FROM orbit_events ORDER BY seq");
  assert.equal(evs[0].envelope, null); assert.ok(evs[0].compacted_at);
  assert.equal(evs[1].envelope, null);
  assert.equal(evs[2].envelope, "ZW52"); // tombstone marker kept
  assert.equal(evs[3].envelope, "ZW52"); // live old message kept
  const polls = await q("SELECT id,question,options FROM orbit_polls ORDER BY created_at,id");
  const old = polls.find((p) => p.id === pollOld);
  const open = polls.find((p) => p.id === pollOpen);
  assert.equal(old.question, null); assert.equal(old.options, null);
  assert.equal(open.question, "Now?");
  const meets = await q("SELECT id,title,location FROM orbit_meetups");
  assert.equal(meets.find((m) => m.id === meetOld).title, null);
  assert.equal(meets.find((m) => m.id === meetOld).location, null);
  assert.equal(meets.find((m) => m.id === meetFuture).title, "New plan");
  assert.equal((await q("SELECT id FROM orbit_sessions")).length, 1);
  assert.deepEqual((await q("SELECT hash FROM orbit_refresh")).map((r) => r.hash), ["r-live"]);
  assert.equal((await q("SELECT job_id FROM orbit_reminder_jobs")).length, 1);
  assert.equal((await q("SELECT id FROM orbit_mls_rekey_queue WHERE status='pending'")).length, 1);
  assert.deepEqual((await q("SELECT id FROM orbit_attachments")).map((r) => r.id), [attGranted]);

  // Idempotent: second run minimizes/deletes nothing new.
  const again = await databaseCleanup(db).runOnce();
  for (const k of ["eventsCompacted", "pollsMinimized", "meetupsMinimized",
    "sessionsExpired", "refreshUsed", "reminderJobs", "rekeyDone", "attachmentRows"])
    assert.equal(again[k], 0, k);
});

test("REV-05 worker tick parsing cannot produce NaN/1ms hammer", () => {
  assert.equal(workerTickMs({}), 5000);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "abc" }), 5000);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "NaN" }), 5000);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "Infinity" }), 5000);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "1" }), 1000);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "2500" }), 2500);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "99999999" }), 3_600_000);
});

test("REV-05 OIDC loopback seam refused in deployed modes", () => {
  const base = {
    DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "adda",
    OIDC_CLIENT_SECRET: "x".repeat(20),
    OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
    ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1",
  };
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "production" }),
    /lab\/test-only/);
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "staging" }),
    /lab\/test-only/);
  assert.equal(loadConfig({ ADDA_MODE: "lab", ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1" }).mode, "lab");
});

test("REV-05 device label rejects bidi/format (Cf) characters", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), d = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, a]);
  });
  const s = sessions(db);
  const { access } = await s.issue({ issuer: "test", subject: a, deviceId: d });
  await assert.rejects(s.renameDevice(access, d, "Phone\u202Eevil"),
    (e) => e.code === "invalid_request");
  await assert.rejects(s.renameDevice(access, d, "Phone\u200B"),
    (e) => e.code === "invalid_request");
  const ok = await s.renameDevice(access, d, "Rokib phone");
  assert.equal(ok.label, "Rokib phone");
});
