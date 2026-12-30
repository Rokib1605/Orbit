// B47-A adversarial on B46 union304 (F10 universe / F36 home
// circle, the B46-B surfaces). Embedded PGlite only; flags/gates
// off by default, 0/56 production-promoted, no production claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const code = (c) => (e) => e.code === c;
// 2026-12-28 10:00 Asia/Dhaka.
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;
const pair = (x, y) => [x, y].sort();

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d, e].map((id) => [id, uuid()]));
  const room = uuid();
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d, e]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    for (const [x, y] of [[a, b], [a, c], [b, c], [a, d]])
      await q.query("INSERT INTO orbit_friends VALUES($1,$2)",
        pair(x, y));
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, () => NOW);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(
    [a, b, c, d, e].map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, e, room, A, B, C, D, E, query };
}
const consent = (f, access, over = {}) =>
  f.s.universe.consentSet(access, { source: "node",
    scope: "friends", clientId: uuid(), ...over });
const roomNode = async (f, access) =>
  (await f.s.universe.view(access)).nodes
    .find((n) => n.kind === "room" && n.id === f.room);
async function circleWithB(f) {
  const { circle } = await f.s.homeCircle.create(f.A,
    { label: "Home", clientId: uuid() });
  await f.s.homeCircle.invite(f.A, { id: circle.id, to: f.b });
  await f.s.homeCircle.respond(f.B, { id: circle.id, accept: true });
  return circle;
}

test("BA47-1 meetup rooms-scope consent stops covering once creator leaves the listed room", async (t) => {
  const f = await fixture(t);
  const soon = await f.s.meetups.create(f.B, { room: f.room,
    startsAt: new Date(NOW + DAY).toISOString(), title: "Soon",
    location: "Park", clientId: uuid() });
  const later = await f.s.meetups.create(f.C, { room: f.room,
    startsAt: new Date(NOW + 2 * DAY).toISOString(), title: "Later",
    location: "Park", clientId: uuid() });
  await consent(f, f.B, { source: "meetup", scope: "rooms",
    rooms: [f.room] });
  await consent(f, f.C, { source: "meetup", scope: "friends" });
  assert.equal((await roomNode(f, f.A)).meetup.id,
    soon.id ?? soon.meetup?.id);
  // Creator leaves the only consented room: rooms-scope coverage
  // requires a shared active room (friend-node parity), so the
  // departed creator's meetup must stop showing and must not
  // shadow the later eligible one.
  await f.query(`UPDATE orbit_members SET active=false
    WHERE room_id=$1 AND account_id=$2`, [f.room, f.b]);
  const node = await roomNode(f, f.A);
  assert.equal(node.meetup?.id, later.id ?? later.meetup?.id);
});

test("BA47-2 appearance set for a blocked friend collapses to unavailable", async (t) => {
  const f = await fixture(t);
  // B blocked A: A probing appearance_set must not learn the
  // friendship still exists (non-friend parity), either direction.
  await f.query("INSERT INTO orbit_blocks VALUES($1,$2)", [f.b, f.a]);
  await assert.rejects(f.s.universe.appearanceSet(f.A,
    { kind: "friend", target: f.b, appearance: "mint" }),
    code("unavailable"));
  await assert.rejects(f.s.universe.appearanceSet(f.A,
    { kind: "friend", target: f.e, appearance: "mint" }),
    code("unavailable"));
  assert.equal((await f.s.universe.appearanceList(f.A))
    .appearances.length, 0);
});

test("BA47-3 circle invite does not survive unfriending before accept", async (t) => {
  const f = await fixture(t);
  const { circle } = await f.s.homeCircle.create(f.A,
    { label: "Home", clientId: uuid() });
  await f.s.homeCircle.invite(f.A, { id: circle.id, to: f.b });
  const [x, y] = pair(f.a, f.b);
  await f.query("DELETE FROM orbit_friends WHERE a=$1 AND b=$2",
    [x, y]);
  // Friends-only is re-checked at re-invite and at accept, not
  // only when the invite was first issued.
  await assert.rejects(f.s.homeCircle.invite(f.A,
    { id: circle.id, to: f.b }), code("unavailable"));
  await assert.rejects(f.s.homeCircle.respond(f.B,
    { id: circle.id, accept: true }), code("unavailable"));
  // Declining a stale invite still works and clears their list.
  const declined = await f.s.homeCircle.respond(f.B,
    { id: circle.id, accept: false });
  assert.equal(declined.state, "declined");
});

test("BA47-4 future-dated check-in does not count as today", async (t) => {
  const f = await fixture(t);
  const circle = await circleWithB(f);
  await f.query(`INSERT INTO orbit_circle_checkins
    (id,circle_id,account_id,client_id,status,at)
    VALUES($1,$2,$3,$4,'ok',$5),($6,$2,$3,$7,'busy',$8)`,
    [uuid(), circle.id, f.b, uuid(), new Date(NOW - 3600_000),
     uuid(), uuid(), new Date(NOW + DAY)]);
  const view = await f.s.homeCircle.view(f.A, { id: circle.id });
  const row = view.members.find((m) => m.id === f.b);
  assert.equal(row.checkedInToday, true);
  assert.equal(row.status, "ok"); // not tomorrow's future row
});

test("BA47-5 consent no-op set still records its clientId", async (t) => {
  const f = await fixture(t);
  // Explicit none with no prior row is a no-op shape, but its
  // clientId is spent: reusing it for a different shape conflicts.
  const cid = uuid();
  await consent(f, f.B, { scope: "none", clientId: cid });
  await assert.rejects(consent(f, f.B,
    { scope: "friends", clientId: cid }), code("id_conflict"));
  // Same-shape set under a fresh clientId likewise spends it.
  await consent(f, f.B, { scope: "friends" });
  const cid2 = uuid();
  const noop = await consent(f, f.B,
    { scope: "friends", clientId: cid2 });
  assert.equal(noop.duplicate, false);
  await assert.rejects(consent(f, f.B,
    { scope: "none", clientId: cid2 }), code("id_conflict"));
  // Exact replay of the recorded clientId still duplicates.
  const replay = await consent(f, f.B,
    { scope: "friends", clientId: cid2 });
  assert.equal(replay.duplicate, true);
});

test("BA47-6 circle list memberCount does not leak hidden members to non-owners", async (t) => {
  const f = await fixture(t);
  const circle = await circleWithB(f); // A owner + B active
  await f.s.homeCircle.invite(f.A, { id: circle.id, to: f.c });
  await f.s.homeCircle.respond(f.C, { id: circle.id, accept: true });
  await f.s.homeCircle.pause(f.C, { id: circle.id, paused: true });
  await f.s.homeCircle.invite(f.A, { id: circle.id, to: f.d });
  // B's view hides paused C and invited D; the list count must
  // not reveal how many hidden members exist.
  const bList = await f.s.homeCircle.list(f.B);
  assert.equal(bList.circles[0].memberCount, 2);
  // Owner manages memberships and still sees the full count.
  const aList = await f.s.homeCircle.list(f.A);
  assert.equal(aList.circles[0].memberCount, 4);
});
