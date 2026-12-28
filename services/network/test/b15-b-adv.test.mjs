// B15-B adversarial next: AK1-AK6 (see REPORT.md). Embedded
// PGlite only; flags off, synthetic/plaintext-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { polls } from "../polls.mjs";
import { meetups } from "../meetups.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { attachments } from "../attachments.mjs";
import { callService } from "../calls.mjs";
import { delivery } from "../delivery.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dB = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB]]) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2) ON CONFLICT DO NOTHING",
        [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, A]);
    for (const a of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, a]);
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [A, B].sort());
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA } : { accountId: B, deviceId: dB };
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, dA, dB, room, resolve, q };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);
const H = 3600000;

test("AK1 poll vote same-option retry survives close", async (t) => {
  const { db, room, resolve } = await fixture(t);
  let T = Date.now();
  const p = polls(db, resolve, () => T);
  const poll = uuid();
  await p.create("A", { poll, room, rev: 5, question: "when?",
    options: ["sat", "sun"], closesAt: T + H });
  await p.vote("A", { poll, option: 0 });
  T += 2 * H; // poll now closed by deadline
  // Pre-fix: exact retry failed unavailable (closed check first).
  const retry = await p.vote("A", { poll, option: 0 });
  assert.equal(retry.closed, true);
  assert.equal(retry.myVote, 0);
  assert.deepEqual(retry.counts, [1, 0]);
  // Changing the vote after close still fails, as does a first
  // vote after close.
  await rejects(p.vote("A", { poll, option: 1 }), "unavailable");
  await rejects(p.vote("B", { poll, option: 0 }), "unavailable");
});

test("AK2 meetup RSVP same-value retry survives start/cancel", async (t) => {
  const { db, room, resolve } = await fixture(t);
  let T = Date.now();
  const m = meetups(db, resolve, () => T);
  const meetup = await m.create("A", { room, title: "adda",
    startsAt: new Date(T + H).toISOString() });
  await m.rsvp("B", { id: meetup.id, going: true });
  T += 2 * H; // meetup has started
  // Pre-fix: exact retry failed unavailable (starts_at check).
  assert.deepEqual(await m.rsvp("B", { id: meetup.id, going: true }),
    { id: meetup.id, going: true });
  await rejects(m.rsvp("B", { id: meetup.id, going: false }),
    "unavailable");
  await rejects(m.rsvp("A", { id: meetup.id, going: true }),
    "unavailable");
  // Cancelled meetup: same-value retry also replays, a change
  // still fails.
  const m2 = await m.create("A", { room, title: "again",
    startsAt: new Date(T + H).toISOString() });
  await m.rsvp("B", { id: m2.id, going: false });
  await m.cancel("A", { id: m2.id });
  assert.deepEqual(await m.rsvp("B", { id: m2.id, going: false }),
    { id: m2.id, going: false });
  await rejects(m.rsvp("B", { id: m2.id, going: true }), "unavailable");
});

test("AK3 scheduled reschedule exact retry survives sendAt", async (t) => {
  const { db, room, resolve, q } = await fixture(t);
  let T = Date.now();
  const s = scheduledQueue(db, resolve, () => T);
  const job = await s.schedule("A", { room, clientId: uuid(),
    envelope: "aGVsbG8", sendAt: new Date(T + H).toISOString() });
  const moved = await s.reschedule("A", { id: job.id,
    sendAt: new Date(T + 2 * H).toISOString() });
  assert.equal(+moved.sendAt, T + 2 * H);
  await q("UPDATE orbit_scheduled SET attempts=3 WHERE id=$1", [job.id]);
  T += 3 * H; // rescheduled instant now past, dispatch not run
  // Pre-fix: exact retry failed invalid_request (future window).
  const retry = await s.reschedule("A", { id: job.id,
    sendAt: new Date(T - H).toISOString() });
  assert.equal(+retry.sendAt, T - H);
  assert.equal(retry.status, "pending");
  // Replay is a no-op: it must not reset the attempt budget.
  assert.equal(retry.attempts, 3);
  // A genuinely different past instant still rejects.
  await rejects(s.reschedule("A", { id: job.id,
    sendAt: new Date(T - 1000).toISOString() }), "invalid_request");
  // Foreign job stays indistinguishable unavailable.
  await rejects(s.reschedule("B", { id: job.id,
    sendAt: new Date(T - H).toISOString() }), "unavailable");
});

test("AK4 attachment complete ready retry survives expiry/roster", async (t) => {
  const { db, room, resolve, q } = await fixture(t);
  let T = Date.now();
  const att = attachments(db, resolve, () => T);
  const digest = createHash("sha256").update("x").digest("base64url");
  const other = createHash("sha256").update("y").digest("base64url");
  const r1 = await att.reserve("A", { room, blobRef: "blob-ak4-one",
    sizeBytes: 10, kind: "file", sha256: digest });
  const r2 = await att.reserve("A", { room, blobRef: "blob-ak4-two",
    sizeBytes: 10, kind: "file", sha256: digest });
  assert.equal((await att.complete("A",
    { id: r1.id, sha256: digest })).status, "ready");
  // Roster moves and the 30-day manifest life passes.
  await q("UPDATE orbit_rooms SET revision=6 WHERE id=$1", [room]);
  T += 31 * 24 * H;
  // Pre-fix: exact retry failed unavailable (expiry/revision
  // checks ran before the ready return).
  assert.equal((await att.complete("A",
    { id: r1.id, sha256: digest })).status, "ready");
  // Wrong digest still conflicts; a still-pending manifest
  // cannot complete late.
  await rejects(att.complete("A", { id: r1.id, sha256: other }),
    "id_conflict");
  await rejects(att.complete("A", { id: r2.id, sha256: digest }),
    "unavailable");
  // Foreign id stays indistinguishable unavailable.
  await rejects(att.complete("B", { id: r1.id, sha256: digest }),
    "unavailable");
});

test("AK5 call accept exact retry survives acceptance", async (t) => {
  const { db, B, resolve } = await fixture(t);
  const calls = callService(db, resolve, () => Date.now());
  const call = await calls.invite("A", { callee: B });
  const accepted = await calls.accept("B", { id: call.id });
  assert.equal(accepted.state, "accepted");
  // Pre-fix: exact retry failed unavailable (ringing check),
  // although this device had already accepted -- the client
  // could not distinguish success from a lost/ended call.
  const retry = await calls.accept("B", { id: call.id });
  assert.equal(retry.id, call.id);
  assert.equal(retry.state, "accepted");
  // Caller can never accept; accept after hangup still fails.
  // (Device binding in act() already restricts callee actions
  // to the accepting device, so a replay can only come from
  // that device.)
  await rejects(calls.accept("A", { id: call.id }), "unavailable");
  await calls.hangup("B", { id: call.id });
  await rejects(calls.accept("B", { id: call.id }), "unavailable");
});

test("AK6 delivery read exact retry survives roster change", async (t) => {
  const { db, room, resolve, q } = await fixture(t);
  const del = delivery(db, resolve);
  await del.send("A", { room, rev: 5, clientId: uuid(),
    envelope: "aGVsbG8" });
  await del.send("A", { room, rev: 5, clientId: uuid(),
    envelope: "d29ybGQ" });
  assert.equal((await del.read("B",
    { room, rev: 5, through: 1 })).through, 1);
  // Roster moves (revision bump) before the retry arrives.
  await q("UPDATE orbit_rooms SET revision=6 WHERE id=$1", [room]);
  // Pre-fix: exact retry failed roster_changed although the
  // read cursor was already recorded.
  assert.equal((await del.read("B",
    { room, rev: 5, through: 1 })).through, 1);
  // A genuinely advancing read under the stale rev still fails.
  await rejects(del.read("B", { room, rev: 5, through: 2 }),
    "roster_changed");
  // Current rev still advances normally.
  assert.equal((await del.read("B",
    { room, rev: 6, through: 2 })).through, 2);
});
