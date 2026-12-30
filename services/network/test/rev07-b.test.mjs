// REV-07 piece B: attachment redeem burn-order (F17), MLS
// retention pruning (flag-off), privacy export/deletion previews
// (flag-off, counts only). Embedded PGlite only; no real
// PostgreSQL, no production/crypto/auth claim. Concurrent-redeem
// assertion runs on serialized embedded transactions, so it
// proves exactly-once outcome, not real-PG lock behaviour.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { pruneMlsRetention } from "../mls.mjs";
import { privacyService, exportPreview, deletionPreview } from "../privacy.mjs";
import { NetworkFailure } from "../delivery.mjs";

const DAY = 86400_000;
const ago = (days) => new Date(Date.now() - days * DAY);

async function seedPeople(db, n = 2) {
  const people = Array.from({ length: n },
    () => ({ accountId: uuid(), deviceId: uuid() }));
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
  });
  return people;
}
const count = async (db, sql, params = []) =>
  db.transaction(async (c) => (await c.query(sql, params)).rows[0].n);

test("redeem: failing checks do not burn; success burns once", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await seedPeople(db);
  const room = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a.accountId]);
    for (const p of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, p.accountId]);
  });
  const s = sessions(db);
  const A = (await s.issue({ issuer: "test", subject: a.accountId, deviceId: a.deviceId })).access;
  const B = (await s.issue({ issuer: "test", subject: b.accountId, deviceId: b.deviceId })).access;
  const digest = "A".repeat(43);
  const reserved = await s.attachments.reserve(A, { room, blobRef: "blob_rev07_1",
    sizeBytes: 1024, kind: "image", sha256: digest });
  await s.attachments.complete(A, { id: reserved.id, sha256: digest });
  const redeemedAt = () => count(db,
    "SELECT count(*)::int AS n FROM orbit_attachment_grants WHERE redeemed_at IS NOT NULL");

  // Roster revision moves after grant issuance: redeem fails
  // unavailable and the grant must NOT be burned.
  const { grant } = await s.attachments.grant(B, { id: reserved.id });
  await db.transaction((c) => c.query(
    "UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1", [room]));
  await assert.rejects(s.attachments.redeemGrant(B, { grant }),
    (e) => e.code === "unavailable");
  assert.equal(await redeemedAt(), 0);
  // Wrong account/device also fails without burning.
  await db.transaction((c) => c.query(
    "UPDATE orbit_rooms SET revision=revision-1 WHERE id=$1", [room]));
  await assert.rejects(s.attachments.redeemGrant(A, { grant }),
    (e) => e.code === "unavailable");
  assert.equal(await redeemedAt(), 0);
  // Same grant now succeeds exactly once; second redeem unavailable.
  const ok = await s.attachments.redeemGrant(B, { grant });
  assert.equal(ok.id, reserved.id);
  assert.equal(ok.sha256, digest);
  assert.equal(await redeemedAt(), 1);
  await assert.rejects(s.attachments.redeemGrant(B, { grant }),
    (e) => e.code === "unavailable");

  // B1-B supersedes the old pin here: remove() now REVOKES live
  // unredeemed grants in the same transaction, so redeem after
  // delete fails and even test-only SQL restoring 'ready' does
  // not revive the grant (delete is revocation, not a pause).
  // A fresh grant after restore works (recovery path unchanged).
  const { grant: grant2 } = await s.attachments.grant(B, { id: reserved.id });
  await s.attachments.remove(A, { id: reserved.id });
  await assert.rejects(s.attachments.redeemGrant(B, { grant: grant2 }),
    (e) => e.code === "unavailable");
  assert.equal(await redeemedAt(), 1);
  await db.transaction((c) => c.query(
    "UPDATE orbit_attachments SET status='ready' WHERE id=$1", [reserved.id]));
  await assert.rejects(s.attachments.redeemGrant(B, { grant: grant2 }),
    (e) => e.code === "unavailable");
  const { grant: grant2b } = await s.attachments.grant(B, { id: reserved.id });
  assert.equal((await s.attachments.redeemGrant(B, { grant: grant2b })).id,
    reserved.id);

  // Concurrent redeems of one grant: exactly one wins.
  const { grant: grant3 } = await s.attachments.grant(B, { id: reserved.id });
  const settled = await Promise.allSettled([
    s.attachments.redeemGrant(B, { grant: grant3 }),
    s.attachments.redeemGrant(B, { grant: grant3 }),
  ]);
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(settled.filter((r) => r.status === "rejected" &&
    r.reason.code === "unavailable").length, 1);
});

test("mls retention: disabled/dry-run delete nothing; guarded prune spares live", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await seedPeople(db);
  const rooms = { live: uuid(), candA: uuid(), candB: uuid(),
    recentClosed: uuid(), pendingRekey: uuid() };
  await db.transaction(async (c) => {
    const room = async (id, closed) => {
      await c.query(
        "INSERT INTO orbit_rooms(id,kind,owner,closed) VALUES($1,'group',$2,$3)",
        [id, a.accountId, closed]);
      for (const p of [a, b])
        await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [id, p.accountId]);
    };
    const group = async (id, updatedDaysAgo, { commits = 1, welcome = true,
      rekey = null } = {}) => {
      await c.query(
        "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,updated_at) VALUES($1,1,'h',$2)",
        [id, ago(updatedDaysAgo)]);
      for (const p of [a, b])
        await c.query(
          "INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,0)",
          [id, p.accountId, p.deviceId]);
      for (let i = 0; i < commits; i++)
        await c.query(
          `INSERT INTO orbit_mls_commits(id,room_id,epoch_from,sender_device,commit_hash,commit,created_at)
           VALUES($1,$2,$3,$4,'h','blob',$5)`,
          [uuid(), id, i, a.deviceId, ago(updatedDaysAgo)]);
      if (welcome)
        await c.query(
          `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at)
           VALUES($1,$2,$3,1,'blob',$4)`,
          [uuid(), id, b.deviceId, new Date(Date.now() + DAY)]);
      if (rekey)
        await c.query(
          `INSERT INTO orbit_mls_rekey_queue(id,room_id,device_id,reason,status,created_at)
           VALUES($1,$2,$3,'device_revoked',$4,$5)`,
          [uuid(), id, b.deviceId, rekey, ago(updatedDaysAgo)]);
    };
    await room(rooms.live, false); await group(rooms.live, 200);
    await room(rooms.candA, true);
    await group(rooms.candA, 200, { commits: 2, rekey: "done" });
    await room(rooms.candB, true); await group(rooms.candB, 200);
    await room(rooms.recentClosed, true); await group(rooms.recentClosed, 1);
    await room(rooms.pendingRekey, true);
    await group(rooms.pendingRekey, 200, { rekey: "pending" });
    // Key packages: one for a revoked device, one live.
    const revokedDevice = uuid();
    await c.query(
      "INSERT INTO orbit_devices(id,account_id,revoked_at) VALUES($1,$2,now())",
      [revokedDevice, a.accountId]);
    for (const [dev, hash] of [[revokedDevice, "revoked-hash"],
        [a.deviceId, "live-hash"]])
      await c.query(
        `INSERT INTO orbit_mls_key_packages(id,account_id,device_id,package_hash,package,expires_at)
         VALUES($1,$2,$3,$4,'blob',$5)`,
        [uuid(), a.accountId, dev, hash, new Date(Date.now() + DAY)]);
    // Claim audit: 100d (past 90d retention) and 10d (kept).
    for (const days of [100, 10])
      await c.query(
        `INSERT INTO orbit_mls_claim_audit(id,claimer_account,claimer_device,target_device,package_id,claimed_at)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [uuid(), a.accountId, a.deviceId, b.deviceId, uuid(), ago(days)]);
  });
  const groups = () => count(db, "SELECT count(*)::int AS n FROM orbit_mls_groups");
  assert.equal(await groups(), 5);

  // Default: disabled, deletes nothing even with retentionDays.
  const off = await db.transaction((c) =>
    pruneMlsRetention(c, { retentionDays: 90, dryRun: false }));
  assert.equal(off.enabled, false);
  assert.equal(await groups(), 5);

  // Enabled dry-run (default dryRun): total eligible, no deletes.
  // Welcomes eligible = all closed-room welcomes (candA, candB,
  // recentClosed, pendingRekey) = 4; live welcome excluded.
  const dry = await db.transaction((c) =>
    pruneMlsRetention(c, { enabled: true, retentionDays: 90 }));
  assert.equal(dry.dryRun, true);
  assert.equal(dry.candidateGroups, 2);
  assert.equal(dry.excludedPendingRekeyGroups, 1);
  assert.deepEqual(dry.counts, { groups: 2, members: 4, commits: 3,
    welcomes: 4, rekeyQueue: 1, keyPackages: 1, claimAudit: 1 });
  assert.equal(await groups(), 5);

  // Real run, batch=1: at most one candidate group per run.
  const run1 = await db.transaction((c) => pruneMlsRetention(c,
    { enabled: true, dryRun: false, retentionDays: 90, batch: 1 }));
  assert.equal(run1.candidateGroups, 1);
  assert.ok(run1.counts.commits <= 1 && run1.counts.groups <= 1);
  // Drain with normal batch until candidates are gone.
  for (let i = 0; i < 5; i++)
    await db.transaction((c) => pruneMlsRetention(c,
      { enabled: true, dryRun: false, retentionDays: 90 }));
  // Live, recent-closed and pending-rekey groups survive.
  assert.equal(await groups(), 3);
  for (const id of [rooms.live, rooms.recentClosed, rooms.pendingRekey])
    assert.equal(await count(db,
      "SELECT count(*)::int AS n FROM orbit_mls_groups WHERE room_id=$1", [id]), 1);
  // Live group material untouched.
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_mls_commits WHERE room_id=$1",
    [rooms.live]), 1);
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_mls_welcomes WHERE room_id=$1",
    [rooms.live]), 1);
  // Closed-room welcomes gone (incl. recent/pending-rekey rooms);
  // revoked-device stock gone, live stock kept; recent audit kept.
  assert.equal(await count(db, "SELECT count(*)::int AS n FROM orbit_mls_welcomes"), 1);
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_mls_key_packages"), 1);
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_mls_claim_audit"), 1);
  // Invalid retention is refused, never defaulted.
  await assert.rejects(db.transaction((c) =>
    pruneMlsRetention(c, { enabled: true, retentionDays: 7 })),
    (e) => e.code === "invalid_request");
});

test("privacy previews: counts only, blockers, auth, rpc flag gating", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await seedPeople(db);
  const room = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a.accountId]);
    for (const p of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, p.accountId]);
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [a.accountId, b.accountId].sort());
    await c.query(
      `INSERT INTO orbit_events(room_id,seq,id,sender,device_id,client_id,revision,envelope)
       VALUES($1,1,$2,$3,$4,$5,1,'SECRET-ENVELOPE-CONTENT')`,
      [room, uuid(), a.accountId, a.deviceId, uuid()]);
    const poll = uuid();
    await c.query(
      "INSERT INTO orbit_polls(id,room_id,creator,question,options) VALUES($1,$2,$3,'SECRET-Q','[]')",
      [poll, room, a.accountId]);
    await c.query(
      "INSERT INTO orbit_poll_votes(poll_id,account_id,option_index) VALUES($1,$2,0)",
      [poll, a.accountId]);
    await c.query(
      `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,size_bytes,kind,status,expires_at,roster_revision)
       VALUES($1,$2,$3,'blob_rev07_priv',2048,'image','ready',$4,1)`,
      [uuid(), a.accountId, room, new Date(Date.now() + DAY)]);
    // Sole-roster MLS group in the owned open room: deletion blocker.
    await c.query(
      "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,0,'h')",
      [room]);
    await c.query(
      "INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,0)",
      [room, a.accountId, a.deviceId]);
  });
  const resolve = async (c, access) => {
    if (access !== "good-token") throw new NetworkFailure("sign_in");
    return { accountId: a.accountId, deviceId: a.deviceId };
  };
  const privacy = privacyService(db, resolve);
  const exp = await privacy.exportPreview("good-token");
  assert.equal(exp.previewOnly, true);
  assert.equal(exp.categories.devices, 1);
  assert.equal(exp.categories.friends, 1);
  assert.equal(exp.categories.eventsSent, 1);
  assert.equal(exp.categories.attachments, 1);
  assert.equal(exp.categories.attachmentBytes, 2048);
  assert.equal(exp.categories.mlsRosterMemberships, 1);
  const serialized = JSON.stringify(exp);
  assert.ok(!serialized.includes("SECRET"));
  assert.ok(!serialized.includes(a.accountId));
  assert.ok(!serialized.includes(room));
  await assert.rejects(privacy.exportPreview("bad"),
    (e) => e.code === "sign_in");

  const del = await privacy.deletionPreview("good-token");
  assert.equal(del.previewOnly, true);
  assert.equal(del.eligible, false);
  assert.equal(del.graceDays, null);
  assert.deepEqual(del.blockers, [
    { type: "owned_group_rooms_with_other_members", count: 1 },
    { type: "mls_sole_roster_open_groups", count: 1 },
  ]);
  assert.equal(del.wouldDelete.account, 1);
  assert.equal(del.wouldDelete.attachments, 1);
  assert.equal(del.retainedOrAnonymized.eventsSent, 1);
  assert.equal(del.retainedOrAnonymized.pollsCreated, 1);
  // Preview deleted nothing.
  assert.equal(await count(db, "SELECT count(*)::int AS n FROM orbit_accounts"), 2);
  // Bare account with no blockers is eligible; unknown account fails.
  const bare = await db.transaction((c) => deletionPreview(c, b.accountId));
  assert.equal(bare.blockers.length, 0);
  assert.equal(bare.eligible, true);
  await assert.rejects(db.transaction((c) => exportPreview(c, uuid())),
    (e) => e.code === "unavailable");

  // RPC gating: exact-field {}, auth, flag modes.
  const stub = { relationships: {}, delivery: {}, privacy,
    scope: async () => ({ accountId: a.accountId, deviceId: a.deviceId }) };
  const req = (op, data = {}) => ({ version: 1, op, data });
  const call = (flags, access = "good-token", op = "account_export_preview",
      data = {}) => rpc(stub, flags)(access, req(op, data));
  assert.equal((await call(featureFlags(""))).status, 403); // lab default off
  const on = await call(featureFlags("privacy:on", "lab"));
  assert.equal(on.status, 200);
  assert.equal(on.body.result.previewOnly, true);
  assert.equal((await call(featureFlags("privacy:on", "lab"),
    "good-token", "account_deletion_preview")).status, 200);
  // Exact-field: any extra field is invalid_request.
  assert.equal((await call(featureFlags("privacy:on", "lab"),
    "good-token", "account_export_preview", { account: a.accountId })).status, 400);
  // Auth required when enabled.
  assert.equal((await call(featureFlags("privacy:on", "lab"), "bad")).status, 401);
  // Staging: synthetic ack required. Production + unknown mode: forced off.
  assert.equal((await call(featureFlags("privacy:on", "staging", false))).status, 403);
  assert.equal((await call(featureFlags("privacy:on", "staging", true))).status, 200);
  assert.equal((await call(featureFlags("privacy:on", "production", true))).status, 403);
  assert.equal((await call(featureFlags("privacy:on", "Production", true))).status, 403);
  // Unwired session.privacy fails closed even with the flag on.
  const unwired = { relationships: {}, delivery: {},
    scope: stub.scope };
  assert.equal((await rpc(unwired, featureFlags("privacy:on", "lab"))(
    "good-token", req("account_export_preview"))).status, 403);
});

test("flags: privacy/mls_retention default off, synthetic-only opt-in", () => {
  for (const mode of ["lab", "staging", "production", "Production"]) {
    const f = featureFlags("", mode, true);
    assert.equal(f.enabled("privacy"), false, mode);
    assert.equal(f.enabled("mls_retention"), false, mode);
    assert.equal(f.opEnabled("account_export_preview"), false, mode);
    assert.equal(f.snapshot().privacy, false, mode);
  }
  assert.equal(featureFlags("privacy:on", "lab").enabled("privacy"), true);
  assert.equal(featureFlags("privacy:on", "staging", true).enabled("privacy"), true);
  assert.equal(featureFlags("privacy:on", "staging", false).enabled("privacy"), false);
  assert.equal(featureFlags("privacy:on", "production", true).enabled("privacy"), false);
  assert.equal(featureFlags("mls_retention:on", "staging", true)
    .enabled("mls_retention"), true);
  assert.equal(featureFlags("mls_retention:on", "production", true)
    .enabled("mls_retention"), false);
  assert.throws(() => featureFlags("privacy:on,privacy:off", "lab"), /ADDA_FLAGS/); // AS5 duplicate refusal
});
