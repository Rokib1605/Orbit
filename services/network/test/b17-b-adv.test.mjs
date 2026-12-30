// B17-B adversarial next: AM1-AM6 (see REPORT.md). Embedded
// PGlite only; flags off, synthetic/plaintext-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { mlsService } from "../mls.mjs";
import { meetups } from "../meetups.mjs";
import { polls } from "../polls.mjs";
import { turnCredentials } from "../turn.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = {};
  for (const name of ["A", "B", "C"]) {
    ids[name] = uuid();
    ids["d" + name] = uuid();
  }
  const room = uuid();
  await db.transaction(async (c) => {
    for (const name of ["A", "B", "C"]) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2) ON CONFLICT DO NOTHING",
        [ids[name], ids[name]]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [ids["d" + name], ids[name]]);
    }
    await c.query(
      "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
      [ids.dB, "T".repeat(43)]);
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, ids.A]);
    for (const name of ["A", "B", "C"])
      await c.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, ids[name]]);
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [ids.A, ids.B].sort());
  });
  const resolve = async (_db, access) =>
    ({ accountId: ids[access], deviceId: ids["d" + access] });
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, ...ids, room, resolve, q };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);
const H = 3600000;

test("AM1 MLS queueWelcome exact retry is duplicate, not id_conflict/unavailable", async (t) => {
  const { db, room, resolve, B, dB } = await fixture(t);
  const mls = mlsService(db, resolve);
  await mls.createGroup("A", { room });
  await mls.commit("A", { room, commitId: uuid(), epoch: 0,
    commit: "Y29tbWl0MQ", add: [{ accountId: B, deviceId: dB }] });
  const first = await mls.queueWelcome("A",
    { room, deviceId: dB, epoch: 1, welcome: "d2VsY29tZTE" });
  // Pre-fix: exact retry hit UNIQUE(room,device,epoch) id_conflict.
  const retry = await mls.queueWelcome("A",
    { room, deviceId: dB, epoch: 1, welcome: "d2VsY29tZTE" });
  assert.equal(retry.id, first.id);
  assert.equal(retry.duplicate, true);
  // After the group advances, the retry still replays (pre-fix:
  // epoch check failed it unavailable).
  await mls.commit("A", { room, commitId: uuid(), epoch: 1,
    commit: "Y29tbWl0Mg" });
  const late = await mls.queueWelcome("A",
    { room, deviceId: dB, epoch: 1, welcome: "d2VsY29tZTE" });
  assert.equal(late.id, first.id);
  assert.equal(late.duplicate, true);
  // Different welcome for the same slot conflicts; a non-sender
  // member cannot replay someone else's welcome.
  await rejects(mls.queueWelcome("A",
    { room, deviceId: dB, epoch: 1, welcome: "b3RoZXI" }), "id_conflict");
  await rejects(mls.queueWelcome("C",
    { room, deviceId: dB, epoch: 1, welcome: "d2VsY29tZTE" }),
    "unavailable");
});

test("AM2 MLS registerKeyPackage exact retry is duplicate, consumed never resurrects", async (t) => {
  const { db, resolve, B, dB, q } = await fixture(t);
  const mls = mlsService(db, resolve);
  const data = { package: "a2V5cGFja2FnZTE", ttlMinutes: 60,
    credentialThumbprint: "T".repeat(43) };
  const first = await mls.registerKeyPackage("B", data);
  // Pre-fix: exact retry hit package_hash UNIQUE id_conflict.
  const retry = await mls.registerKeyPackage("B", data);
  assert.equal(retry.id, first.id);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.stock, 1);
  // At the 100-package cap the retry still replays instead of
  // rate_limited (seed 99 more live packages directly).
  await db.transaction(async (c) => {
    for (let i = 0; i < 99; i++)
      await c.query(
        `INSERT INTO orbit_mls_key_packages
           (id,account_id,device_id,package_hash,package,expires_at,
            ciphersuite,last_resort,credential_thumbprint)
         VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '1 day',1,false,$6)`,
        [uuid(), B, dB, "seed" + i, "c2VlZA" + i, "T".repeat(43)]);
  });
  const atCap = await mls.registerKeyPackage("B", data);
  assert.equal(atCap.id, first.id);
  assert.equal(atCap.duplicate, true);
  // Once consumed, the same package must not be resurrected by
  // a retry: id_conflict, and no new live row for that hash.
  const claimed = await mls.claimKeyPackage("A", { deviceId: dB });
  assert.ok(claimed.package);
  await q(`UPDATE orbit_mls_key_packages SET consumed_at=clock_timestamp()
           WHERE package_hash=(SELECT package_hash FROM orbit_mls_key_packages
                               WHERE id=$1)`, [first.id]);
  await rejects(mls.registerKeyPackage("B", data), "id_conflict");
  const rows = await q(
    "SELECT count(*)::int AS n FROM orbit_mls_key_packages WHERE id=$1 AND consumed_at IS NULL",
    [first.id]);
  assert.equal(rows[0].n, 0);
});

test("AM3 meetups fail closed under a NaN clock (rsvp/cancel)", async (t) => {
  const { db, room, resolve, q } = await fixture(t);
  let now = Date.now();
  const svc = meetups(db, resolve, () => now);
  const m = await svc.create("A", { room,
    startsAt: new Date(now + 2 * H).toISOString(), title: "Tea" });
  const broken = meetups(db, resolve, () => NaN);
  // Pre-fix: every NaN comparison was false, so rsvp inserted
  // and cancel stamped an Invalid Date into the DB path.
  await rejects(broken.rsvp("B", { id: m.id, going: true }), "unavailable");
  await rejects(broken.cancel("A", { id: m.id }), "unavailable");
  const rsvps = await q(
    "SELECT count(*)::int AS n FROM orbit_meetup_rsvps WHERE meetup_id=$1",
    [m.id]);
  assert.equal(rsvps[0].n, 0);
  const [row] = await q(
    "SELECT cancelled_at FROM orbit_meetups WHERE id=$1", [m.id]);
  assert.equal(row.cancelled_at, null);
  // Sane clock still works.
  assert.deepEqual(await svc.rsvp("B", { id: m.id, going: true }),
    { id: m.id, going: true });
});

test("AM4 poll close creator replay after roster move; retired open poll stays unclosable", async (t) => {
  const { db, room, resolve, q } = await fixture(t);
  const svc = polls(db, resolve);
  const poll = uuid();
  await svc.create("A", { poll, room, rev: 5, question: "Q?",
    options: ["x", "y"] });
  await svc.vote("B", { poll, option: 1 });
  const closed = await svc.close("A", { poll });
  assert.equal(closed.closed, true);
  await q("UPDATE orbit_rooms SET revision=6 WHERE id=$1", [room]);
  // Pre-fix: withPoll revision check failed the exact retry
  // unavailable although the close was stored.
  const retry = await svc.close("A", { poll });
  assert.equal(retry.closed, true);
  assert.deepEqual(retry.counts, [0, 1]);
  // A non-creator member cannot replay/read the retired poll.
  await rejects(svc.close("B", { poll }), "unavailable");
  // A never-closed retired poll cannot be closed after the move.
  const poll2 = uuid();
  await svc.create("A", { poll: poll2, room, rev: 6, question: "Q2?",
    options: ["x", "y"] });
  await q("UPDATE orbit_rooms SET revision=7 WHERE id=$1", [room]);
  await rejects(svc.close("A", { poll: poll2 }), "unavailable");
});

test("AM5 meetup cancel creator replay after roster move; retired live meetup stays uncancellable", async (t) => {
  const { db, room, resolve, q } = await fixture(t);
  const svc = meetups(db, resolve);
  const m = await svc.create("A", { room,
    startsAt: new Date(Date.now() + 2 * H).toISOString(),
    title: "Tea", location: "Park" });
  const cancelled = await svc.cancel("A", { id: m.id });
  assert.ok(cancelled.cancelledAt);
  await q("UPDATE orbit_rooms SET revision=6 WHERE id=$1", [room]);
  // Pre-fix: AA1 revision check failed the exact retry
  // unavailable although the cancel was stored.
  const retry = await svc.cancel("A", { id: m.id });
  assert.equal(+retry.cancelledAt, +cancelled.cancelledAt);
  assert.equal(retry.title, "Tea");
  // A non-creator member cannot replay/read the retired meetup.
  await rejects(svc.cancel("B", { id: m.id }), "unavailable");
  // A never-cancelled retired meetup cannot be cancelled/read.
  const m2 = await svc.create("A", { room,
    startsAt: new Date(Date.now() + 3 * H).toISOString(),
    title: "Walk" });
  await q("UPDATE orbit_rooms SET revision=7 WHERE id=$1", [room]);
  await rejects(svc.cancel("A", { id: m2.id }), "unavailable");
});

test("AM6 TURN urls reject out-of-range ports and malformed host labels", async () => {
  const secret = "s".repeat(32);
  const base = { secret, accountId: "acct-1", now: 1700000000000 };
  // Pre-fix: all of these minted credentials verbatim.
  for (const url of ["turn:example.org:99999", "turn:example.org:0",
      "turn:a..b:3478", "turn:a-.b:3478", "turn:-a.b:3478",
      "turns:example.org:65536?transport=tcp"])
    assert.throws(() => turnCredentials({ ...base, urls: [url] }),
      (e) => e.code === "invalid_request", url);
  // Valid forms still mint.
  for (const url of ["turn:example.org:3478", "turn:example.org",
      "turns:[2001:db8::1]:5349?transport=tcp",
      "stun:stun.example.org:19302", "turn:host-1.example.org:65535"])
    assert.ok(turnCredentials({ ...base, urls: [url] }).iceServers[0].credential, url);
});
