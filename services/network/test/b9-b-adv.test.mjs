// B9-B adversarial next: AE1-AE6 (see REPORT.md). Embedded
// PGlite only; flags off, synthetic. No push/device/production
// claim.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { attachments } from "../attachments.mjs";
import { mlsService } from "../mls.mjs";
import { delivery } from "../delivery.mjs";
import { createBucketLimiter } from "../http.mjs";
import { rpc } from "../rpc.mjs";
import { notificationDispatcher, syntheticPushProvider }
  from "../notifications.mjs";
import { validateReminderJob } from "../reminders.mjs";
import { scheduleJob, dueJobs, dispatchDecision, cancelJob,
  rescheduleJob } from "../scheduled.mjs";

const Y10 = 10 * 365 * 86400_000;
async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dB = uuid(), room = uuid();
  const thumbB = createHash("sha256").update(dB).digest("base64url");
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
      await c.query(
        "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
        [d, createHash("sha256").update(d).digest("base64url")]);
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
  return { db, A, B, dA, dB, room, resolve, thumbB };
}

test("AE1 future-dated attachment manifest/grant cannot live for years",
  async (t) => {
    const { db, room, resolve } = await fixture(t);
    const T = Date.now(), sha = "A".repeat(43);
    let clock = T + Y10;
    const future = attachments(db, resolve, () => clock);
    const r = await future.reserve("A", { room, blobRef: "ae_blob_1",
      sizeBytes: 100, kind: "voice", sha256: sha });
    await future.complete("A", { id: r.id, sha256: sha });
    const { grant } = await future.grant("B", { id: r.id });
    clock = T;
    const now = attachments(db, resolve, () => clock);
    // Pre-fix: listed, and the 5-minute grant redeemed at +10 y.
    assert.deepEqual(await now.list("A", { room }), []);
    await assert.rejects(now.redeemGrant("B", { grant }),
      (e) => e.code === "unavailable");
    await assert.rejects(now.grant("B", { id: r.id }),
      (e) => e.code === "unavailable");
    // Sane manifest/grant flow unchanged.
    const ok = await now.reserve("A", { room, blobRef: "ae_blob_2",
      sizeBytes: 100, kind: "voice", sha256: sha });
    await now.complete("A", { id: ok.id, sha256: sha });
    assert.equal((await now.list("A", { room })).length, 1);
    const g2 = await now.grant("B", { id: ok.id });
    assert.equal((await now.redeemGrant("B", { grant: g2.grant })).blobRef,
      "ae_blob_2");
  });

test("AE2 future-dated MLS key package/welcome cannot be claimed for years",
  async (t) => {
    const { db, B, dB, room, resolve, thumbB } = await fixture(t);
    const T = Date.now();
    let clock = T + Y10;
    const future = mlsService(db, resolve, () => clock);
    const pkg = Buffer.from("x".repeat(100)).toString("base64url");
    await future.registerKeyPackage("B", { package: pkg, ttlMinutes: 5,
      credentialThumbprint: thumbB });
    // Seed a future-dated welcome (7 d life) for B's device.
    await db.transaction(async (c) => {
      await c.query(
        "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,1,'h')",
        [room]);
      await c.query(
        `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
         VALUES($1,$2,$3,1)`, [room, B, dB]);
      await c.query(
        `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at)
         VALUES($1,$2,$3,1,'d2VsY29tZQ',$4)`,
        [uuid(), room, dB, new Date(T + Y10)]);
    });
    clock = T;
    const now = mlsService(db, resolve, () => clock);
    // Pre-fix: 5-minute package claimed at +10 y.
    await assert.rejects(now.claimKeyPackage("A", { deviceId: dB }),
      (e) => e.code === "unavailable");
    assert.deepEqual(await now.claimWelcomes("B"), []);
    assert.equal((await now.keyPackageStatus("B")).stock, 0);
    // Sane package still registers and claims (register also
    // reaps the future-dated stock row).
    const reg = await now.registerKeyPackage("B", {
      package: Buffer.from("y".repeat(100)).toString("base64url"),
      ttlMinutes: 5, credentialThumbprint: thumbB });
    const claimed = await now.claimKeyPackage("A", { deviceId: dB });
    assert.equal(claimed.id, reg.id);
  });

test("AE3 future-dated rate buckets do not pin keys after correction",
  async (t) => {
    const { A, dA } = await fixture(t);
    const T = Date.now();
    let bt = T + Y10;
    const lim = createBucketLimiter({ now: () => bt });
    assert.equal(lim.allowed("k", 2), true);
    assert.equal(lim.allowed("k", 2), true);
    assert.equal(lim.allowed("k", 2), false);
    bt = T + 3600_000;
    // Pre-fix: still refused (resetAt years out).
    assert.equal(lim.allowed("k", 2), true);
    // Normal window still limits.
    assert.equal(lim.allowed("k", 2), true);
    assert.equal(lim.allowed("k", 2), false);
    // rpc mirror (Date.now-driven; stubbed serially, restored).
    const session = { relationships: { profile: async () => ({}) },
      delivery: {}, scope: async () => ({ accountId: A, deviceId: dA }) };
    const handler = rpc(session, { opEnabled: () => true });
    const realNow = Date.now;
    try {
      Date.now = () => T + Y10;
      let last;
      for (let i = 0; i < 61; i++)
        last = await handler("tok", { version: 1, op: "friends", data: {} });
      assert.equal(last.status, 429);
      Date.now = () => T + 3600_000;
      const after = await handler("tok",
        { version: 1, op: "friends", data: {} });
      assert.equal(after.status, 200);
    } finally { Date.now = realNow; }
  });

test("AE4 future-dated mute_until does not suppress dispatch for years",
  async (t) => {
    const { db, A, dA, room } = await fixture(t);
    const T = Date.now();
    await db.transaction((c) => c.query(
      "INSERT INTO orbit_chat_prefs(account_id,room_id,mute_until) VALUES($1,$2,$3)",
      [A, room, new Date(T + Y10)]));
    const provider = syntheticPushProvider();
    const disp = notificationDispatcher({ database: db,
      pushTokens: { targets: async () => [{ deviceId: dA, provider: "fcm" }] },
      provider, clock: () => T });
    // Pre-fix: {sent:0, muted:true} at +10 y mute.
    assert.equal((await disp.dispatch(A, "dk1", "message", room)).sent, 1);
    // A sane mute still suppresses.
    await db.transaction((c) => c.query(
      "UPDATE orbit_chat_prefs SET mute_until=$3 WHERE account_id=$1 AND room_id=$2",
      [A, room, new Date(T + 3600_000)]));
    assert.equal((await disp.dispatch(A, "dk2", "message", room)).muted, true);
    // Reminder validation mirror: future mute does not skip,
    // sane mute does. Meetup starts in 30 min, job at = now.
    const meetup = uuid();
    await db.transaction(async (c) => {
      await c.query(
        `INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,revision)
         VALUES($1,$2,$3,$4,1)`,
        [meetup, room, new Date(T + 30 * 60000), A]);
      await c.query(
        "INSERT INTO orbit_meetup_rsvps(meetup_id,account_id,going) VALUES($1,$2,true)",
        [meetup, A]);
      await c.query(
        "UPDATE orbit_chat_prefs SET mute_until=$3 WHERE account_id=$1 AND room_id=$2",
        [A, room, new Date(T + Y10)]);
    });
    const validate = validateReminderJob({ database: db, clock: () => T });
    const job = { planId: meetup, revision: 1, accountId: A,
      offsetMinutes: 30, at: T };
    assert.equal(await validate(job), true);
    await db.transaction((c) => c.query(
      "UPDATE orbit_chat_prefs SET mute_until=$3 WHERE account_id=$1 AND room_id=$2",
      [A, room, new Date(T + 3600_000)]));
    assert.equal(await validate(job), false);
  });

test("AE5 duplicate identical edit does not append forever", async (t) => {
  const { db, room, resolve } = await fixture(t);
  const del = delivery(db, resolve);
  const sent = await del.send("A", { room, rev: 1, clientId: uuid(),
    envelope: "aGVsbG8" });
  const edit = (envelope) => del.edit("A", { room, rev: 1,
    clientId: uuid(), envelope, target: sent.event.id });
  const first = await edit("d29ybGQ");
  assert.equal(first.duplicate, false);
  // Pre-fix: seq 3, 4, ... for identical repeats.
  for (let i = 0; i < 3; i++) {
    const again = await edit("d29ybGQ");
    assert.equal(again.duplicate, true);
    assert.equal(again.event.seq, first.event.seq);
  }
  // Editing to a different envelope, then back, still appends.
  const other = await edit("aGVsbG8");
  assert.equal(other.duplicate, false);
  assert.ok(other.event.seq > first.event.seq);
  const back = await edit("d29ybGQ");
  assert.equal(back.duplicate, false);
  assert.ok(back.event.seq > other.event.seq);
});

test("AE6 scheduled pure helpers are bounded and shape-safe", () => {
  const T = Date.now();
  const base = { id: "j1", room: "r1", rev: 1, clientId: "c1",
    envelope: "ZW52", sendAt: T + 60000 };
  assert.equal(scheduleJob(base, T).status, "pending");
  // Pre-fix: 100k id / 1M envelope / +100 y sendAt accepted.
  assert.throws(() => scheduleJob({ ...base, id: "x".repeat(129) }, T),
    /invalid_job/);
  assert.throws(() => scheduleJob({ ...base, envelope: "e".repeat(16385) }, T),
    /invalid_job/);
  assert.throws(() => scheduleJob({ ...base, sendAt: T + Y10 }, T),
    /invalid_time/);
  assert.throws(() => scheduleJob(null, T), /invalid_job/);
  const job = scheduleJob(base, T);
  assert.throws(() => rescheduleJob(job, T + Y10, T), /invalid_time/);
  assert.equal(rescheduleJob(job, T + 120000, T).sendAt, T + 120000);
  // Pre-fix: TypeError crashes on null/non-array.
  assert.deepEqual(dueJobs(null, T), []);
  assert.deepEqual(dueJobs([null, "x", { status: "pending", sendAt: NaN }], T),
    []);
  assert.deepEqual(dueJobs([job], T + 60000).map((j) => j.id), ["j1"]);
  assert.equal(dispatchDecision(null, null, T).action, "fail");
  assert.equal(cancelJob(null), null);
  assert.equal(cancelJob(job).status, "cancelled");
});
