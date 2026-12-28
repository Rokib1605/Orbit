// REV-08 piece A: config startup-rejection for synthetic-only
// flags, rooms.closed_at writers, MLS retention cleanup caller.
// Embedded PGlite only; flags off by default, no production claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { loadConfig } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { sessions } from "../sessions.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const DAY = 86400_000;
const ago = (days) => new Date(Date.now() - days * DAY);
const deployed = (mode, extra = {}) => ({
  ADDA_MODE: mode,
  DATABASE_URL: "postgres://u:p@db.internal:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
  OIDC_CLIENT_ID: "adda", OIDC_CLIENT_SECRET: "x".repeat(32),
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  // SEC-02 G2 fixture repoint: production pins App Links host.
  ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
  ...extra,
});

test("config: privacy/mls_retention/a05 :on refused where runtime forces off", () => {
  // Production: all three refused at startup.
  for (const flag of ["privacy:on", "mls_retention:on", "a05:on"])
    assert.throws(() => loadConfig(deployed("production",
      { ADDA_FLAGS: flag, ADDA_MLS_RETENTION_DAYS: "90" })),
      /must stay off/, flag);
  // Unknown mode: refused (mode error + flag error), never lab-like.
  for (const flag of ["privacy:on", "mls_retention:on", "a05:on"])
    assert.throws(() => loadConfig(deployed("prodution",
      { ADDA_FLAGS: flag, ADDA_MLS_RETENTION_DAYS: "90" })),
      /ADDA_MODE/, flag);
  // Staging without synthetic ack: privacy/mls_retention refused;
  // a05 refused in staging regardless of ack (existing pattern).
  for (const flag of ["privacy:on", "mls_retention:on"])
    assert.throws(() => loadConfig(deployed("staging",
      { ADDA_FLAGS: flag, ADDA_MLS_RETENTION_DAYS: "90" })), /must stay off/);
  assert.throws(() => loadConfig(deployed("staging",
    { ADDA_FLAGS: "a05:on", ADDA_SYNTHETIC_DATA: "1" })), /a05/);
  // Allowed: lab opt-in, staging + synthetic ack.
  assert.equal(loadConfig({ ADDA_FLAGS: "privacy:on" }).mode, "lab");
  assert.equal(loadConfig(deployed("staging", {
    ADDA_FLAGS: "privacy:on,mls_retention:on",
    ADDA_SYNTHETIC_DATA: "1", ADDA_MLS_RETENTION_DAYS: "90",
  })).mlsRetentionDays, 90);
  // Runtime forced-off stays as defence in depth.
  assert.equal(featureFlags("privacy:on", "production")
    .opEnabled("account_export_preview"), false);
  assert.equal(featureFlags("mls_retention:on", "typo-mode")
    .enabled("mls_retention"), false);
  assert.equal(featureFlags("privacy:on", "staging", false)
    .enabled("privacy"), false);
});

test("config: retention days required 30..3650, dry-run default", () => {
  // Never defaulted: flag on without days refuses, even in lab.
  assert.throws(() => loadConfig({ ADDA_FLAGS: "mls_retention:on" }),
    /ADDA_MLS_RETENTION_DAYS/);
  for (const bad of ["29", "3651", "abc", "90.5", "-90", " 90"])
    assert.throws(() => loadConfig({ ADDA_MLS_RETENTION_DAYS: bad }),
      /30\.\.3650/, bad);
  for (const ok of ["30", "3650"])
    assert.equal(loadConfig({ ADDA_MLS_RETENTION_DAYS: ok })
      .mlsRetentionDays, Number(ok));
  assert.equal(loadConfig({}).mlsRetentionDays, null);
  assert.equal(loadConfig({}).mlsRetentionDryRun, true);
  assert.equal(loadConfig({ ADDA_MLS_RETENTION_DRY_RUN: "1" })
    .mlsRetentionDryRun, true);
  assert.equal(loadConfig({ ADDA_MLS_RETENTION_DRY_RUN: "0" })
    .mlsRetentionDryRun, false);
  assert.throws(() => loadConfig({ ADDA_MLS_RETENTION_DRY_RUN: "yes" }),
    /DRY_RUN/);
});

async function seedPeople(db, n) {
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
const roomRow = (db, id) => db.transaction(async (c) =>
  (await c.query("SELECT closed,closed_at FROM orbit_rooms WHERE id=$1",
    [id])).rows[0]);

test("closed_at: delivery remove + relationships block stamp once", async (t) => {
  const db = await testDatabase(t);
  const [a, b, c] = await seedPeople(db, 3);
  const group = uuid(), direct = uuid(), direct2 = uuid();
  const preset = ago(10);
  await db.transaction(async (tx) => {
    await tx.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, a.accountId]);
    for (const p of [a, b, c])
      await tx.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
    await tx.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a.accountId]);
    await tx.query("INSERT INTO orbit_rooms(id,kind,owner,closed_at) VALUES($1,'direct',$2,$3)",
      [direct2, a.accountId, preset]);
    for (const [room, other] of [[direct, b], [direct2, c]]) {
      for (const p of [a, other])
        await tx.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [room, p.accountId]);
      const [x, y] = [a.accountId, other.accountId].sort();
      await tx.query("INSERT INTO orbit_direct_pairs(a,b,room_id) VALUES($1,$2,$3)",
        [x, y, room]);
    }
  });
  const s = sessions(db);
  const A = (await s.issue({ issuer: "test", subject: a.accountId,
    deviceId: a.deviceId })).access;

  // Group 3 -> 2 stays open, no stamp; 2 -> 1 closes and stamps.
  const r1 = await s.delivery.remove(A, { room: group, rev: 1, member: c.accountId });
  assert.equal(r1.closed, false);
  assert.equal((await roomRow(db, group)).closed_at, null);
  const before = Date.now();
  const r2 = await s.delivery.remove(A, { room: group, rev: r1.rev, member: b.accountId });
  assert.equal(r2.closed, true);
  const stamped = await roomRow(db, group);
  assert.ok(stamped.closed && +stamped.closed_at >= before - 1000 &&
    +stamped.closed_at <= Date.now() + 1000);

  // Block closes the direct room and stamps; re-block is a no-op
  // for the stamp (first close only).
  await s.relationships.block(A, b.accountId);
  const blocked = await roomRow(db, direct);
  assert.ok(blocked.closed && blocked.closed_at);
  await s.relationships.block(A, b.accountId);
  assert.equal(+(await roomRow(db, direct)).closed_at, +blocked.closed_at);

  // A pre-existing stamp is never overwritten.
  await s.relationships.block(A, c.accountId);
  const kept = await roomRow(db, direct2);
  assert.ok(kept.closed);
  assert.equal(+kept.closed_at, +preset);
});

test("cleanup caller: flag-off/dry-run delete nothing, live spares live+recent-closed", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await seedPeople(db, 2);
  const rooms = { live: uuid(), cand: uuid(), legacy: uuid(), recent: uuid() };
  await db.transaction(async (tx) => {
    const seed = async (id, closed, closedAt) => {
      await tx.query(
        "INSERT INTO orbit_rooms(id,kind,owner,closed,closed_at) VALUES($1,'group',$2,$3,$4)",
        [id, a.accountId, closed, closedAt]);
      for (const p of [a, b])
        await tx.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [id, p.accountId]);
      await tx.query(
        "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,updated_at) VALUES($1,1,'h',$2)",
        [id, ago(200)]);
      for (const p of [a, b])
        await tx.query(
          "INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,0)",
          [id, p.accountId, p.deviceId]);
      await tx.query(
        `INSERT INTO orbit_mls_commits(id,room_id,epoch_from,sender_device,commit_hash,commit,created_at)
         VALUES($1,$2,0,$3,'h','blob',$4)`, [uuid(), id, a.deviceId, ago(200)]);
      await tx.query(
        `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at)
         VALUES($1,$2,$3,1,'blob',$4)`,
        [uuid(), id, b.deviceId, new Date(Date.now() + DAY)]);
    };
    await seed(rooms.live, false, null);          // live: never
    await seed(rooms.cand, true, ago(200));       // closed past retention
    await seed(rooms.legacy, true, null);         // fallback: idle proof
    await seed(rooms.recent, true, ago(1));       // closed recently: spared
  });
  const groups = () => db.transaction(async (c) =>
    (await c.query("SELECT count(*)::int AS n FROM orbit_mls_groups")).rows[0].n);
  assert.equal(await groups(), 4);

  // Flag off (default construction): disabled shape, no deletes.
  const off = await databaseCleanup(db).runOnce();
  assert.equal(off.mlsRetention.enabled, false);
  assert.equal(await groups(), 4);

  // Enabled, dryRun omitted => dry-run counts, no deletes.
  // Candidates: cand + legacy (fallback); recent spared by
  // closed_at; welcomes: cand + legacy only.
  const dry = await databaseCleanup(db, Date.now, {
    mlsRetention: { enabled: true, retentionDays: 90 },
  }).runOnce();
  assert.equal(dry.mlsRetention.dryRun, true);
  assert.equal(dry.mlsRetention.candidateGroups, 2);
  assert.deepEqual(dry.mlsRetention.counts, { groups: 2, members: 4,
    commits: 2, welcomes: 2, rekeyQueue: 0, keyPackages: 0, claimAudit: 0 });
  assert.equal(await groups(), 4);

  // Enabled without valid days: construction refuses, never defaults.
  for (const retentionDays of [undefined, null, 29, 3651, 90.5])
    assert.throws(() => databaseCleanup(db, Date.now,
      { mlsRetention: { enabled: true, retentionDays } }), /30\.\.3650/);

  // Live run: cand + legacy pruned; live + recent-closed survive
  // with all material.
  const live = await databaseCleanup(db, Date.now, {
    mlsRetention: { enabled: true, retentionDays: 90, dryRun: false },
  }).runOnce();
  assert.equal(live.mlsRetention.dryRun, false);
  assert.equal(live.mlsRetention.counts.groups, 2);
  assert.equal(await groups(), 2);
  for (const id of [rooms.live, rooms.recent])
    assert.equal(await db.transaction(async (c) => (await c.query(
      "SELECT count(*)::int AS n FROM orbit_mls_welcomes WHERE room_id=$1",
      [id])).rows[0].n), 1);
});
