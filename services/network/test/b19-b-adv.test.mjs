// B19-B adversarial next: AO1-AO6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { scrubString, redactForLog } from "../log-redaction.mjs";
import { loadConfig } from "../config.mjs";
import { createReminderDispatcher } from "../reminders.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { workers } from "../workers.mjs";

test("AO1 cleanup does not minimize a still-open poll or delete its votes", async (t) => {
  const db = await testDatabase(t);
  const A = uuid(), room = uuid(), openPoll = uuid(), closedPoll = uuid();
  const old = new Date(Date.now() - 200 * 86400_000);
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [A, A]);
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)",
      [room, A]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, A]);
    // Open-ended poll: closes_at NULL, closed_at NULL. Polls
    // closed() reads this as open/votable forever, however old
    // created_at is.
    await c.query(
      `INSERT INTO orbit_polls(id,room_id,creator,question,options,
         closes_at,closed_at,created_at,revision)
       VALUES($1,$2,$3,'Lunch?','["A","B"]'::jsonb,NULL,NULL,$4,1)`,
      [openPoll, room, A, old]);
    await c.query(
      `INSERT INTO orbit_polls(id,room_id,creator,question,options,
         closes_at,closed_at,created_at,revision)
       VALUES($1,$2,$3,'Old?','["A","B"]'::jsonb,NULL,$4,$4,1)`,
      [closedPoll, room, A, old]);
    for (const p of [openPoll, closedPoll])
      await c.query(
        "INSERT INTO orbit_poll_votes(poll_id,account_id,option_index) VALUES($1,$2,1)",
        [p, A]);
  });
  await databaseCleanup(db).runOnce();
  const rows = (await db.transaction((c) => c.query(
    "SELECT id,question,options FROM orbit_polls ORDER BY question NULLS LAST"))).rows;
  const open = rows.find((r) => r.id === openPoll);
  const closed = rows.find((r) => r.id === closedPoll);
  // Pre-fix: COALESCE(closed_at, closes_at, created_at) fell
  // through to created_at for the open poll, so cleanup nulled
  // its question/options and the vote-drop deleted its votes
  // while it was still open.
  assert.equal(open.question, "Lunch?");
  assert.deepEqual(open.options, ["A", "B"]);
  // Genuinely closed old poll still minimizes (existing rule).
  assert.equal(closed.question, null);
  const votes = (await db.transaction((c) => c.query(
    "SELECT poll_id FROM orbit_poll_votes"))).rows;
  assert.deepEqual(votes.map((v) => v.poll_id), [openPoll]);
});

test("AO2 log scrubber redacts secrets inside JSON-shaped free text", () => {
  const secret = "s3cr3t-value";
  for (const text of [
    JSON.stringify({ code: secret, state: "abc123" }),
    JSON.stringify({ access_token: secret }),
    `upstream said {"client_secret":"${secret}"} retrying`,
    `{'handle': '${secret}'}`,
  ]) {
    const out = scrubString(text);
    assert.ok(!out.includes(secret), out);
    assert.ok(!out.includes("abc123"), out);
  }
  const redacted = redactForLog({
    note: JSON.stringify({ code: secret }),
  });
  assert.ok(!JSON.stringify(redacted).includes(secret),
    JSON.stringify(redacted));
  // Non-secret JSON fields survive.
  assert.ok(scrubString(JSON.stringify({ status: "ok" }))
    .includes('"ok"'));
});

test("AO3 config refuses ambient libpq service/TLS/auth overrides", () => {
  const base = {
    ADDA_MODE: "production",
    DATABASE_URL:
      "postgres://u:p@db.adda-app.com:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-app.com",
    OIDC_CLIENT_ID: "cid",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123", /* B66-B realistic fixture */
    OIDC_REDIRECT_URI: "https://app.adda-app.com/callback",
    ADDA_APP_LINK_HOST: "app.adda-app.com",
  };
  assert.equal(loadConfig(base).mode, "production");
  // libpq (psql/pg_dump given the same URL+env, the REV-20
  // PGHOSTADDR/PGSSLROOTCERT class) honours these invisibly:
  // a service file can redirect host/user/password wholesale,
  // cert/key/CRL/SNI/channel-binding change the TLS/auth shape
  // config reviewed. Pre-fix every one loaded clean.
  for (const k of ["PGSERVICE", "PGSERVICEFILE", "PGSSLCERT",
      "PGSSLKEY", "PGSSLCRL", "PGSSLCRLDIR", "PGREQUIRESSL",
      "PGCHANNELBINDING", "PGGSSLIB", "PGKRBSRVNAME", "PGSSLSNI",
      "PGSSLCERTMODE", "PGREQUIREPEER", "PGSSLCOMPRESSION",
      "PGSSLMINPROTOCOLVERSION", "PGSSLMAXPROTOCOLVERSION",
      "PGREALM"]) {
    assert.throws(() => loadConfig({ ...base, [k]: "x" }),
      new RegExp(k), k);
  }
});

test("AO4 reminder dispatcher does not re-send after a completed fan-out", async () => {
  const sentTo = [];
  const provider = { synthetic: true, async send(p) {
    sentTo.push(p.deviceId); return { ok: true }; } };
  const notify = createReminderDispatcher({ provider,
    pushTokens: { targets: async () => [
      { deviceId: "d1", provider: "fcm" },
      { deviceId: "d2", provider: "fcm" }] } });
  const job = { accountId: "acct", jobId: "job-ao4" };
  assert.equal((await notify(job)).sent, 2);
  // Worker settle failed / lease reclaimed: the same job is
  // dispatched again. Pre-fix doneByJob was deleted on
  // completion, so both devices were re-notified.
  const again = await notify(job);
  assert.deepEqual(sentTo, ["d1", "d2"]);
  assert.equal(again.sent, 0);
  assert.equal(again.duplicate, true);
  // The worker must settle a duplicate-completed job as sent,
  // not skipped (sent:0 alone means suppressed/no-target).
  const settled = [];
  const w = workers({
    database: { transaction: async (work) => work({ query: async () => ({ rows: [] }) }) },
    scheduled: { dispatchDue: async () => [] },
    reminders: {
      claimDue: async () => [{ jobId: "job-ao4", claimedAt: 1,
        at: 1, offsetMinutes: 30 }],
      defer: async () => false,
      markSent: async () => { settled.push("sent"); return true; },
      markSkipped: async () => { settled.push("skipped"); return true; },
      recordFailure: async () => false,
    },
    clock: () => Date.now(),
  });
  await w.runOnce({ validateReminder: async () => true,
    notify: async () => again });
  assert.deepEqual(settled, ["sent"]);
});

test("AO5 notification dedup never evicts an unexpired key under flood", async () => {
  let sends = 0;
  const nd = notificationDispatcher({ database: null,
    pushTokens: { targets: async () => [
      { deviceId: "d1", provider: "fcm" }] },
    provider: { async send() { sends++; return { ok: true }; } },
    clock: () => 1_700_000_000_000 });
  assert.equal((await nd.dispatch("acc", "victim", "message")).sent, 1);
  for (let i = 0; i < 9999; i++)
    await nd.dispatch("acc", "k" + i, "message");
  assert.equal(sends, 10000);
  // Dedup map is now full of unexpired keys. A new key must
  // fail closed, never evict the oldest (victim) key.
  await assert.rejects(nd.dispatch("acc", "one-more", "message"),
    (e) => e.code === "rate_limited");
  const dup = await nd.dispatch("acc", "victim", "message");
  assert.equal(dup.duplicate, true);
  assert.equal(sends, 10000); // victim not re-notified
});

test("AO6 scheduled list shows nearest pending first, never hides it past 100", async (t) => {
  const db = await testDatabase(t);
  const A = uuid(), dA = uuid(), room = uuid(), nearest = uuid();
  const now = Date.now();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [A, A]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [dA, A]);
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)",
      [room, A]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, A]);
    // 101 pending rows (doomed/legacy rows past the live cap
    // accumulate until dispatch sweeps them): the nearest-due
    // job plus 100 further-future jobs.
    for (let i = 0; i < 101; i++) {
      const id = i === 0 ? nearest : uuid();
      await c.query(
        `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,
           revision,client_id,envelope,send_at,status)
         VALUES($1,$2,$3,$4,1,$5,'aGVsbG8',$6,'pending')`,
        [id, A, dA, room, uuid(),
         new Date(now + (i === 0 ? 60_000 : (i + 1) * 3600_000))]);
    }
  });
  const resolve = async () => ({ accountId: A, deviceId: dA });
  const list = await scheduledQueue(db, resolve).list("x");
  assert.equal(list.length, 100);
  // Pre-fix ORDER BY send_at DESC LIMIT 100 returned the 100
  // furthest-future jobs and hid the nearest-due one entirely.
  assert.equal(list[0].id, nearest);
  assert.ok(list.some((j) => j.id === nearest));
});
