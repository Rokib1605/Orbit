// B11-B adversarial next: AG1-AG6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic/plaintext-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { relationships } from "../relationships.mjs";
import { mlsService } from "../mls.mjs";
import { sessions } from "../sessions.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { reminderWorker } from "../reminders.mjs";
import { inbox } from "../inbox.mjs";

const Y10 = 10 * 365 * 86400_000;
async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dA2 = uuid(), dB = uuid(),
    room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [A, dA2], [B, dB]]) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2) ON CONFLICT DO NOTHING",
        [a, a]);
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
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, dA, dA2, dB, room, resolve, q };
}

test("AG1 future-dated invites burn no issuer cap slots", async (t) => {
  const { db, A, resolve, q } = await fixture(t);
  const T = Date.now();
  await db.transaction(async (c) => {
    for (let i = 0; i < 12; i++)
      await c.query(
        "INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES($1,$2,$3)",
        ["future" + i, A, new Date(T + Y10)]);
  });
  const rel = relationships(db, resolve, () => T);
  // Pre-fix: invite_limit (12 future rows filled the cap).
  assert.ok((await rel.invite("A")).code);
  assert.equal((await q(
    "SELECT count(*)::int AS n FROM orbit_invites WHERE issuer=$1", [A]))[0].n,
    1); // future rows reaped, only the fresh code remains
  // Sane cap still exact: 11 more live codes fill it.
  await db.transaction(async (c) => {
    for (let i = 0; i < 11; i++)
      await c.query(
        "INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES($1,$2,$3)",
        ["sane" + i, A, new Date(T + 300000)]);
  });
  await assert.rejects(rel.invite("A"), (e) => e.code === "invite_limit");
});

test("AG2 future-dated MLS commits burn no commit rate", async (t) => {
  const { db, A, dA, room, resolve } = await fixture(t);
  const T = Date.now();
  await db.transaction(async (c) => {
    await c.query(
      "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,0,'x')",
      [room]);
    await c.query(
      `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
       VALUES($1,$2,$3,0)`, [room, A, dA]);
    for (let i = 0; i < 60; i++)
      await c.query(
        `INSERT INTO orbit_mls_commits(id,room_id,epoch_from,sender_device,
           commit_hash,commit,created_at) VALUES($1,$2,$3,$4,'h','abc',$5)`,
        [uuid(), room, 1000 + i, dA, new Date(T + Y10)]);
  });
  const mls = mlsService(db, resolve, () => T);
  // Pre-fix: rate_limited (60 future stamps counted as recent).
  const r = await mls.commit("A",
    { room, commitId: uuid(), epoch: 0, commit: "abc", add: [], remove: [] });
  assert.equal(r.epoch, 1);
  // Sane rate still exact: 60 in-window stamps limit the device.
  await db.transaction(async (c) => {
    for (let i = 0; i < 60; i++)
      await c.query(
        `INSERT INTO orbit_mls_commits(id,room_id,epoch_from,sender_device,
           commit_hash,commit,created_at) VALUES($1,$2,$3,$4,'h','abc',$5)`,
        [uuid(), room, 2000 + i, dA, new Date(T)]);
  });
  await assert.rejects(mls.commit("A",
    // B99-A: distinct blob -- reusing "abc" now trips the
    // B83-C replay-hash id_conflict before the rate check
    // this arm exists to prove.
    { room, commitId: uuid(), epoch: 1, commit: "abd", add: [], remove: [] }),
    (e) => e.code === "rate_limited");
});

test("AG3 future-dated sessions neither act nor count as live",
  async (t) => {
    const { db, A, B, dA, dA2, dB, q } = await fixture(t);
    const T = Date.now();
    const hash = (v) => createHash("sha256").update(v).digest("base64url");
    const saneTok = "s".repeat(43), saneTok2 = "t".repeat(43),
      futureTok = "f".repeat(43);
    const seedSession = (account, device, tok, accessUntil, expiresAt) =>
      db.transaction((c) => c.query(
        `INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,
           access_until,expires_at) VALUES($1,$2,$3,$4,$5,$6)`,
        [uuid(), account, device, hash(tok),
         new Date(accessUntil), new Date(expiresAt)]));
    await seedSession(A, dA, saneTok, T + 300000, T + 3600000);
    await seedSession(A, dA, "g".repeat(43), T + Y10, T + Y10 + 3600000);
    await seedSession(A, dA2, futureTok, T + Y10, T + Y10 + 3600000);
    await db.transaction((c) => c.query(
      `INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
       VALUES($1,$2,'fcm',$3)`, [dA, A, "h".repeat(43)]));
    const sess = sessions(db, () => T);
    await sess.availability.set(saneTok, { status: "quiet", ttlMinutes: 60 });
    await sess.logout(saneTok);
    // Pre-fix: quiet stayed true and the push token was retained
    // (future sessions counted as live).
    assert.equal(sess.availability.quietInfo(A, T).quiet, false);
    assert.equal((await q(
      "SELECT count(*)::int AS n FROM orbit_push_tokens WHERE device_id=$1",
      [dA]))[0].n, 0);
    // Revoke arm: same other-live bound.
    await seedSession(A, dA, saneTok2, T + 300000, T + 3600000);
    await sess.availability.set(saneTok2, { status: "quiet", ttlMinutes: 60 });
    await sess.revokeDevice(saneTok2, dA);
    assert.equal(sess.availability.quietInfo(A, T).quiet, false);
    // Pre-fix: the future-dated token could still logout (act).
    await assert.rejects(sess.logout(futureTok), (e) => e.code === "sign_in");
    assert.equal((await q(
      `SELECT count(*)::int AS n FROM orbit_sessions
       WHERE device_id=$1 AND ended_at IS NULL`, [dA2]))[0].n, 1);
    // Sane other session still keeps availability on logout.
    const dB2 = uuid();
    await db.transaction((c) => c.query(
      "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dB2, B]));
    await seedSession(B, dB, "u".repeat(43), T + 300000, T + 3600000);
    await seedSession(B, dB2, "v".repeat(43), T + 300000, T + 3600000);
    await sess.availability.set("u".repeat(43),
      { status: "quiet", ttlMinutes: 60 });
    await sess.logout("u".repeat(43));
    assert.equal(sess.availability.quietInfo(B, T).quiet, true);
  });

test("AG4 future next_attempt_at does not park a due scheduled job",
  async (t) => {
    const { db, A, dA, room, resolve, q } = await fixture(t);
    const T = Date.now();
    const parked = uuid(), deferred = uuid();
    await db.transaction(async (c) => {
      await c.query(
        `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,
           revision,client_id,envelope,send_at,next_attempt_at)
         VALUES($1,$2,$3,$4,1,$5,'aGVsbG8',$6,$7)`,
        [parked, A, dA, room, uuid(), new Date(T - 1000), new Date(T + Y10)]);
      await c.query(
        `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,
           revision,client_id,envelope,send_at,next_attempt_at)
         VALUES($1,$2,$3,$4,1,$5,'aGVsbG8',$6,$7)`,
        [deferred, A, dA, room, uuid(), new Date(T - 1000),
         new Date(T + 600000)]);
    });
    const sq = scheduledQueue(db, resolve, () => T);
    // Pre-fix: dispatchDue returned [] and the job stayed pending.
    const results = await sq.dispatchDue(null, T);
    assert.deepEqual(results.map((r) => [r.id, r.status]),
      [[parked, "sent"]]);
    // Sane deferral inside the backoff bound still waits.
    assert.equal((await q(
      "SELECT status FROM orbit_scheduled WHERE id=$1", [deferred]))[0].status,
      "pending");
  });

test("AG5 future claimed_at reminder lease is reclaimable", async (t) => {
  const { db, A, q } = await fixture(t);
  const T = Date.now();
  await db.transaction(async (c) => {
    const seed = (id, at, claimedAt) => c.query(
      `INSERT INTO orbit_reminder_jobs(job_id,plan_id,revision,account_id,
         offset_minutes,at,status,claimed_at)
       VALUES($1,'p',1,$2,10,$3,'claimed',$4)`,
      [id, A, new Date(at), new Date(claimedAt)]);
    await seed("j1", T - 300000, T + Y10); // in window, future claim
    await seed("j2", T - 1800000, T + Y10); // stale, future claim
    await seed("j3", T - 300000, T - 10000); // sane fresh lease
  });
  // Pre-fix: claimDue returned [] and j1/j2 stayed claimed.
  const claimed = await reminderWorker(db, () => T).claimDue(T);
  assert.deepEqual(claimed.map((j) => j.jobId), ["j1"]);
  assert.equal(claimed[0].claimedAt, T);
  const rows = await q(
    "SELECT job_id,status FROM orbit_reminder_jobs ORDER BY job_id");
  assert.deepEqual(rows.map((r) => [r.job_id, r.status]),
    [["j1", "claimed"], ["j2", "skipped"], ["j3", "claimed"]]);
});

test("AG6 inbox syncAll bounds the delivery adapter page", async () => {
  const T = Date.now();
  const roomId = uuid();
  const mk = (page) => inbox(
    { transaction: async (w) => w({}) },
    async () => ({ accountId: uuid(), deviceId: uuid() }),
    { sync: async () => page },
    async () => {}, () => T);
  // Pre-fix: 5,000 events returned at limit 50, defeating the
  // entries*limit <= 200 response bound; non-array events were
  // handed to the client as-is.
  for (const page of [null, { next: 0 }, { events: "x".repeat(5000) },
    { events: Array.from({ length: 5000 }, (_, i) => ({ seq: i + 1 })),
      next: 5000 }]) {
    const r = await mk(page).syncAll("A",
      { cursors: { [roomId]: 0 }, limit: 50 });
    assert.deepEqual(r.rooms[roomId], { error: "internal_error" });
  }
  // Sane page within the limit passes through unchanged.
  const sane = { rev: 1, floor: 0, events: [{ seq: 1 }, { seq: 2 }],
    next: 2, receipts: [], more: false };
  const r = await mk(sane).syncAll("A",
    { cursors: { [roomId]: 0 }, limit: 50 });
  assert.deepEqual(r.rooms[roomId], sane);
});
