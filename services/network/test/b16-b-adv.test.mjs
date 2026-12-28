// B16-B adversarial next: AL1-AL6 (see REPORT.md). Embedded
// PGlite only; flags off, synthetic/plaintext-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { mlsService } from "../mls.mjs";
import { delivery } from "../delivery.mjs";
import { availabilityService } from "../availability.mjs";
import { attachments } from "../attachments.mjs";
import { callService } from "../calls.mjs";
import { polls } from "../polls.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = {};
  for (const name of ["A", "B", "C", "D"]) {
    ids[name] = uuid();
    ids["d" + name] = uuid();
  }
  const room = uuid();
  await db.transaction(async (c) => {
    for (const name of ["A", "B", "C", "D"]) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2) ON CONFLICT DO NOTHING",
        [ids[name], ids[name]]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [ids["d" + name], ids[name]]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, ids.A]);
    for (const name of ["A", "B", "C", "D"])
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

test("AL1 MLS commit exact retry is duplicate, not cursor_ahead", async (t) => {
  const { db, room, resolve, B, dB } = await fixture(t);
  const mls = mlsService(db, resolve);
  await mls.createGroup("A", { room });
  const commitId = uuid();
  const added = await mls.commit("A", { room, commitId, epoch: 0,
    commit: "Y29tbWl0MQ",
    add: [{ accountId: B, deviceId: dB }] });
  assert.equal(added.epoch, 1);
  // Pre-fix: exact lost-response retry failed cursor_ahead
  // (epoch check ran before any commit-id lookup).
  const retry = await mls.commit("A", { room, commitId, epoch: 0,
    commit: "Y29tbWl0MQ",
    add: [{ accountId: B, deviceId: dB }] });
  assert.equal(retry.epoch, 1);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.rosterHash, added.rosterHash);
  // A later epoch does not strand the retry either; it reports
  // current state and applies nothing again.
  await mls.commit("A", { room, commitId: uuid(), epoch: 1,
    commit: "Y29tbWl0Mg" });
  const late = await mls.commit("A", { room, commitId, epoch: 0,
    commit: "Y29tbWl0MQ",
    add: [{ accountId: B, deviceId: dB }] });
  assert.equal(late.epoch, 2);
  assert.equal(late.duplicate, true);
  // Same id, different blob / different sender / wrong epoch
  // are conflicts, and a fresh stale commit still cursor_ahead.
  await rejects(mls.commit("A", { room, commitId, epoch: 0,
    commit: "b3RoZXI" }), "id_conflict");
  await rejects(mls.commit("B", { room, commitId, epoch: 0,
    commit: "Y29tbWl0MQ" }), "id_conflict");
  await rejects(mls.commit("A", { room, commitId, epoch: 2,
    commit: "Y29tbWl0MQ" }), "id_conflict");
  await rejects(mls.commit("A", { room, commitId: uuid(), epoch: 0,
    commit: "c3RhbGU" }), "cursor_ahead");
});

test("AL2 member remove/leave exact retry is desired-state", async (t) => {
  const { db, room, resolve, A, B, C, q } = await fixture(t);
  const del = delivery(db, resolve);
  assert.deepEqual(await del.remove("A", { room, rev: 5, member: B }),
    { rev: 6, closed: false });
  // Pre-fix: exact retry failed roster_changed (the removal
  // itself bumped the revision); refreshed rev failed
  // unavailable (member already inactive).
  assert.deepEqual(await del.remove("A", { room, rev: 5, member: B }),
    { rev: 6, closed: false });
  assert.deepEqual(await del.remove("A", { room, rev: 6, member: B }),
    { rev: 6, closed: false });
  // Self-leave retry: the leaver is no longer a member, so
  // authorize() used to fail it unavailable.
  assert.deepEqual(await del.remove("C", { room, rev: 6, member: C }),
    { rev: 7, closed: false });
  assert.deepEqual(await del.remove("C", { room, rev: 6, member: C }),
    { rev: 7, closed: false });
  // No second revision bump from any replay above.
  const [row] = await q("SELECT revision FROM orbit_rooms WHERE id=$1",
    [room]);
  assert.equal(row.revision, 7);
  // Future/bogus rev is a protocol error, not a retry; a
  // never-member target and removing the owner stay unavailable.
  await rejects(del.remove("A", { room, rev: 99, member: B }),
    "roster_changed");
  await rejects(del.remove("A", { room, rev: 7, member: uuid() }),
    "unavailable");
  await rejects(del.remove("A", { room, rev: 7, member: A }),
    "unavailable");
  // A non-owner member cannot replay someone else's removal
  // (stale rev keeps the existing roster_changed ordering).
  await rejects(del.remove("D", { room, rev: 5, member: B }),
    "roster_changed");
  await rejects(del.remove("D", { room, rev: 7, member: B }),
    "unavailable");
  // Closed-room arm: leave that closes the room replays too.
  const room2 = uuid();
  await q("INSERT INTO orbit_rooms(id,kind,owner,revision) " +
    "VALUES($1,'group',$2,1)", [room2, A]);
  for (const a of [A, B])
    await q("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room2, a]);
  assert.deepEqual(await del.remove("B", { room: room2, rev: 1, member: B }),
    { rev: 2, closed: true });
  assert.deepEqual(await del.remove("B", { room: room2, rev: 1, member: B }),
    { rev: 2, closed: true });
});

test("AL3 availability set exact clientAt retry replays", async (t) => {
  const { db, resolve } = await fixture(t);
  let T = Date.now();
  const av = availabilityService(db, resolve, () => T);
  const first = await av.set("A",
    { status: "busy", ttlMinutes: 60, clientAt: T });
  assert.equal(+first.expiresAt, T + H);
  T += 10 * 60000;
  // Pre-fix: exact retry failed id_conflict against its own
  // stored clientAt (strictly-greater check).
  const retry = await av.set("A",
    { status: "busy", ttlMinutes: 60, clientAt: T - 10 * 60000 });
  assert.equal(retry.status, "busy");
  // Replay does not extend the expiry.
  assert.equal(+retry.expiresAt, T - 10 * 60000 + H);
  // Same clientAt, different desired state is still a conflict;
  // a genuinely newer set still applies.
  await rejects(av.set("A",
    { status: "away", ttlMinutes: 60, clientAt: T - 10 * 60000 }),
    "id_conflict");
  const newer = await av.set("A",
    { status: "away", ttlMinutes: 30, clientAt: T });
  assert.equal(newer.status, "away");
  assert.equal(+newer.expiresAt, T + 30 * 60000);
});

test("AL4 attachment reserve exact retry survives roster/expiry", async (t) => {
  const { db, room, resolve, A, q } = await fixture(t);
  let T = Date.now();
  const att = attachments(db, resolve, () => T);
  const sha = createHash("sha256").update("x").digest("base64url");
  const data = { room, blobRef: "blob-ref-1", sizeBytes: 10,
    kind: "file", sha256: sha };
  const reserved = await att.reserve("A", data);
  await att.complete("A", { id: reserved.id, sha256: sha });
  await q("UPDATE orbit_rooms SET revision=6 WHERE id=$1", [room]);
  // Pre-fix: exact retry failed unavailable (roster_revision
  // mismatch) although the manifest was stored ready -- the
  // AK4 complete mirror one step earlier.
  const retry = await att.reserve("A", data);
  assert.equal(retry.id, reserved.id);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.status, "ready");
  // Pending manifest past its 30-day life replays its stored
  // view (past expiresAt visible), it does not resurrect.
  const pending = await att.reserve("A",
    { ...data, blobRef: "blob-ref-2" });
  T += 31 * 24 * H;
  const late = await att.reserve("A", { ...data, blobRef: "blob-ref-2" });
  assert.equal(late.id, pending.id);
  assert.equal(late.duplicate, true);
  assert.equal(late.status, "pending");
  assert.ok(+late.expiresAt < T);
  // Owner removed from the room: own exact manifest still
  // replays; different fields under the same blobRef conflict.
  await q("UPDATE orbit_members SET active=false " +
    "WHERE room_id=$1 AND account_id=$2", [room, A]);
  const own = await att.reserve("A", { ...data, blobRef: "blob-ref-2" });
  assert.equal(own.duplicate, true);
  await rejects(att.reserve("A",
    { ...data, blobRef: "blob-ref-2", sizeBytes: 11 }), "id_conflict");
  // Deleted manifest does not replay as a reserve.
  await att.remove("A", { id: reserved.id });
  await rejects(att.reserve("A", data), "unavailable");
});

test("AL5 call offer/answer exact retry does not duplicate", async (t) => {
  const { db, resolve, B } = await fixture(t);
  const calls = callService(db, resolve);
  const call = await calls.invite("A", { callee: B });
  await calls.accept("B", { id: call.id });
  const offer = await calls.signal("A",
    { id: call.id, kind: "offer", payload: "c2RwLW9mZmVy" });
  assert.deepEqual(offer, { seq: 1, state: "connecting" });
  // Pre-fix: exact retry appended a second offer (seq 2),
  // burning the 4-per-kind cap and re-delivering the SDP.
  assert.deepEqual(await calls.signal("A",
    { id: call.id, kind: "offer", payload: "c2RwLW9mZmVy" }),
    { seq: 1, state: "connecting" });
  const answer = await calls.signal("B",
    { id: call.id, kind: "answer", payload: "c2RwLWFuc3dlcg" });
  assert.deepEqual(answer, { seq: 2, state: "connected" });
  assert.deepEqual(await calls.signal("B",
    { id: call.id, kind: "answer", payload: "c2RwLWFuc3dlcg" }),
    { seq: 2, state: "connected" });
  // Peer sees each one-shot exactly once; ICE still appends
  // per send (existing pagination contract), even identical.
  const poll = await calls.signalPoll("B", { id: call.id, after: 0 });
  assert.deepEqual(poll.signals.map((s) => s.kind), ["offer"]);
  const ice1 = await calls.signal("A",
    { id: call.id, kind: "ice", payload: "aWNlLTE" });
  const ice2 = await calls.signal("A",
    { id: call.id, kind: "ice", payload: "aWNlLTE" });
  assert.equal(ice2.seq, ice1.seq + 1);
  // A different offer is a new signal, not a replay.
  const offer2 = await calls.signal("A",
    { id: call.id, kind: "offer", payload: "c2RwLW9mZmVyMg" });
  assert.equal(offer2.seq, ice2.seq + 1);
});


test("AL6 poll create exact retry survives roster change", async (t) => {
  const { db, room, resolve, q } = await fixture(t);
  const T = Date.now();
  const p = polls(db, resolve, () => T);
  const poll = uuid();
  const data = { poll, room, rev: 5, question: "when?",
    options: ["sat", "sun"], closesAt: T + H };
  const created = await p.create("A", data);
  assert.equal(created.rev, 5);
  await q("UPDATE orbit_rooms SET revision=6 WHERE id=$1", [room]);
  // Pre-fix: exact retry failed roster_changed (revision check
  // ran before the poll-id lookup), pushing clients to mint a
  // new poll UUID and duplicate the poll -- the meetup-create
  // replay mirror.
  const retry = await p.create("A", data);
  assert.equal(retry.id, poll);
  assert.equal(retry.rev, 5);
  assert.equal(retry.question, "when?");
  // Same poll id with different content conflicts; a genuinely
  // new poll at the stale rev still roster_changed; a foreign
  // creator cannot replay someone else's poll.
  await rejects(p.create("A", { ...data, question: "where?" }),
    "id_conflict");
  await rejects(p.create("A", { ...data, poll: uuid() }),
    "roster_changed");
  await rejects(p.create("B", data), "id_conflict");
});
