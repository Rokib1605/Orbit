// REV-09 piece C: redeem response-lost replay mitigation
// (opt-in, default strict one-time), staging checklist guards,
// and adversarial probes over REV-08 (privacy previews, MLS
// retention caller, eviction notice, cleanup counts, config
// refusal). Embedded PGlite only; no real PostgreSQL, docker or
// staging host. Lock contention on parallel connections remains
// unproven here (see NOTES-C9.md).
import { randomUUID as uuid } from "node:crypto";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { attachments } from "../attachments.mjs";
import { loadConfig } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { privacyService } from "../privacy.mjs";
import { NetworkFailure } from "../delivery.mjs";

const DAY = 86400_000;
async function seedRoom(db) {
  const a = { accountId: uuid(), deviceId: uuid() };
  const b = { accountId: uuid(), deviceId: uuid() };
  const room = uuid();
  await db.transaction(async (c) => {
    for (const p of [a, b]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a.accountId]);
    for (const p of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, p.accountId]);
  });
  return { a, b, room };
}
async function readyAttachment(s, A, room, blobRef) {
  const digest = "A".repeat(43);
  const reserved = await s.attachments.reserve(A,
    { room, blobRef, sizeBytes: 1024, kind: "image", sha256: digest });
  await s.attachments.complete(A, { id: reserved.id, sha256: digest });
  return reserved;
}
const unavailable = (e) => e.code === "unavailable";

test("REV-09 redeem replay default OFF: strict one-time, shape unchanged", async (t) => {
  const db = await testDatabase(t);
  const { a, b, room } = await seedRoom(db);
  const s = sessions(db); // no replay opt-in anywhere
  const A = (await s.issue({ issuer: "test", subject: a.accountId,
    deviceId: a.deviceId })).access;
  const B = (await s.issue({ issuer: "test", subject: b.accountId,
    deviceId: b.deviceId })).access;
  const att = await readyAttachment(s, A, room, "blob_rev09_off");
  const { grant } = await s.attachments.grant(B, { id: att.id });
  const first = await s.attachments.redeemGrant(B, { grant });
  assert.equal(first.blobRef, "blob_rev09_off");
  assert.ok(!("replayed" in first));
  await assert.rejects(s.attachments.redeemGrant(B, { grant }),
    unavailable);
  // Invalid replay windows fail closed at construction.
  for (const bad of [-1, 60_001, 1.5, "60000", NaN])
    assert.throws(() => attachments(db, async () => ({}), Date.now,
      { redeemReplayMs: bad }), /redeemReplayMs/);
  assert.throws(() => sessions(db, Date.now,
    { attachmentRedeemReplayMs: 999_999 }), /redeemReplayMs/);
});

test("REV-09 redeem replay ON: bounded, anchored, roster-rechecked", async (t) => {
  const db = await testDatabase(t);
  const { a, b, room } = await seedRoom(db);
  let now = Date.now();
  const s = sessions(db, () => now, { attachmentRedeemReplayMs: 60_000 });
  const A = (await s.issue({ issuer: "test", subject: a.accountId,
    deviceId: a.deviceId })).access;
  const B = (await s.issue({ issuer: "test", subject: b.accountId,
    deviceId: b.deviceId })).access;
  const att = await readyAttachment(s, A, room, "blob_rev09_on");

  // Response-lost retry: same grant+account+device returns the
  // identical blobRef/digest, flagged replayed, no re-burn.
  const { grant } = await s.attachments.grant(B, { id: att.id });
  const first = await s.attachments.redeemGrant(B, { grant });
  assert.equal(first.replayed, false);
  // Wrong account/device cannot replay (and does not consume it).
  await assert.rejects(s.attachments.redeemGrant(A, { grant }),
    unavailable);
  now += 59_000;
  const replay = await s.attachments.redeemGrant(B, { grant });
  assert.equal(replay.replayed, true);
  assert.equal(replay.blobRef, first.blobRef);
  assert.equal(replay.sha256, first.sha256);
  assert.equal(replay.id, first.id);
  // Window is anchored at the burn, never slides: 61 s after the
  // burn (2 s after a successful replay) it is spent again.
  now += 2_000;
  await assert.rejects(s.attachments.redeemGrant(B, { grant }),
    unavailable);
  const burnedAt = await db.transaction(async (c) =>
    (await c.query("SELECT redeemed_at FROM orbit_attachment_grants " +
      "WHERE attachment_id=$1", [att.id])).rows[0].redeemed_at);
  assert.equal(+burnedAt, now - 61_000);

  // Roster move inside the window revokes replay immediately;
  // restoring the roster inside the window lets it succeed
  // (replay failure writes nothing).
  const { grant: g2 } = await s.attachments.grant(B, { id: att.id });
  await s.attachments.redeemGrant(B, { grant: g2 });
  await db.transaction((c) => c.query(
    "UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1", [room]));
  await assert.rejects(s.attachments.redeemGrant(B, { grant: g2 }),
    unavailable);
  await db.transaction((c) => c.query(
    "UPDATE orbit_rooms SET revision=revision-1 WHERE id=$1", [room]));
  assert.equal((await s.attachments.redeemGrant(B, { grant: g2 }))
    .replayed, true);

  // Attachment deleted inside the window: replay unavailable.
  const { grant: g3 } = await s.attachments.grant(B, { id: att.id });
  await s.attachments.redeemGrant(B, { grant: g3 });
  await s.attachments.remove(A, { id: att.id });
  await assert.rejects(s.attachments.redeemGrant(B, { grant: g3 }),
    unavailable);
});

test("REV-09 redeem replay: grant expiry truncates, concurrent duplicates converge", async (t) => {
  const db = await testDatabase(t);
  const { a, b, room } = await seedRoom(db);
  let now = Date.now();
  const s = sessions(db, () => now, { attachmentRedeemReplayMs: 60_000 });
  const A = (await s.issue({ issuer: "test", subject: a.accountId,
    deviceId: a.deviceId })).access;
  const B = (await s.issue({ issuer: "test", subject: b.accountId,
    deviceId: b.deviceId })).access;
  const att = await readyAttachment(s, A, room, "blob_rev09_exp");

  // Redeem 1 s before grant expiry: replay 2 s later is inside
  // the 60 s replay window but past expires_at, so it fails —
  // replay never extends the grant's issued life.
  const { grant } = await s.attachments.grant(B, { id: att.id });
  now += 299_000;
  assert.equal((await s.attachments.redeemGrant(B, { grant }))
    .replayed, false);
  now += 2_000;
  await assert.rejects(s.attachments.redeemGrant(B, { grant }),
    unavailable);

  // Concurrent duplicate redeems with replay on converge on the
  // same result (one burn, one replay) instead of one failing.
  // Embedded PGlite serializes; real-PG row-lock behaviour is
  // the same code path as REV-07 burn-last but unproven here.
  const { grant: g2 } = await s.attachments.grant(B, { id: att.id });
  const settled = await Promise.allSettled([
    s.attachments.redeemGrant(B, { grant: g2 }),
    s.attachments.redeemGrant(B, { grant: g2 }),
  ]);
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 2);
  assert.deepEqual(settled.map((r) => r.value.replayed).sort(),
    [false, true]);
  assert.equal(settled[0].value.blobRef, settled[1].value.blobRef);
});

test("REV-09 staging checklist: dry-run honest, guards refuse, no secret echo", () => {
  const checklist = new URL(
    "../../../staging/staging-checklist.mjs", import.meta.url)
    .pathname;
  const env = { ...process.env,
    OIDC_CLIENT_SECRET: "FAKE-SECRET-VALUE-123456" };
  delete env.ADDA_STAGING_CHECKLIST_ACK;
  const dry = spawnSync(process.execPath,
    [checklist, "--json"], { env, encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(!dry.stdout.includes("FAKE-SECRET-VALUE-123456"));
  const report = JSON.parse(dry.stdout);
  assert.equal(report.mode, "dry-run");
  assert.ok(report.honesty.includes("NOT executed"));
  const matrix = report.steps.find((s) => s.name.includes("matrix"));
  assert.equal(matrix.status, "ready", matrix.detail);
  // Docker/pg absence is reported blocked, never ready, on a
  // machine without them; if a future host has them this asserts
  // only that the step exists with an honest status.
  assert.ok(report.steps.some((s) => s.phase === "compose"));
  assert.ok(report.ownerInputsMissing.length > 0);
  assert.ok(report.ownerInputs.every((o) =>
    typeof o.present === "boolean" && !("value" in o)));
  // Execute without ack refuses; shipped validator passes
  // against this repo tree (REV-16 option A, repo-root staging/).
  const exec = spawnSync(process.execPath,
    [checklist, "--execute", "--phase", "compose"],
    { env, encoding: "utf8" });
  assert.equal(exec.status, 2);
  const validate = spawnSync(process.execPath,
    [new URL("../../../staging/validate-staging-config.mjs",
      import.meta.url).pathname],
    { env, encoding: "utf8" });
  assert.equal(validate.status, 0, validate.stderr);
  assert.ok(!validate.stdout.includes("FAKE-SECRET-VALUE-123456"));
  const vReport = JSON.parse(validate.stdout);
  assert.equal(vReport.failed, 0);
  assert.ok(vReport.total > 0);
  assert.equal(vReport.passed, vReport.total);
});

test("REV-09 adversarial: privacy preview pins (audit target, deleted bytes)", async (t) => {
  const db = await testDatabase(t);
  const { a, b, room } = await seedRoom(db);
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
      [b.accountId, a.accountId]);
    // Deleted attachment: bytes still counted (documented low —
    // export/wouldDelete byte totals overstate live data).
    await c.query(
      `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,
         size_bytes,kind,status,expires_at,roster_revision)
       VALUES($1,$2,$3,'blob_rev09_del',4096,'file','deleted',$4,1)`,
      [uuid(), a.accountId, room, new Date(Date.now() + DAY)]);
  });
  const resolve = async (c, access) => {
    if (access !== "good") throw new NetworkFailure("sign_in");
    return { accountId: a.accountId, deviceId: a.deviceId };
  };
  const privacy = privacyService(db, resolve);
  const man = await privacy.exportManifestPreview("good");
  assert.ok(!("blocksReceived" in man.categories));
  assert.equal(man.categories.blocksIssued, 0);
  assert.equal(man.categories.attachments, 1);
  assert.equal(man.categories.attachmentBytes, 4096);
  const sch = await privacy.deletionSchedulePreview("good");
  // Z6 closed the REV-09 documented completeness gap (accepted
  // categorisation, B6): owned rooms and MLS roster rows do not
  // survive deletion, so both are counted in wouldDelete with
  // exact counts — the seeded account owns the one group room
  // and has no MLS roster rows — and neither is retained.
  assert.equal(sch.wouldDelete.roomsOwned, 1);
  assert.equal(sch.wouldDelete.mlsRosterMemberships, 0);
  assert.equal(man.categories.roomsOwned, 1);
  assert.equal(man.categories.mlsRosterMemberships, 0);
  assert.ok(!("roomsOwned" in sch.retainedOrAnonymized));
  assert.ok(!("mlsRosterMemberships" in sch.retainedOrAnonymized));
  // The other Z6 own-data counts are present and exact here:
  // no sessions/refresh rows, scheduled rows, direct pairs or
  // pending MLS rekeys were seeded for this account.
  assert.equal(sch.wouldDelete.refreshTokens, 0);
  assert.equal(sch.wouldDelete.scheduledSettled, 0);
  assert.equal(sch.wouldDelete.directPairs, 0);
  assert.equal(sch.wouldDelete.mlsRekeyPending, 0);
});

test("REV-09 adversarial: MLS retention caller residual counts + failure isolation", async (t) => {
  const db = await testDatabase(t);
  const { a, b, room } = await seedRoom(db);
  const old = new Date(Date.now() - 200 * DAY);
  await db.transaction(async (c) => {
    await c.query(
      "UPDATE orbit_rooms SET closed=true,closed_at=$2 WHERE id=$1",
      [room, old]);
    await c.query(
      `INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,updated_at)
       VALUES($1,1,'h',$2)`, [room, old]);
    await c.query(
      `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
       VALUES($1,$2,$3,0)`, [room, a.accountId, a.deviceId]);
    // Expired welcome: the earlier cleanup welcomes section reaps
    // it before the MLS section, so MLS dry-run counts are the
    // RESIDUAL backlog, not the total (documented in cleanup).
    await c.query(
      `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at)
       VALUES($1,$2,$3,1,'blob',$4)`,
      [uuid(), room, b.deviceId, new Date(Date.now() - DAY)]);
  });
  const dry = await databaseCleanup(db, Date.now, {
    mlsRetention: { enabled: true, retentionDays: 90 },
  }).runOnce();
  assert.equal(dry.welcomes, 1); // reaped by welcomes section
  assert.equal(dry.mlsRetention.dryRun, true); // default, not armed
  assert.equal(dry.mlsRetention.candidateGroups, 1);
  assert.equal(dry.mlsRetention.counts.welcomes, 0); // residual
  assert.equal(dry.mlsRetention.counts.members, 1);
  // Dry-run deleted no group/member.
  const groups = await db.transaction(async (c) =>
    (await c.query("SELECT count(*)::int AS n FROM orbit_mls_groups"))
      .rows[0].n);
  assert.equal(groups, 1);

  // MLS section failure: counts.mlsRetention restored to null,
  // earlier section counts preserved, failure named.
  const flaky = {
    transaction: (work) => db.transaction((c) => work({
      query: (sql, params) =>
        typeof sql === "string" &&
          sql.includes("DELETE FROM orbit_mls_commits")
          ? Promise.reject(new Error("boom"))
          : c.query(sql, params),
    })),
  };
  await assert.rejects(databaseCleanup(flaky, Date.now, {
    mlsRetention: { enabled: true, retentionDays: 90, dryRun: false },
  }).runOnce(), (e) => {
    assert.deepEqual(e.cleanupFailed, ["mlsRetention"]);
    assert.equal(e.cleanupCounts.mlsRetention, null);
    return true;
  });
});

test("REV-09 adversarial: cleanup non-Error throw is not masked; eviction shape; config", async (t) => {
  const db = await testDatabase(t);
  const { a, room } = await seedRoom(db);
  await db.transaction((c) => c.query(
    `INSERT INTO orbit_polls(id,room_id,creator,question,options,revision,created_at)
     VALUES($1,$2,$3,'Secret?','["x","y"]',1,$4)`,
    [uuid(), room, a.accountId, new Date(Date.now() - 400 * DAY)]));
  // A section throwing a string used to mask itself with a
  // TypeError when cleanupCounts was attached (strict mode).
  const flaky = {
    transaction: (work) => db.transaction((c) => work({
      query: (sql, params) =>
        typeof sql === "string" &&
          sql.includes("DELETE FROM orbit_poll_votes")
          ? Promise.reject("string-failure")
          : c.query(sql, params),
    })),
  };
  await assert.rejects(databaseCleanup(flaky).runOnce(), (e) => {
    assert.ok(e instanceof Error);
    assert.deepEqual(e.cleanupFailed, ["polls"]);
    assert.equal(e.cleanupCounts.pollsMinimized, 0);
    assert.ok(!e.message.includes("string-failure"));
    return true;
  });

  // Eviction notice: default-off shape has no evictedSessions;
  // opt-in count is own account+device only.
  const off = sessions(db);
  const first = await off.issue({ issuer: "test",
    subject: a.accountId, deviceId: a.deviceId });
  assert.deepEqual(Object.keys(first).sort(),
    ["access", "accessUntil", "expiresAt", "refresh"]);
  const on = sessions(db, Date.now, { evictionNotice: true });
  let last;
  for (let i = 0; i < 6; i++)
    last = await on.issue({ issuer: "test", subject: a.accountId,
      deviceId: a.deviceId });
  assert.ok(last.evictedSessions >= 1);

  // Config refusal consistency: duplicate flag tokens refuse (AS5)
  // in BOTH config and runtime (shared parser), unknown mode and
  // bad retention env refuse, staging+ack opt-in passes.
  const staging = {
    ADDA_MODE: "staging", ADDA_ALLOW_LOCAL_DB: "1",
    DATABASE_URL: "postgres://adda:x@127.0.0.1:54329/adda_staging",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "synthetic-secret-0123456789abcdef",
    OIDC_REDIRECT_URI: "https://client.example.invalid/callback",
  };
  assert.throws(() => loadConfig(
    { ...staging, ADDA_FLAGS: "privacy:on,privacy:off" }), /ADDA_FLAGS/);
  assert.throws(() => featureFlags("privacy:on,privacy:off", "staging", false),
    /ADDA_FLAGS/);
  assert.throws(() => loadConfig(
    { ...staging, ADDA_MODE: "Production" }), /ADDA_MODE/);
  assert.throws(() => loadConfig(
    { ...staging, ADDA_MLS_RETENTION_DRY_RUN: "yes" }),
    /DRY_RUN/);
  assert.throws(() => loadConfig(
    { ...staging, ADDA_MLS_RETENTION_DAYS: "90.5" }),
    /RETENTION_DAYS/);
  assert.doesNotThrow(() => loadConfig({ ...staging,
    ADDA_SYNTHETIC_DATA: "1", ADDA_FLAGS: "privacy:on,mls_retention:on",
    ADDA_MLS_RETENTION_DAYS: "365" }));
});
