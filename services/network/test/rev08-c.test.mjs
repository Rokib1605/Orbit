// REV-08 piece C: export-manifest + deletion-schedule previews
// (flag-off, preview-only) and adversarial fixes to REV-07
// (blocksReceived leakage, cleanup count rollback, strict audit,
// MLS closed_at eligibility, shared preview rate bucket, config
// startup rejection). Embedded PGlite only; no real PostgreSQL,
// no production/crypto/auth claim. Lock-contention behaviour on
// parallel connections remains unproven here (see NOTES-C8.md).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { pruneMlsRetention } from "../mls.mjs";
import { privacyService, exportManifestPreview,
  deletionSchedulePreview } from "../privacy.mjs";
import { NetworkFailure } from "../delivery.mjs";

const DAY = 86400_000;
const ago = (days) => new Date(Date.now() - days * DAY);
const keys = (o) => Object.keys(o).sort();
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

test("REV-08 manifest+schedule previews: exact shape, no leakage, no-op", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await seedPeople(db);
  const room = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a.accountId]);
    for (const p of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, p.accountId]);
    // b blocks a: a must never learn this from any preview.
    await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
      [b.accountId, a.accountId]);
    await c.query(
      `INSERT INTO orbit_events(room_id,seq,id,sender,device_id,client_id,revision,envelope)
       VALUES($1,1,$2,$3,$4,$5,1,'SECRET-ENVELOPE-CONTENT')`,
      [room, uuid(), a.accountId, a.deviceId, uuid()]);
    await c.query(
      `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,size_bytes,kind,status,expires_at,roster_revision)
       VALUES($1,$2,$3,'blob_rev08_secret',2048,'image','ready',$4,1)`,
      [uuid(), a.accountId, room, new Date(Date.now() + DAY)]);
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

  const man = await privacy.exportManifestPreview("good-token");
  assert.deepEqual(keys(man), ["categories", "contentIncluded",
    "delivery", "excludedCategories", "exportAvailable",
    "formatStatus", "generatedAt", "manifestVersion", "previewOnly",
    "reauth", "sections"]);
  assert.equal(man.previewOnly, true);
  assert.equal(man.exportAvailable, false);
  assert.equal(man.contentIncluded, false);
  assert.equal(man.formatStatus, "proposed_not_final");
  assert.deepEqual(man.reauth, { required: true,
    method: "fresh_idp_reauthentication", maxAgeSeconds: null,
    deviceProofRequired: null });
  assert.deepEqual(man.delivery, { available: false, channel: null });
  assert.ok(!("blocksReceived" in man.categories));
  assert.equal(man.categories.blocksIssued, 0);
  assert.deepEqual(man.sections.map((s) => [s.name, s.format]), [
    ["profile_and_devices", "application/json"],
    ["social_graph", "application/json"],
    ["rooms_and_memberships", "application/json"],
    ["messages_and_activity", "application/json"],
    ["attachments", "application/zip"],
    ["notifications_and_invites", "application/json"],
    ["mls_coordination", "application/json"],
  ]);
  // Section counts partition the categories exactly (no drift).
  const sectionCounts = Object.assign({},
    ...man.sections.map((s) => s.counts));
  assert.deepEqual(sectionCounts, man.categories);
  assert.ok(man.excludedCategories.includes("blocks_received"));

  const sch = await privacy.deletionSchedulePreview("good-token");
  assert.deepEqual(keys(sch), ["blockers", "deletionAvailable",
    "eligible", "generatedAt", "graceDays", "idpSubject",
    "previewOnly", "reauth", "retainedOrAnonymized", "schedule",
    "steps", "succession", "wouldDelete"]);
  assert.equal(sch.previewOnly, true);
  assert.equal(sch.deletionAvailable, false);
  assert.equal(sch.eligible, false);
  assert.equal(sch.graceDays, null);
  assert.deepEqual(sch.schedule, { state: "not_scheduled",
    startsAt: null, graceEndsAt: null, deletesAt: null,
    cancellableUntil: null });
  assert.deepEqual(sch.blockers, [
    { type: "owned_group_rooms_with_other_members", count: 1 },
    { type: "mls_sole_roster_open_groups", count: 1 },
  ]);
  assert.deepEqual(sch.succession, {
    ownedGroupRoomsWithOtherMembers: { count: 1,
      options: ["transfer_ownership", "close_room"] },
    mlsSoleRosterOpenGroups: { count: 1,
      options: ["add_successor_and_rekey", "close_group"] },
  });
  assert.deepEqual(sch.idpSubject, { unlinkRequired: true,
    step: "unlink_idp_subject", timing: "after_grace_period",
    reRegistrationPolicy: null, subjectValueIncluded: false });
  assert.deepEqual(sch.steps.map((s) => s.step), ["reauthenticate",
    "resolve_blockers", "grace_period",
    "revoke_sessions_and_devices", "unlink_idp_subject",
    "delete_account_data", "retain_or_anonymize_shared_history"]);
  assert.equal(sch.steps[2].graceDays, null);
  // Received-block row is never counted back (no subtraction leak).
  assert.ok(!("blocks" in sch.wouldDelete));
  assert.equal(sch.wouldDelete.blocksIssued, 0);

  for (const preview of [man, sch]) {
    const serialized = JSON.stringify(preview);
    for (const secret of ["SECRET", "blob_rev08_secret",
        a.accountId, b.accountId, a.deviceId, room, "good-token"])
      assert.ok(!serialized.includes(secret), secret);
  }
  // Preview exported/deleted/scheduled nothing.
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_accounts"), 2);
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_events"), 1);
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_attachments"), 1);
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_blocks"), 1);
  // Bare account: eligible, succession counts zero, options stable.
  const bare = await db.transaction((c) =>
    deletionSchedulePreview(c, b.accountId));
  assert.equal(bare.eligible, true);
  assert.equal(bare.succession.ownedGroupRoomsWithOtherMembers.count, 0);
  assert.equal(bare.steps[1].required, false);
  await assert.rejects(db.transaction((c) =>
    exportManifestPreview(c, uuid())), (e) => e.code === "unavailable");
  await assert.rejects(privacy.deletionSchedulePreview("bad"),
    (e) => e.code === "sign_in");
});

test("REV-08 preview RPC: flag-off/prod forced off, exact-field, shared rate bucket", async (t) => {
  const db = await testDatabase(t);
  const [a] = await seedPeople(db, 1);
  const resolve = async (c, access) => {
    if (access !== "good-token") throw new NetworkFailure("sign_in");
    return { accountId: a.accountId, deviceId: a.deviceId };
  };
  const privacy = privacyService(db, resolve);
  const stub = { relationships: {}, delivery: {}, privacy,
    scope: async () => ({ accountId: a.accountId, deviceId: a.deviceId }) };
  const req = (op, data = {}) => ({ version: 1, op, data });
  const ops = ["account_export_manifest_preview",
    "account_deletion_schedule_preview"];
  for (const op of ops) {
    const call = (flags, access = "good-token", data = {}) =>
      rpc(stub, flags)(access, req(op, data));
    assert.equal((await call(featureFlags(""))).status, 403, op);
    assert.equal((await call(featureFlags("privacy:on", "lab"))).status, 200, op);
    assert.equal((await call(featureFlags("privacy:on", "lab"),
      "good-token", { account: a.accountId })).status, 400, op);
    assert.equal((await call(featureFlags("privacy:on", "lab"),
      "bad")).status, 401, op);
    assert.equal((await call(featureFlags("privacy:on", "staging", false))).status, 403, op);
    assert.equal((await call(featureFlags("privacy:on", "staging", true))).status, 200, op);
    assert.equal((await call(featureFlags("privacy:on", "production", true))).status, 403, op);
    assert.equal((await call(featureFlags("privacy:on", "Production", true))).status, 403, op);
    assert.equal(featureFlags("privacy:on", "production", true)
      .opEnabled(op), false, op);
  }
  // Unwired session.privacy fails closed even with the flag on.
  const unwired = { relationships: {}, delivery: {}, scope: stub.scope };
  assert.equal((await rpc(unwired, featureFlags("privacy:on", "lab"))(
    "good-token", req(ops[0]))).status, 403);
  // Shared bucket: rotating across all four preview ops still
  // stops at 5/min per identity; the 6th is rate_limited.
  const handler = rpc(stub, featureFlags("privacy:on", "lab"));
  const all = ["account_export_preview", "account_deletion_preview",
    ...ops, "account_export_preview"];
  for (const op of all)
    assert.equal((await handler("good-token", req(op))).status, 200, op);
  assert.equal((await handler("good-token", req(ops[0]))).status, 429);
});

test("REV-08 config: privacy/mls_retention opt-in refused in prod/staging-no-ack", () => {
  const errorsOf = (env) => {
    try { loadConfig(env); return []; }
    catch (e) { return e.errors ?? [e.message]; }
  };
  assert.ok(errorsOf({ ADDA_MODE: "production",
    ADDA_FLAGS: "privacy:on" }).some((e) => e.includes("privacy")));
  assert.ok(errorsOf({ ADDA_MODE: "production",
    ADDA_FLAGS: "mls_retention:on" })
    .some((e) => e.includes("mls_retention")));
  assert.ok(errorsOf({ ADDA_MODE: "staging",
    ADDA_FLAGS: "privacy:on" }).some((e) => e.includes("privacy")));
  assert.deepEqual(errorsOf({ ADDA_MODE: "lab",
    ADDA_FLAGS: "privacy:on,mls_retention:on",
    ADDA_MLS_RETENTION_DAYS: "365" }), []);
});

test("REV-08 cleanup: rolled-back section counts are restored", async (t) => {
  const db = await testDatabase(t);
  const [a] = await seedPeople(db, 1);
  const room = uuid(), oldPoll = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a.accountId]);
    await c.query(
      `INSERT INTO orbit_polls(id,room_id,creator,question,options,revision,created_at)
       VALUES($1,$2,$3,'Secret?','["x","y"]',1,$4)`,
      [oldPoll, room, a.accountId, ago(400)]);
  });
  // Fail the SECOND statement of the polls section: minimization
  // ran (count assigned) then the section rolls back, so the
  // reported count must return to 0 and the question must remain.
  const flaky = {
    transaction: (work) => db.transaction((c) => work({
      query: (sql, params) =>
        typeof sql === "string" &&
          sql.includes("DELETE FROM orbit_poll_votes")
          ? Promise.reject(new Error("boom"))
          : c.query(sql, params),
    })),
  };
  await assert.rejects(databaseCleanup(flaky).runOnce(), (e) => {
    assert.deepEqual(e.cleanupFailed, ["polls"]);
    assert.equal(e.cleanupCounts.pollsMinimized, 0);
    assert.equal(e.cleanupCounts.pollVotes, 0);
    return true;
  });
  assert.equal(await db.transaction(async (c) =>
    (await c.query("SELECT question FROM orbit_polls WHERE id=$1",
      [oldPoll])).rows[0].question), "Secret?");
});

test("REV-08 strict audit + grace ping-pong stays inside family expiry", async (t) => {
  const db = await testDatabase(t);
  const [a] = await seedPeople(db, 1);
  let now = Date.now();
  const s = sessions(db, () => now, { evictionNotice: true });
  const issue = () => s.issue({ issuer: "test",
    subject: a.accountId, deviceId: a.deviceId });
  for (let i = 0; i < 5; i++) await issue();
  const sixth = await issue();
  assert.equal(sixth.evictedSessions, 1);
  // Migration 030 is applied by the fixture: audit rows record,
  // and are no longer silently swallowed by a savepoint.
  assert.equal(await count(db,
    `SELECT count(*)::int AS n FROM orbit_security_audit
     WHERE event='session_evicted'`), 1);

  // Adversarial probe (documented low): alternating grace
  // presentations ping-pong while each step lands within 10 s,
  // but only the latest access token is ever valid and the
  // family expiry never moves; stopping for >10 s restores the
  // reuse-nukes-family outcome.
  const first = await issue();
  const expiry = +first.expiresAt;
  // Two holders of the chain alternate: each presents the token
  // the other's last rotation consumed, within grace.
  let previous = first.refresh;
  let current = await s.rotate(previous);
  for (let i = 0; i < 4; i++) {
    now += 5_000;
    const graced = await s.rotate(previous);
    assert.equal(+graced.expiresAt, expiry);
    await assert.rejects(s.scope(current.access),
      (e) => e.code === "sign_in");
    previous = current.refresh;
    current = graced;
    now += 1_000;
  }
  assert.equal(await count(db,
    `SELECT count(*)::int AS n FROM orbit_security_audit
     WHERE event='refresh_grace'`), 4);
  now += 11_000;
  await assert.rejects(s.rotate(previous), (e) => e.code === "sign_in");
});

test("REV-08 MLS prune: known recent closed_at is not eligible; block stamps it", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await seedPeople(db);
  const rooms = { recent: uuid(), old: uuid(), legacy: uuid() };
  await db.transaction(async (c) => {
    for (const [id, closedAt] of [[rooms.recent, ago(1)],
        [rooms.old, ago(200)], [rooms.legacy, null]]) {
      await c.query(
        `INSERT INTO orbit_rooms(id,kind,owner,closed,closed_at)
         VALUES($1,'group',$2,true,$3)`, [id, a.accountId, closedAt]);
      await c.query(
        `INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,updated_at)
         VALUES($1,1,'h',$2)`, [id, ago(200)]);
      await c.query(
        `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at)
         VALUES($1,$2,$3,1,'blob',$4)`,
        [uuid(), id, b.deviceId, new Date(Date.now() + DAY)]);
    }
  });
  const dry = await db.transaction((c) => pruneMlsRetention(c,
    { enabled: true, retentionDays: 90 }));
  // Idle 200 d is no longer enough when closure was yesterday;
  // old-known and legacy-unknown closure remain candidates.
  assert.equal(dry.candidateGroups, 2);
  assert.equal(dry.counts.welcomes, 2);
  await db.transaction((c) => pruneMlsRetention(c,
    { enabled: true, dryRun: false, retentionDays: 90 }));
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_mls_groups WHERE room_id=$1",
    [rooms.recent]), 1);
  assert.equal(await count(db,
    "SELECT count(*)::int AS n FROM orbit_mls_welcomes WHERE room_id=$1",
    [rooms.recent]), 1);

  // block() is the only room-close writer; it stamps closed_at.
  const direct = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a.accountId]);
    for (const p of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, p.accountId]);
  });
  const s = sessions(db);
  const A = (await s.issue({ issuer: "test", subject: a.accountId,
    deviceId: a.deviceId })).access;
  await s.relationships.block(A, b.accountId);
  const row = await db.transaction(async (c) =>
    (await c.query("SELECT closed,closed_at FROM orbit_rooms WHERE id=$1",
      [direct])).rows[0]);
  assert.equal(row.closed, true);
  assert.ok(row.closed_at !== null);
});
