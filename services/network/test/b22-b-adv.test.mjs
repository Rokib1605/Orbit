// B22-B adversarial next: AR1-AR6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { mlsService } from "../mls.mjs";
import { memoryObjectStore } from "../transfer.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { sessions } from "../sessions.mjs";
import { inbox } from "../inbox.mjs";
import { redactForLog, scrubString } from "../log-redaction.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid();
  const dA = uuid(), dB = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, A]);
    for (const a of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, a]);
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA } : { accountId: B, deviceId: dB };
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, dA, dB, room, resolve, q };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

test("AR1 MLS clock-using ops fail closed unavailable on NaN clock",
  async (t) => {
    const { db, resolve } = await fixture(t);
    const mls = mlsService(db, resolve, () => NaN);
    // Pre-fix: mlsService had no finite-clock guard (every
    // sibling service has one), so NaN reached the DB as an
    // Invalid Date and claimWelcomes/keyPackageStatus failed
    // with an opaque driver error instead of unavailable.
    await rejects(mls.claimWelcomes("A"), "unavailable");
    await rejects(mls.keyPackageStatus("A"), "unavailable");
    // Sane clock still works.
    const sane = mlsService(db, resolve, () => Date.now());
    assert.deepEqual(await sane.claimWelcomes("A"), []);
  });

test("AR2 transfer cancel is desired-state and frees expired quota", () => {
  let now = 1000;
  const root = memoryObjectStore({ clock: () => now,
    maxObjectsPerOwner: 1 });
  const a = root.forOwner("a"), b = root.forOwner("b");
  const { id } = a.begin({ sizeBytes: 10, ttlMs: 1000 });
  // Another owner / unknown id: pinned unavailable, object
  // untouched, indistinguishable from each other.
  assert.throws(() => b.cancel(id), (e) => e.code === "unavailable");
  assert.throws(() => a.cancel(uuid()), (e) => e.code === "unavailable");
  // Expired but unswept: pre-fix cancel threw unavailable via
  // lookup()'s live check, so the owner could not free the
  // quota slot themselves; only a later begin/sweep reclaimed.
  now = 5000;
  assert.equal(a.cancel(id), true);
  // Exact lost-response retry: desired state, not unavailable.
  assert.equal(a.cancel(id), false);
  const again = a.begin({ sizeBytes: 10 });
  assert.equal(a.cancel(again.id), true);
  assert.equal(a.cancel(again.id), false);
});

test("AR3 scheduled exact retry after leaving room returns duplicate",
  async (t) => {
    const { db, A, room, resolve, q } = await fixture(t);
    const T = Date.now();
    const s = scheduledQueue(db, resolve, () => T);
    const data = { room, clientId: uuid(),
      envelope: Buffer.from("later").toString("base64url"),
      sendAt: new Date(T + 3600000).toISOString() };
    const job = await s.schedule("A", data);
    assert.equal(job.duplicate, false);
    await q("UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
      [room, A]);
    // Pre-fix: memberRoom() ran before the clientId replay
    // lookup, so an exact lost-response retry after leaving
    // (or room closure) failed unavailable although the job
    // was already stored -- pushing clients to mint a new
    // clientId and double-send if they rejoin. The row is
    // account-scoped, so replay leaks nothing new.
    const retry = await s.schedule("A", data);
    assert.equal(retry.id, job.id);
    assert.equal(retry.duplicate, true);
    // Conflicting reuse of the own clientId stays id_conflict;
    // a genuinely new job after leaving stays unavailable.
    await rejects(s.schedule("A", { ...data,
      envelope: Buffer.from("other").toString("base64url") }),
      "id_conflict");
    await rejects(s.schedule("A", { ...data, clientId: uuid() }),
      "unavailable");
  });

test("AR4 refresh rotation cannot grow one family without bound",
  async (t) => {
    const { db, A, dA, q } = await fixture(t);
    const s = sessions(db);
    const pair = await s.issue({ issuer: "test", subject: A, deviceId: dA });
    const [{ id: sessionId }] = await q("SELECT id FROM orbit_sessions");
    // Seed the family to 1000 refresh rows (1 live + 999 used),
    // as a rotate loop inside the 24 h family life would mint:
    // every rotation inserts a row, the per-token HTTP bucket
    // rotates with the token, and cleanup only reaps used rows
    // after 30 days. Pre-fix the next rotate succeeded again.
    await q(`INSERT INTO orbit_refresh(hash,session_id,used_at)
      SELECT 'seed-' || g, $1, now() FROM generate_series(1,999) g`,
      [sessionId]);
    await rejects(s.rotate(pair.refresh), "sign_in");
    const [{ n }] = await q(
      "SELECT count(*)::int AS n FROM orbit_refresh WHERE session_id=$1",
      [sessionId]);
    assert.equal(n, 1000);
    const [{ ended_at }] = await q(
      "SELECT ended_at FROM orbit_sessions WHERE id=$1", [sessionId]);
    assert.ok(ended_at !== null);
  });

test("AR5 inbox syncAll bounds adapter page fields beyond events",
  async () => {
    const T = Date.now();
    const roomId = uuid();
    const mk = (page) => inbox(
      { transaction: async (w) => w({}) },
      async () => ({ accountId: uuid(), deviceId: uuid() }),
      { sync: async () => page },
      async () => {}, () => T);
    // Pre-fix: AG6 capped events, but the page object was
    // handed to the client verbatim -- an adapter page with a
    // huge extra field (or 5,000 receipts) defeated the
    // entries*limit response bound just the same.
    const bloated = { rev: 1, floor: 0, events: [{ seq: 1 }],
      next: 1, receipts: [], more: false,
      blob: "x".repeat(100000) };
    const r = await mk(bloated).syncAll("A",
      { cursors: { [roomId]: 0 }, limit: 50 });
    assert.deepEqual(r.rooms[roomId], { rev: 1, floor: 0,
      events: [{ seq: 1 }], next: 1, receipts: [], more: false });
    const manyReceipts = { rev: 1, floor: 0, events: [], next: 0,
      receipts: Array.from({ length: 5000 }, (_, i) =>
        ({ accountId: String(i), through: 1 })), more: false };
    const r2 = await mk(manyReceipts).syncAll("A",
      { cursors: { [roomId]: 0 }, limit: 50 });
    assert.deepEqual(r2.rooms[roomId], { error: "internal_error" });
    // Sane page passes through unchanged (AG6 contract).
    const sane = { rev: 1, floor: 0, events: [{ seq: 1 }],
      next: 1, receipts: [], more: false };
    const r3 = await mk(sane).syncAll("A",
      { cursors: { [roomId]: 0 }, limit: 50 });
    assert.deepEqual(r3.rooms[roomId], sane);
  });

test("AR6 log redaction covers content-bearing field names", () => {
  // Pre-fix: AC6 added title/location/envelope, but the other
  // content fields of this codebase (poll question/options,
  // message body/text, call SDP/candidate, device label)
  // leaked verbatim when short -- only long opaque shapes
  // were caught by the string scrubber.
  const out = redactForLog({
    question: "meet at the gate", options: ["yes", "no"],
    message: "secret plan", body: "secret plan",
    text: "secret plan", answer: "secret plan",
    sdp: "v=0 secret", candidate: "candidate:secret",
    label: "Rokib phone", op: "poll_create",
  });
  for (const k of ["question", "options", "message", "body",
    "text", "answer", "sdp", "candidate", "label"])
    assert.equal(out[k], "[redacted]", k);
  assert.equal(out.op, "poll_create");
  const scrubbed = scrubString(
    'question="meet at gate" message=secretplan sdp=v0secret');
  assert.ok(!scrubbed.includes("meet at gate"), scrubbed);
  assert.ok(!scrubbed.includes("secretplan"), scrubbed);
  assert.ok(!scrubbed.includes("v0secret"), scrubbed);
});
