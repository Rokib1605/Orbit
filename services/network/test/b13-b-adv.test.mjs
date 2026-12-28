// B13-B adversarial next: AI1-AI6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic/plaintext-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { meetups } from "../meetups.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { mlsService } from "../mls.mjs";
import { callService } from "../calls.mjs";
import { relationships } from "../relationships.mjs";
import { databaseCleanup } from "../cleanup.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), C = uuid(),
    dA = uuid(), dB = uuid(), dC = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB], [C, dC]]) {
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
    for (const pair of [[A, B], [A, C]])
      await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        [...pair].sort());
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA }
    : access === "B" ? { accountId: B, deviceId: dB }
    : { accountId: C, deviceId: dC };
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, C, dA, dB, dC, room, resolve, q };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

test("AI1 scheduled/meetup exact retry survives its instant passing",
  async (t) => {
    const { db, room, resolve } = await fixture(t);
    let T = Date.now();
    const clock = () => T;
    const sched = scheduledQueue(db, resolve, clock);
    const sData = { room, clientId: uuid(), envelope: "AAAA",
      sendAt: new Date(T + 3600000).toISOString() };
    const job = await sched.schedule("A", sData);
    const meet = meetups(db, resolve, clock);
    const mData = { room, clientId: uuid(), title: "x",
      startsAt: new Date(T + 3600000).toISOString() };
    const meetup = await meet.create("A", mData);
    T += 2 * 3600000; // both instants now past
    // Pre-fix: both exact retries failed invalid_request (the
    // future window was validated before the clientId lookup).
    const sRetry = await sched.schedule("A", sData);
    assert.equal(sRetry.id, job.id);
    assert.equal(sRetry.duplicate, true);
    const mRetry = await meet.create("A", mData);
    assert.equal(mRetry.id, meetup.id);
    // Conflicting reuse still conflicts; genuinely new past
    // instants still reject invalid_request.
    await rejects(sched.schedule("A", { ...sData, envelope: "AQID" }),
      "id_conflict");
    await rejects(meet.create("A", { ...mData, title: "y" }),
      "id_conflict");
    await rejects(sched.schedule("A", { room, clientId: uuid(),
      envelope: "AAAA", sendAt: new Date(T - 1000).toISOString() }),
      "invalid_request");
    await rejects(meet.create("A", { room, clientId: uuid(),
      startsAt: new Date(T - 1000).toISOString() }), "invalid_request");
    // Grammar still enforced on the replay path.
    await rejects(sched.schedule("A", { ...sData, sendAt: "tomorrow" }),
      "invalid_request");
  });

test("AI2 disabled RPC op is uniformly unavailable, no shape oracle",
  async () => {
    const handler = rpc(
      { relationships: {}, delivery: {},
        scope: async () => { throw new Error("x"); } },
      featureFlags("", "production", false));
    // Pre-fix: malformed disabled ops returned 400
    // invalid_request, well-formed returned 403 unavailable.
    for (const [op, data] of [
      ["schedule", { bogus: 1 }],
      ["schedule", { room: "x" }],
      ["mls_welcome_claim", { x: 1 }],
      ["chat_pref_set", { bogus: 1 }],
      ["poll_create", { bogus: 1 }],
    ]) {
      const res = await handler("tok", { version: 1, op, data });
      assert.equal(res.status, 403, op);
      assert.equal(res.body.error.code, "unavailable", op);
    }
    // Enabled (lab) ops still validate shape exactly as before.
    const lab = rpc(
      { relationships: {}, delivery: {},
        scope: async () => { throw new Error("x"); } },
      featureFlags("", "lab", false));
    const bad = await lab("tok",
      { version: 1, op: "schedule", data: { bogus: 1 } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, "invalid_request");
    // Unknown op stays unsupported_operation in both modes.
    const unknown = await handler("tok",
      { version: 1, op: "nope", data: {} });
    assert.equal(unknown.body.error.code, "unsupported_operation");
  });

test("AI3 cursor-ahead cannot stick MLS fetch or call signal poll",
  async (t) => {
    const { db, B, room, resolve } = await fixture(t);
    const T = Date.now();
    const mls = mlsService(db, resolve, () => T);
    await mls.createGroup("A", { room });
    // Pre-fix: {commits:[], next:99} -- future commits (epoch
    // <= 99) would never be fetched.
    await rejects(mls.fetchCommits("A", { room, afterEpoch: 99 }),
      "cursor_ahead");
    assert.deepEqual(
      await mls.fetchCommits("A", { room, afterEpoch: 0 }),
      { commits: [], next: 0 });
    const calls = callService(db, resolve, () => T);
    const call = await calls.invite("A", { callee: B });
    await calls.accept("B", { id: call.id });
    // Pre-fix: next echoed 999, sticking ahead of the queue.
    const poll = await calls.signalPoll("A", { id: call.id, after: 999 });
    assert.deepEqual(poll.signals, []);
    assert.equal(poll.next, 0);
    // A signal sent after the clamped poll is delivered.
    await calls.signal("A", { id: call.id, kind: "offer",
      payload: "AAAA" });
    const page = await calls.signalPoll("B",
      { id: call.id, after: poll.next });
    assert.equal(page.signals.length, 1);
    assert.equal(page.next, 1);
    // Sane cursor unchanged: own signals filtered, next stays.
    const own = await calls.signalPoll("A", { id: call.id, after: 0 });
    assert.deepEqual(own.signals, []);
    assert.equal(own.next, 0);
  });

test("AI4 MLS createGroup own retry is duplicate, not room_conflict",
  async (t) => {
    const { db, room, resolve } = await fixture(t);
    const mls = mlsService(db, resolve, () => Date.now());
    const created = await mls.createGroup("A", { room });
    assert.equal(created.epoch, 0);
    // Pre-fix: room_conflict, indistinguishable from a squat.
    const retry = await mls.createGroup("A", { room });
    assert.equal(retry.duplicate, true);
    assert.equal(retry.epoch, 0);
    assert.equal(retry.rosterHash, created.rosterHash);
    assert.equal(retry.suspended, false);
    // Another member (non-owner, group room) still cannot
    // create/reset over the existing group.
    await rejects(mls.createGroup("B", { room }), "unavailable");
  });

test("AI5 addMember retry returns room, no second revision bump",
  async (t) => {
    const { db, A, C, room, resolve, q } = await fixture(t);
    const rel = relationships(db, resolve, () => Date.now());
    const added = await rel.addMember("A", { room, member: C, rev: 5 });
    assert.equal(added.rev, 6);
    assert.ok(added.members.includes(C));
    // Pre-fix: original rev -> roster_changed, fresh rev ->
    // room_conflict; the owner could not confirm success.
    for (const rev of [5, 6]) {
      const retry = await rel.addMember("A", { room, member: C, rev });
      assert.equal(retry.rev, 6);
      assert.deepEqual(retry.members, added.members);
    }
    assert.equal((await q(
      "SELECT revision FROM orbit_rooms WHERE id=$1", [room]))[0].revision,
      6);
    // Non-owner still cannot add (or replay-add) anyone.
    await rejects(rel.addMember("B", { room, member: A, rev: 6 }),
      "unavailable");
    // Genuinely new add with stale rev still roster_changed:
    // remove C first via SQL, then stale-rev add must fail.
    await q("UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
      [room, C]);
    await rejects(rel.addMember("A", { room, member: C, rev: 5 }),
      "roster_changed");
  });

test("AI6 cleanup reaps closed-room prefs/saved/read cursors",
  async (t) => {
    const { db, A, dA, room, q } = await fixture(t);
    const T = Date.now();
    const seedRoom = async (closedDaysAgo) => {
      const id = uuid(), ev = uuid();
      await db.transaction(async (c) => {
        await c.query(
          `INSERT INTO orbit_rooms(id,kind,owner,revision,closed,closed_at,last_seq)
           VALUES($1,'group',$2,1,$3,$4,1)`,
          [id, A, closedDaysAgo !== null,
           closedDaysAgo === null ? null
             : new Date(T - closedDaysAgo * 86400000)]);
        await c.query(
          "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [id, A]);
        await c.query(
          `INSERT INTO orbit_events(room_id,seq,id,sender,device_id,client_id,revision,envelope,kind)
           VALUES($1,1,$2,$3,$4,$5,1,'AAAA','message')`,
          [id, ev, A, dA, uuid()]);
        await c.query(
          "INSERT INTO orbit_chat_prefs(account_id,room_id,pinned) VALUES($1,$2,true)",
          [A, id]);
        await c.query(
          "INSERT INTO orbit_saved_messages(account_id,room_id,event_id) VALUES($1,$2,$3)",
          [A, id, ev]);
        await c.query(
          "INSERT INTO orbit_private_reads(room_id,account_id,through) VALUES($1,$2,1)",
          [id, A]);
        await c.query(
          "INSERT INTO orbit_receipts(room_id,account_id,through) VALUES($1,$2,1)",
          [id, A]);
      });
      return id;
    };
    const ancient = await seedRoom(200);
    const recent = await seedRoom(10);
    const open = await seedRoom(null);
    const counts = await databaseCleanup(db, () => T).runOnce();
    // Pre-fix: all four ancient rows survived every tick.
    assert.equal(counts.closedRoomPrefs, 4);
    const left = async (id) => (await q(
      `SELECT (SELECT count(*)::int FROM orbit_chat_prefs WHERE room_id=$1) p,
              (SELECT count(*)::int FROM orbit_saved_messages WHERE room_id=$1) s,
              (SELECT count(*)::int FROM orbit_private_reads WHERE room_id=$1) pr,
              (SELECT count(*)::int FROM orbit_receipts WHERE room_id=$1) r`,
      [id]))[0];
    assert.deepEqual(await left(ancient), { p: 0, s: 0, pr: 0, r: 0 });
    assert.deepEqual(await left(recent), { p: 1, s: 1, pr: 1, r: 1 });
    assert.deepEqual(await left(open), { p: 1, s: 1, pr: 1, r: 1 });
    assert.ok(room); // fixture room untouched by construction
  });
