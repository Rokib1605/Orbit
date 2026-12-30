// B30-B adversarial AZ1-AZ6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { polls } from "../polls.mjs";
import { meetups } from "../meetups.mjs";
import { mlsService } from "../mls.mjs";
import { availabilityService } from "../availability.mjs";
import { presenceService } from "../presence.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { store } from "../../identity/store.mjs";
import { testDatabase } from "./database-fixture.mjs";

const seedRoom = async (db, owner) => {
  const room = uuid(), device = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [owner, owner]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [device, owner]);
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)",
      [room, owner]);
    await c.query(
      "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, owner]);
  });
  return { room, device };
};

test("AZ1 poll/meetup replay accepts canonically-equivalent text", async (t) => {
  // Poll options are NFC-normalized but the question was not, and
  // meetup title/location were not: a retry whose text arrives in
  // the other Unicode normalization form (different keyboard/OS)
  // failed id_conflict although it is the same stored text.
  const db = await testDatabase(t);
  const a = uuid();
  const { room, device } = await seedRoom(db, a);
  const resolve = async () => ({ accountId: a, deviceId: device });
  const pollSvc = polls(db, resolve);
  const poll = uuid();
  const decomposed = "Cafe\u0301?";
  const composed = "Caf\u00e9?";
  const created = await pollSvc.create("x", { poll, room, rev: 1,
    question: decomposed, options: ["Oui", "Non"] });
  assert.equal(created.question, composed);
  const replay = await pollSvc.create("x", { poll, room, rev: 1,
    question: composed, options: ["Oui", "Non"] });
  assert.equal(replay.id, poll);
  const meetSvc = meetups(db, resolve);
  const clientId = uuid();
  const startsAt = new Date(Date.now() + 86400_000).toISOString();
  const m1 = await meetSvc.create("x", { room, clientId,
    title: "Cafe\u0301 adda", location: "Dhanmondi", startsAt });
  assert.equal(m1.title, "Caf\u00e9 adda");
  const m2 = await meetSvc.create("x", { room, clientId,
    title: "Caf\u00e9 adda", location: "Dhanmondi", startsAt });
  assert.equal(m2.id, m1.id);
});

test("AZ2 identity account alias follows the latest login", () => {
  // account() INSERT OR IGNOREd, so an alias changed at the IdP
  // never reached state/friends: the first-seen name was shown
  // forever although every login re-presents the current alias.
  const st = store(":memory:", () => Date.now());
  const first = st.account("https://idp.example", "sub-1", "Old Name");
  const again = st.account("https://idp.example", "sub-1", "New Name");
  assert.equal(again.id, first.id);
  assert.equal(again.alias, "New Name");
  st.close();
});

test("AZ3 MLS epoch beyond int32 is invalid_request, not a DB error", async (t) => {
  // queueWelcome/commit/fetchCommits accepted any non-negative
  // integer epoch; >2^31-1 reached the integer epoch columns as
  // an opaque driver error (internal_error) instead of the
  // invalid_request every other bounded integer gets.
  const db = await testDatabase(t);
  const a = uuid();
  const { room, device } = await seedRoom(db, a);
  const svc = mlsService(db, async () => ({ accountId: a, deviceId: device }));
  const huge = 2147483648;
  await assert.rejects(
    svc.queueWelcome("x", { room, deviceId: uuid(), epoch: huge,
      welcome: "d2VsY29tZQ" }),
    (e) => e.code === "invalid_request");
  await assert.rejects(
    svc.commit("x", { room, commitId: uuid(), epoch: huge,
      commit: "Y29tbWl0" }),
    (e) => e.code === "invalid_request");
  await assert.rejects(
    svc.fetchCommits("x", { room, afterEpoch: huge }),
    (e) => e.code === "invalid_request");
});

test("AZ4 availability set refuses an empty quiet window", async (t) => {
  // quietStart === quietEnd was stored, but inQuietHours treats
  // it as never-quiet: the user set quiet hours, got success,
  // and dispatch/friends masking silently never applied.
  const db = await testDatabase(t);
  const a = uuid();
  const { device } = await seedRoom(db, a);
  const svc = availabilityService(db,
    async () => ({ accountId: a, deviceId: device }));
  await assert.rejects(
    svc.set("x", { status: "busy", ttlMinutes: 60,
      quietStart: 1320, quietEnd: 1320 }),
    (e) => e.code === "invalid_request");
  const ok = await svc.set("x", { status: "busy", ttlMinutes: 60,
    quietStart: 1320, quietEnd: 360 });
  assert.equal(ok.status, "busy");
});

test("AZ5 presence visible:false retains no hidden entry", async (t) => {
  // The pure presence factory deletes on visible:false; the
  // service form stored a hidden entry until expiry, so sweep
  // later "removed" a signal that was never visible and
  // roomState paid a device query for it on every read.
  const db = await testDatabase(t);
  const a = uuid();
  const { device } = await seedRoom(db, a);
  let now = Date.now();
  const svc = presenceService(db,
    async () => ({ accountId: a, deviceId: device }), () => now);
  assert.deepEqual(await svc.setPresence("x", { visible: true }),
    { visible: true });
  assert.deepEqual(await svc.setPresence("x", { visible: false }),
    { visible: false });
  now += 120_000; // past the 45 s presence TTL
  assert.equal(svc.sweep(now), 0);
});

test("AZ6 cleanup reaps future-dated grants/welcomes/key packages", async (t) => {
  // AW3 reaped future-dated invites, but the same stepped-clock
  // rows in the other short-lived tables were retained for
  // years: cleanup only deleted expires_at in the past, while
  // redeem/claim already refuse remaining life beyond the
  // whole TTL (+60 s skew) as a broken clock.
  const db = await testDatabase(t);
  const a = uuid(), d = uuid(), room = uuid(), att = uuid();
  const future = new Date(Date.now() + 10 * 365 * 86400_000);
  const live = new Date(Date.now() + 3600_000);
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [d, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    await c.query(
      "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,2,'h')",
      [room]);
    await c.query(`INSERT INTO orbit_attachments(id,account_id,room_id,
      blob_ref,size_bytes,kind,expires_at,roster_revision,sha256)
      VALUES($1,$2,$3,'blobref1',10,'file',$4,1,$5)`,
      [att, a, room, live, "A".repeat(43)]);
    await c.query(`INSERT INTO orbit_attachment_grants
      (grant_hash,attachment_id,account_id,device_id,expires_at)
      VALUES('future-grant',$1,$2,$3,$4),('live-grant',$1,$2,$3,$5)`,
      [att, a, d, future, new Date(Date.now() + 5 * 60000)]);
    await c.query(`INSERT INTO orbit_mls_welcomes
      (id,room_id,device_id,epoch,welcome,expires_at)
      VALUES($1,$2,$3,1,'d2VsY29tZQ',$4),($5,$2,$3,2,'d2VsY29tZQ',$6)`,
      [uuid(), room, d, future, uuid(), live]);
    await c.query(`INSERT INTO orbit_mls_key_packages
      (id,account_id,device_id,package_hash,package,expires_at)
      VALUES($1,$2,$3,'future-pkg','cGtn',$4),($5,$2,$3,'live-pkg','cGtn',$6)`,
      [uuid(), a, d, future, uuid(), live]);
  });
  const counts = await databaseCleanup(db).runOnce();
  assert.equal(counts.grants, 1);
  assert.equal(counts.welcomes, 1);
  assert.equal(counts.keyPackages, 1);
  const { rows } = await db.transaction(async (c) => {
    const g = await c.query("SELECT grant_hash FROM orbit_attachment_grants");
    const w = await c.query("SELECT epoch FROM orbit_mls_welcomes");
    const k = await c.query("SELECT package_hash FROM orbit_mls_key_packages");
    return { rows: [g.rows, w.rows, k.rows] };
  });
  assert.deepEqual(rows[0].map((r) => r.grant_hash), ["live-grant"]);
  assert.deepEqual(rows[1].map((r) => r.epoch), [2]);
  assert.deepEqual(rows[2].map((r) => r.package_hash), ["live-pkg"]);
});
