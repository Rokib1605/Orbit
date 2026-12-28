// B12-B adversarial next: AH1-AH6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic/plaintext-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { attachments } from "../attachments.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { createReminderDispatcher } from "../reminders.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { delivery } from "../delivery.mjs";
import { chatControls } from "../chat-controls.mjs";

const digest = createHash("sha256").update("x").digest("base64url");
async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), C = uuid(),
    dA = uuid(), dB = uuid(), dC = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB], [C, dC]]) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2) ON CONFLICT DO NOTHING",
        [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, A]);
    for (const a of [A, B, C])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, a]);
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA }
    : access === "B" ? { accountId: B, deviceId: dB }
    : { accountId: C, deviceId: dC };
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, C, dA, dB, dC, room, resolve, q };
}

test("AH1 doomed attachment manifests burn no quota", async (t) => {
  const { db, A, B, room, resolve } = await fixture(t);
  const T = Date.now();
  const seed = (account, rev, tag) => db.transaction(async (c) => {
    for (let i = 0; i < 8; i++)
      await c.query(
        `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,
           size_bytes,kind,status,expires_at,roster_revision,sha256)
         VALUES($1,$2,$3,$4,$5,'file','ready',$6,$7,$8)`,
        [uuid(), account, room, tag + "blob" + i, 25 * 1024 * 1024,
         new Date(T + 86400000), rev, digest]);
  });
  // 8 x 25 MiB at retired revision 4 = the whole 200 MiB quota.
  await seed(A, 4, "doomed");
  const att = attachments(db, resolve, () => T);
  // Pre-fix: unavailable (doomed rows filled the quota).
  const fresh = await att.reserve("A", { room, blobRef: "freshblob1",
    sizeBytes: 1024, kind: "file", sha256: digest });
  assert.equal(fresh.status, "pending");
  // Sane quota still exact: viable manifests fill B's quota.
  await seed(B, 5, "viable");
  await assert.rejects(att.reserve("B", { room, blobRef: "freshblob2",
    sizeBytes: 1024, kind: "file", sha256: digest }),
    (e) => e.code === "unavailable");
});

test("AH2 doomed scheduled jobs burn no cap and settle early",
  async (t) => {
    const { db, A, B, dA, dB, room, resolve, q } = await fixture(t);
    const T = Date.now();
    const seed = (account, device, rev) => db.transaction(async (c) => {
      for (let i = 0; i < 100; i++)
        await c.query(
          `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,
             revision,client_id,envelope,send_at)
           VALUES($1,$2,$3,$4,$5,$6,'AAAA',$7)`,
          [uuid(), account, device, room, rev, uuid(),
           new Date(T + 86400000)]);
    });
    await seed(A, dA, 4); // retired revision: deterministically doomed
    const sched = scheduledQueue(db, resolve, () => T);
    // Pre-fix: rate_limited (100 doomed jobs filled the cap).
    const fresh = await sched.schedule("A", { room, clientId: uuid(),
      envelope: "AAAA", sendAt: new Date(T + 3600000).toISOString() });
    assert.equal(fresh.status, "pending");
    // dispatchDue settles doomed pending visibly, 50 per tick,
    // and leaves the viable fresh job pending.
    const first = await sched.dispatchDue(null, T);
    assert.equal(first.length, 50);
    assert.ok(first.every((r) => r.status === "failed" &&
      r.failure === "roster_changed"));
    assert.equal((await sched.dispatchDue(null, T)).length, 50);
    assert.deepEqual(await sched.dispatchDue(null, T), []);
    assert.equal((await q(
      "SELECT status,envelope FROM orbit_scheduled WHERE id=$1",
      [fresh.id]))[0].status, "pending");
    assert.equal((await q(
      `SELECT count(*)::int AS n FROM orbit_scheduled
       WHERE account_id=$1 AND status='failed' AND envelope IS NULL`,
      [A]))[0].n, 100);
    // Sane cap still exact: 100 viable jobs fill B's cap.
    await seed(B, dB, 5);
    await assert.rejects(sched.schedule("B", { room, clientId: uuid(),
      envelope: "AAAA", sendAt: new Date(T + 3600000).toISOString() }),
      (e) => e.code === "rate_limited");
  });

test("AH3 reminder done-set is per device+provider", async () => {
  const sent = [];
  let apnsAttempts = 0;
  const provider = { synthetic: true, async send(m) {
    sent.push(m.provider);
    if (m.provider === "apns" && ++apnsAttempts === 1)
      throw new Error("boom");
    return { ok: true };
  } };
  const notify = createReminderDispatcher({
    pushTokens: { targets: async () => [
      { deviceId: "dev1", provider: "fcm" },
      { deviceId: "dev1", provider: "apns" }] },
    provider });
  // Pre-fix: apns was skipped in the same fan-out (done keyed
  // by deviceId), first call returned sent:1 targets:2.
  await assert.rejects(notify({ jobId: "job1", accountId: "acc1" }),
    /boom/);
  const retry = await notify({ jobId: "job1", accountId: "acc1" });
  assert.equal(retry.sent, 1); // only apns re-attempted
  assert.deepEqual(sent, ["fcm", "apns", "apns"]); // fcm not re-sent
  // A malformed provider result is a failure, not a delivery:
  // it throws and the target stays retryable.
  let calls = 0;
  const flaky = createReminderDispatcher({
    pushTokens: { targets: async () => [
      { deviceId: "dev2", provider: "fcm" }] },
    provider: { synthetic: true, async send() {
      return ++calls === 1 ? { ok: false } : { ok: true };
    } } });
  await assert.rejects(flaky({ jobId: "job2", accountId: "acc1" }),
    /invalid provider result/);
  assert.equal((await flaky({ jobId: "job2", accountId: "acc1" })).sent, 1);
});

test("AH4 notification provider result shape is honoured", async () => {
  const T = Date.now();
  let now = T, ok = false;
  const nd = notificationDispatcher({ database: null,
    pushTokens: { targets: async () => [
      { deviceId: "d1", provider: "fcm" }] },
    provider: { async send() { return { ok }; } },
    clock: () => now });
  // Pre-fix: sent:1 and no retry queued for {ok:false}.
  assert.deepEqual(await nd.dispatch("acc", "k1", "message"),
    { sent: 0, expired: 0, targets: 1 });
  assert.equal(nd.pendingRetries(), 1);
  // Retry with a sane result delivers and drains.
  ok = true;
  now = T + 61000;
  assert.deepEqual(await nd.runRetries(),
    { attempted: 1, dropped: 0, pending: 0 });
  // Sane dispatch still counts sent; expired still counts expired.
  assert.deepEqual(await nd.dispatch("acc", "k2", "message"),
    { sent: 1, expired: 0, targets: 1 });
  // roomId shape is validated, not retained verbatim.
  await assert.rejects(nd.dispatch("acc", "k3", "message", { x: 1 }),
    (e) => e.code === "invalid_request");
  await assert.rejects(nd.dispatch("acc", "k4", "message", "r".repeat(129)),
    (e) => e.code === "invalid_request");
});

test("AH5 member removal suspends MLS and queues rekey", async (t) => {
  const { db, A, B, C, dA, dB, dC, room, resolve, q } = await fixture(t);
  await db.transaction(async (c) => {
    await c.query(
      `INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,suspended)
       VALUES($1,3,'h',false)`, [room]);
    for (const [a, d] of [[A, dA], [B, dB], [C, dC]])
      await c.query(
        `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
         VALUES($1,$2,$3,0)`, [room, a, d]);
  });
  const del = delivery(db, resolve);
  // Pre-fix: suspended stayed false, no rekey queued, and the
  // remaining members could keep sending to the old roster.
  assert.deepEqual(await del.remove("A", { room, rev: 5, member: C }),
    { rev: 6, closed: false });
  assert.equal((await q(
    "SELECT suspended FROM orbit_mls_groups WHERE room_id=$1",
    [room]))[0].suspended, true);
  const queue = await q(
    `SELECT device_id,reason,status FROM orbit_mls_rekey_queue
     WHERE room_id=$1`, [room]);
  assert.deepEqual(queue, [{ device_id: dC, reason: "device_removed",
    status: "pending" }]);
  await assert.rejects(del.send("A", { room, rev: 6, clientId: uuid(),
    envelope: "AAAA" }), (e) => e.code === "unavailable");
  // A removal that closes the room queues nothing (Z1: a
  // pending rekey in a closed room would strand forever).
  const room2 = uuid();
  await db.transaction(async (c) => {
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)",
      [room2, A]);
    for (const a of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, a]);
    await c.query(
      `INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,suspended)
       VALUES($1,0,'h',false)`, [room2]);
    await c.query(
      `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
       VALUES($1,$2,$3,0)`, [room2, B, dB]);
  });
  assert.deepEqual(await del.remove("A", { room: room2, rev: 1, member: B }),
    { rev: 2, closed: true });
  assert.deepEqual(await q(
    "SELECT 1 FROM orbit_mls_rekey_queue WHERE room_id=$1", [room2]), []);
});

test("AH6 chat-pref set replay is idempotent, no version bump",
  async (t) => {
    const { db, room, resolve } = await fixture(t);
    const cc = chatControls(db, resolve);
    const first = await cc.set("A",
      { room, pinned: true, expectedVersion: 0 });
    assert.equal(first.version, 1);
    // Pre-fix: exact lost-response retry failed id_conflict,
    // and a bare no-op set bumped the version to 2.
    const replay = await cc.set("A",
      { room, pinned: true, expectedVersion: 0 });
    assert.equal(replay.version, 1);
    assert.equal(replay.pinned, true);
    assert.equal((await cc.set("A", { room, pinned: true })).version, 1);
    // A state-changing set still enforces expectedVersion.
    await assert.rejects(cc.set("A",
      { room, pinned: false, expectedVersion: 0 }),
      (e) => e.code === "id_conflict");
    const changed = await cc.set("A",
      { room, pinned: false, expectedVersion: 1 });
    assert.equal(changed.version, 2);
    assert.equal(changed.pinned, false);
  });
