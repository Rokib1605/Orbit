// B29-B adversarial AY1-AY6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { randomUUID as uuid } from "node:crypto";
import { meetups } from "../meetups.mjs";
import { relationships } from "../relationships.mjs";
import { chatControls } from "../chat-controls.mjs";
import { sessions } from "../sessions.mjs";
import { reminderWorker } from "../reminders.mjs";
import { createNetworkServer } from "../http.mjs";
import { testDatabase } from "./database-fixture.mjs";

const seedRoom = async (db, { owner, members, revision = 1 }) => {
  const room = uuid();
  await db.transaction(async (c) => {
    for (const id of new Set([owner, ...members])) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await c.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [uuid(), id]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,$3)",
      [room, owner, revision]);
    for (const id of members)
      await c.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  return room;
};

test("AY1 meetup replay/cancel views carry real going/myRsvp, not 0/null", async (t) => {
  // list() computes going/myRsvp with subqueries, but the
  // create-replay and cancel paths return view(meetupRow) where
  // those columns do not exist, so view() defaults fabricated
  // going:0 / myRsvp:null even with stored RSVPs -- a client
  // trusting the cancel/replay response wipes its attendee UI.
  const db = await testDatabase(t);
  const a = uuid(), b = uuid();
  const room = await seedRoom(db, { owner: a, members: [a, b] });
  let principal = { accountId: a, deviceId: uuid() };
  const svc = meetups(db, async () => principal);
  const clientId = uuid();
  const startsAt = new Date(Date.now() + 86400_000).toISOString();
  const created = await svc.create("x", { room, clientId, title: "Adda",
    startsAt });
  assert.equal(created.going, 0);
  principal = { accountId: b, deviceId: uuid() };
  await svc.rsvp("x", { id: created.id, going: true });
  principal = { accountId: a, deviceId: uuid() };
  await svc.rsvp("x", { id: created.id, going: true });
  const replay = await svc.create("x", { room, clientId, title: "Adda",
    startsAt });
  assert.equal(replay.going, 2, "replay view must count stored RSVPs");
  assert.equal(replay.myRsvp, true);
  const cancelled = await svc.cancel("x", { id: created.id });
  assert.equal(cancelled.going, 2, "cancel view must count stored RSVPs");
  assert.equal(cancelled.myRsvp, true);
});

test("AY2 relationship desired-state replays refuse bogus revs", async (t) => {
  // addMember's already-active replay returned the room for ANY
  // rev (999 included) and transferOwner's already-owned replay
  // accepted rev 0/negative, although every other replay path
  // (delivery B-F1, transfer future-rev AP1) treats a rev the
  // client could never have seen as a protocol error, not a
  // retry -- masking client state corruption as success.
  const db = await testDatabase(t);
  const a = uuid(), b = uuid();
  const room = await seedRoom(db, { owner: a, members: [a, b] });
  let principal = { accountId: a, deviceId: uuid() };
  const svc = relationships(db, async () => principal);
  await assert.rejects(
    svc.addMember("x", { room, member: b, rev: 999 }),
    (e) => e.code === "roster_changed");
  // Sane replay still returns the room unchanged.
  assert.equal(
    (await svc.addMember("x", { room, member: b, rev: 1 })).room, room);
  await db.transaction((c) => c.query(
    "UPDATE orbit_rooms SET owner=$1,revision=2 WHERE id=$2", [b, room]));
  await assert.rejects(
    svc.transferOwner("x", { room, member: b, rev: 0 }),
    (e) => e.code === "roster_changed");
  assert.equal(
    (await svc.transferOwner("x", { room, member: b, rev: 1 })).owner, b);
});

test("AY3 a fresh default chat-pref set creates no row or version bump", async (t) => {
  // AH6 made a no-op set an idempotent replay, but only when a
  // row already existed: a first set equal to the implicit
  // defaults (pinned:false) inserted a row at version 1, so the
  // next device's first real change carrying expectedVersion 0
  // failed id_conflict although nothing had ever changed.
  const db = await testDatabase(t);
  const a = uuid();
  const room = await seedRoom(db, { owner: a, members: [a] });
  const svc = chatControls(db, async () => ({ accountId: a }));
  const noop = await svc.set("x",
    { room, pinned: false, expectedVersion: 0 });
  assert.equal(noop.version, 0);
  assert.equal(noop.pinned, false);
  assert.deepEqual(await svc.list("x"), []);
  const real = await svc.set("x",
    { room, pinned: true, expectedVersion: 0 });
  assert.equal(real.version, 1);
  assert.equal(real.pinned, true);
});

test("AY4 device rename bounds raw label length, not only trimmed", async () => {
  // AV6 bounded meetup text raw length; renameDevice only
  // bounded the trimmed label, so a megabyte of padding around
  // one character passed validation (regex + spread scan over
  // the whole string) on every rename call.
  const s = sessions({
    transaction: async () => { throw new Error("db reached"); },
  });
  await assert.rejects(
    s.renameDevice("x", uuid(), " ".repeat(100_000) + "x"),
    (e) => e.code === "invalid_request");
});

test("AY5 reminder enqueue refuses a stale-revision plan", async (t) => {
  // enqueue() validated the meetup exists/uncancelled/startsAt
  // for uuid plans but never the revision: a plan minted under
  // an old roster revision inserted jobs validateReminderJob
  // can only skip at dispatch, while planned/inserted reported
  // success. syncMeetupReminders already refuses retired
  // revisions; enqueue must match.
  const db = await testDatabase(t);
  const a = uuid();
  const room = await seedRoom(db, { owner: a, members: [a], revision: 2 });
  const meetup = uuid();
  const now = Date.now();
  const startsAt = now + 35 * 60000;
  await db.transaction(async (c) => {
    await c.query(
      `INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,revision)
       VALUES($1,$2,$3,$4,2)`, [meetup, room, new Date(startsAt), a]);
    await c.query(
      "INSERT INTO orbit_meetup_rsvps(meetup_id,account_id,going) VALUES($1,$2,true)",
      [meetup, a]);
  });
  const worker = reminderWorker(db, () => now);
  const attendees = [{ accountId: a, going: true, muted: false }];
  assert.deepEqual(
    await worker.enqueue({ id: meetup, revision: 1, startsAt,
      confirmed: true, cancelled: false }, attendees),
    { planned: 0, inserted: 0 });
  assert.deepEqual(
    await worker.enqueue({ id: meetup, revision: 2, startsAt,
      confirmed: true, cancelled: false }, attendees),
    { planned: 2, inserted: 2 });
});

test("AY6 http close drains in-flight work but not idle sockets", async () => {
  // close() was bare server.close(): a socket that never
  // finished its headers (slow drip) held shutdown until the
  // 10s headersTimeout, so SIGTERM handling in server.mjs
  // could not close the database or exit promptly behind one
  // idle connection. In-flight handlers must still drain.
  let releaseReady;
  const readyGate = new Promise((r) => { releaseReady = r; });
  const app = createNetworkServer(
    { relationships: {}, delivery: {} },
    { flags: { opEnabled: () => false },
      readiness: async () => { await readyGate; return { ready: true }; } });
  const addr = await app.listen();
  const sockets = [];
  try {
  const idle = net.connect(addr.port, "127.0.0.1");
  sockets.push(idle);
  idle.on("error", () => {});
  await new Promise((r) => idle.once("connect", r));
  idle.write(`POST /v1/rpc HTTP/1.1\r\nHost: 127.0.0.1:${addr.port}\r\n`);
  const inflight = net.connect(addr.port, "127.0.0.1");
  sockets.push(inflight);
  inflight.on("error", () => {});
  await new Promise((r) => inflight.once("connect", r));
  let response = "";
  inflight.on("data", (chunk) => { response += chunk; });
  inflight.write(
    `GET /readyz HTTP/1.1\r\nHost: 127.0.0.1:${addr.port}\r\n\r\n`);
  // Let the handler start and park on the readiness gate.
  await new Promise((r) => setTimeout(r, 100));
  let closed = false;
  const closing = app.close().then(() => { closed = true; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(closed, false, "close must drain the in-flight request");
  releaseReady();
  await Promise.race([closing,
    new Promise((_, reject) => setTimeout(
      () => reject(new Error("close hung on the idle socket")), 3000))]);
  await Promise.race([
    new Promise((r) => inflight.once("close", r)),
    new Promise((r) => setTimeout(r, 1000))]);
  assert.match(response, /200/);
  } finally {
    for (const s of sockets) s.destroy();
    app.server.closeAllConnections?.();
  }
});
