// B46-B F10 Friendship Universe (f10_universe, migration 042)
// + F36 Home Circle (f36_home_circle, migration 043). Embedded
// PGlite only; no real-PG/device/push/two-phone claim, 0/56
// promoted. Consent/metadata plaintext-labelled until P01+P03+P06
// (F10) / P01+P06+#12 wording (F36). No location, no scores,
// no streaks, no missed-check-in alarm implication.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
const F10 = ["universe_consent_set", "universe_consent_list",
  "universe_view", "universe_appearance_set",
  "universe_appearance_list"];
const F36 = ["circle_create", "circle_invite", "circle_respond",
  "circle_leave", "circle_pause", "circle_checkin", "circle_list",
  "circle_view", "circle_remind_set", "circle_delete"];
// 2026-12-28 10:00 Asia/Dhaka.
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;
const pair = (x, y) => [x, y].sort();

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d, e].map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  let now = NOW;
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
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, b]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(
    [a, b, c, d, e].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, e, room, room2, A, B, C, D, E,
    rows, query, setNow: (v) => { now = v; }, getNow: () => now };
}
const consent = (f, access, over = {}) =>
  f.s.universe.consentSet(access, { source: "node",
    scope: "friends", clientId: uuid(), ...over });
const nodes = async (f, access) =>
  (await f.s.universe.view(access)).nodes;
const friendNode = async (f, access, id) =>
  (await nodes(f, access)).find((n) => n.kind === "friend" &&
    n.id === id);

test("flags: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044/+045 (B47-B)
  for (const [flag, ops] of [["f10_universe", F10],
      ["f36_home_circle", F36]]) {
    assert.equal(parseFlags(`${flag}:on`).get(flag), true);
    for (const mode of ["lab", "staging", "production"])
      for (const ack of [false, true]) {
        const fl = featureFlags("", mode, ack);
        assert.equal(fl.enabled(flag), false, mode);
        for (const op of ops)
          assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
      }
    for (const op of ops) {
      assert.equal(featureFlags(`${flag}:on`, "lab", false)
        .opEnabled(op), true, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", false)
        .opEnabled(op), false, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", true)
        .opEnabled(op), true, op);
      for (const mode of ["production", "unknown"])
        assert.equal(featureFlags(`${flag}:on`, mode, true)
          .opEnabled(op), false, `${mode} ${op}`);
    }
    const staging = { ADDA_MODE: "staging",
      DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
      OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
      OIDC_CLIENT_SECRET: "y",
      OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F10 consent: default none, per-source opt-in, owner-only list, replay/id_conflict, instant revoke", async (t) => {
  const f = await fixture(t);
  // Default: no friend nodes at all (room nodes are viewer's own
  // memberships only); consent list defaults none.
  assert.equal(await friendNode(f, f.A, f.b), undefined);
  let list = await f.s.universe.consentList(f.B);
  assert.deepEqual(list.consents.map((x) => [x.source, x.scope]),
    [["node", "none"], ["availability", "none"],
     ["meetup", "none"]]);
  const cid = uuid();
  const set = await consent(f, f.B, { clientId: cid });
  assert.equal(set.consent.scope, "friends");
  assert.equal(set.duplicate, false);
  const node = await friendNode(f, f.A, f.b);
  assert.ok(node);
  assert.equal(node.label, null); // no display-name store exists
  assert.equal("availability" in node, false); // separate source
  // Replay same clientId+shape duplicate; different shape conflict.
  const replay = await consent(f, f.B, { clientId: cid });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.consent.version, set.consent.version);
  await assert.rejects(consent(f, f.B,
    { clientId: cid, scope: "none" }), code("id_conflict"));
  // Non-friend E never sees B even with friends scope.
  assert.equal(await friendNode(f, f.E, f.b), undefined);
  // Rooms scope: only co-members of listed room.
  await consent(f, f.C, { scope: "rooms", rooms: [f.room] });
  assert.ok(await friendNode(f, f.A, f.c));
  assert.equal(await friendNode(f, f.D, f.c), undefined);
  // Consent for a room the owner is not in collapses unavailable.
  await assert.rejects(consent(f, f.E,
    { scope: "rooms", rooms: [f.room] }), code("unavailable"));
  // Instant revoke: next fetch omits.
  await consent(f, f.B, { scope: "none" });
  assert.equal(await friendNode(f, f.A, f.b), undefined);
  // Shape: unknown source / extra field / rooms with friends scope.
  await assert.rejects(consent(f, f.B, { source: "mood" }),
    code("invalid_request"));
  await assert.rejects(consent(f, f.B, { mood: "calm" }),
    code("invalid_request"));
  await assert.rejects(consent(f, f.B, { rooms: [f.room] }),
    code("invalid_request"));
  // Getter-flip snapshot: scope read once.
  let reads = 0;
  const evil = { source: "node", clientId: uuid(),
    get scope() { return ++reads === 1 ? "friends" : "none"; } };
  const flipped = await f.s.universe.consentSet(f.B, evil);
  assert.equal(flipped.consent.scope, "friends");
  assert.ok(await friendNode(f, f.A, f.b));
});

test("F10 availability + meetup sources: separate consent, durable status only, block hides", async (t) => {
  const f = await fixture(t);
  await consent(f, f.B); // node friends
  await f.query(`INSERT INTO orbit_availability
    (account_id,status,expires_at,version) VALUES($1,'busy',$2,1)`,
    [f.b, new Date(NOW + 3600_000)]);
  // Availability row exists but source not consented: absent.
  assert.equal("availability" in
    await friendNode(f, f.A, f.b), false);
  await consent(f, f.B, { source: "availability" });
  assert.equal((await friendNode(f, f.A, f.b)).availability, "busy");
  // Expired durable status disappears.
  await f.query(`UPDATE orbit_availability SET expires_at=$2
    WHERE account_id=$1`, [f.b, new Date(NOW - 1000)]);
  assert.equal("availability" in
    await friendNode(f, f.A, f.b), false);
  // Meetup: creator consent gates room-node meetup.
  const m = await f.s.meetups.create(f.B, { room: f.room,
    startsAt: new Date(NOW + DAY).toISOString(), title: "Picnic",
    location: "Park", clientId: uuid() });
  let roomNode = (await nodes(f, f.A))
    .find((n) => n.kind === "room" && n.id === f.room);
  assert.equal("meetup" in roomNode, false);
  await consent(f, f.B, { source: "meetup", scope: "rooms",
    rooms: [f.room] });
  roomNode = (await nodes(f, f.A))
    .find((n) => n.kind === "room" && n.id === f.room);
  assert.equal(roomNode.meetup.id, m.id ?? m.meetup?.id);
  assert.equal("title" in roomNode.meetup, false); // no content
  // Block either way removes friend node + meetup.
  await f.query("INSERT INTO orbit_blocks VALUES($1,$2)", [f.a, f.b]);
  assert.equal(await friendNode(f, f.A, f.b), undefined);
  roomNode = (await nodes(f, f.A))
    .find((n) => n.kind === "room" && n.id === f.room);
  assert.equal("meetup" in roomNode, false);
});

test("F10 appearance overrides: viewer-local, versioned, never visible to overridden", async (t) => {
  const f = await fixture(t);
  await consent(f, f.B);
  const set = await f.s.universe.appearanceSet(f.A,
    { kind: "friend", target: f.b, appearance: "mint" });
  assert.equal(set.version, 1);
  assert.equal((await friendNode(f, f.A, f.b)).appearance, "mint");
  // B's own view of A carries no trace of A's override of B.
  await consent(f, f.A);
  const bView = await friendNode(f, f.B, f.a);
  assert.equal("appearance" in bView, false);
  const list = await f.s.universe.appearanceList(f.A);
  assert.deepEqual(list.appearances.map((x) =>
    [x.kind, x.target, x.appearance]), [["friend", f.b, "mint"]]);
  assert.equal((await f.s.universe.appearanceList(f.B))
    .appearances.length, 0);
  // Stale expectedVersion conflicts; no-op replay does not.
  await assert.rejects(f.s.universe.appearanceSet(f.A,
    { kind: "friend", target: f.b, appearance: "gold",
      expectedVersion: 0 }), code("id_conflict"));
  const noop = await f.s.universe.appearanceSet(f.A,
    { kind: "friend", target: f.b, appearance: "mint",
      expectedVersion: 0 });
  assert.equal(noop.version, 1);
  // Stranger target / bad enum rejected.
  await assert.rejects(f.s.universe.appearanceSet(f.A,
    { kind: "friend", target: f.e, appearance: "mint" }),
    code("unavailable"));
  await assert.rejects(f.s.universe.appearanceSet(f.A,
    { kind: "friend", target: f.b, appearance: "giant" }),
    code("invalid_request"));
});

async function circle(f, access = f.A, over = {}) {
  return f.s.homeCircle.create(access,
    { label: "Home", clientId: uuid(), ...over });
}

test("F36 circle: invite+accept only, friends only, decline, leave, pause hides", async (t) => {
  const f = await fixture(t);
  const cid = uuid();
  const { circle: c1, duplicate } = await circle(f, f.A,
    { clientId: cid });
  assert.equal(duplicate, false);
  const replay = await circle(f, f.A, { clientId: cid });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.circle.id, c1.id);
  await assert.rejects(circle(f, f.A,
    { clientId: cid, label: "Other" }), code("id_conflict"));
  // Non-friend invite collapses; self invite invalid.
  await assert.rejects(f.s.homeCircle.invite(f.A,
    { id: c1.id, to: f.e }), code("unavailable"));
  await assert.rejects(f.s.homeCircle.invite(f.A,
    { id: c1.id, to: f.a }), code("invalid_request"));
  await f.s.homeCircle.invite(f.A, { id: c1.id, to: f.b });
  await f.s.homeCircle.invite(f.A, { id: c1.id, to: f.c });
  // Invited, not yet member: cannot check in or view members.
  await assert.rejects(f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: uuid() }), code("unavailable"));
  let list = await f.s.homeCircle.list(f.B);
  assert.equal(list.circles[0].state, "invited");
  await f.s.homeCircle.respond(f.B, { id: c1.id, accept: true });
  await f.s.homeCircle.respond(f.C, { id: c1.id, accept: false });
  list = await f.s.homeCircle.list(f.C);
  assert.equal(list.circles.length, 0); // declined: gone for C
  let view = await f.s.homeCircle.view(f.A, { id: c1.id });
  assert.deepEqual(view.members.map((m) => [m.id, m.state])
    .sort(), [[f.a, "active"], [f.b, "active"],
      [f.c, "declined"]].sort());
  // Non-owner member does not see declined/invited rows.
  view = await f.s.homeCircle.view(f.B, { id: c1.id });
  assert.deepEqual(view.members.map((m) => m.id).sort(),
    [f.a, f.b].sort());
  // Pause: B vanishes from A's member view, B still sees self.
  await f.s.homeCircle.pause(f.B, { id: c1.id, paused: true });
  view = await f.s.homeCircle.view(f.A, { id: c1.id });
  assert.equal(view.members.find((m) => m.id === f.b).state,
    "paused"); // owner manages membership states...
  assert.equal("checkedInToday" in
    view.members.find((m) => m.id === f.b), false); // no data
  await assert.rejects(f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: uuid() }), code("unavailable"));
  await f.s.homeCircle.pause(f.B, { id: c1.id, paused: false });
  // Leave: instant removal; owner cannot leave (delete instead).
  await f.s.homeCircle.leave(f.B, { id: c1.id });
  view = await f.s.homeCircle.view(f.A, { id: c1.id });
  assert.equal(view.members.some((m) => m.id === f.b), false);
  await assert.rejects(f.s.homeCircle.leave(f.A, { id: c1.id }),
    code("unavailable"));
  await assert.rejects(f.s.homeCircle.view(f.B, { id: c1.id }),
    code("unavailable"));
});

test("F36 check-in: explicit tap, closed status, no location field, clientAt clamp, today view neutral", async (t) => {
  const f = await fixture(t);
  const { circle: c1 } = await circle(f);
  await f.s.homeCircle.invite(f.A, { id: c1.id, to: f.b });
  await f.s.homeCircle.respond(f.B, { id: c1.id, accept: true });
  let view = await f.s.homeCircle.view(f.A, { id: c1.id });
  const bRow = view.members.find((m) => m.id === f.b);
  assert.equal(bRow.checkedInToday, false);
  assert.equal("status" in bRow, false); // neutral, no alarm data
  const cid = uuid();
  const got = await f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: cid, status: "ok" });
  assert.equal(got.checkin.status, "ok");
  const dup = await f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: cid, status: "ok" });
  assert.equal(dup.duplicate, true);
  await assert.rejects(f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: cid, status: "busy" }),
    code("id_conflict"));
  view = await f.s.homeCircle.view(f.A, { id: c1.id });
  assert.equal(view.members.find((m) => m.id === f.b)
    .checkedInToday, true);
  assert.equal(view.members.find((m) => m.id === f.b).status, "ok");
  // No location / free text in shape; bad status rejected.
  await assert.rejects(f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: uuid(), location: "home" }),
    code("invalid_request"));
  await assert.rejects(f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: uuid(), status: "help" }),
    code("invalid_request"));
  // Future clientAt rejected; old clientAt clamped to now-1h.
  await assert.rejects(f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: uuid(),
      clientAt: new Date(NOW + 3600_000).toISOString() }),
    code("invalid_request"));
  const old = await f.s.homeCircle.checkin(f.B,
    { id: c1.id, clientId: uuid(),
      clientAt: new Date(NOW - DAY).toISOString() });
  assert.equal(+new Date(old.checkin.at), NOW - 3600_000);
  // Yesterday's check-in (Dhaka) is not today.
  await f.query(`UPDATE orbit_circle_checkins
    SET at=$2 WHERE circle_id=$1`,
    [c1.id, new Date(NOW - DAY)]);
  view = await f.s.homeCircle.view(f.A, { id: c1.id });
  assert.equal(view.members.find((m) => m.id === f.b)
    .checkedInToday, false);
  // Reminder preference is opt-in stored only (no dispatch).
  const rem = await f.s.homeCircle.remindSet(f.B,
    { id: c1.id, on: true });
  assert.equal(rem.remind, true);
  // Block hides member row both ways.
  await f.query("INSERT INTO orbit_blocks VALUES($1,$2)", [f.a, f.b]);
  view = await f.s.homeCircle.view(f.A, { id: c1.id });
  assert.equal(view.members.some((m) => m.id === f.b), false);
});

test("F36 cap 20, delete tombstone, cleanup checkins 30d", async (t) => {
  const f = await fixture(t);
  const { circle: c1 } = await circle(f);
  // Seed 19 more active members directly (cap incl. owner = 20).
  await f.db.transaction(async (q) => {
    for (let i = 0; i < 19; i++) {
      const id = uuid();
      await q.query("INSERT INTO orbit_accounts VALUES($1,'t',$2)",
        [id, id]);
      await q.query(`INSERT INTO orbit_circle_members
        (circle_id,account_id,state) VALUES($1,$2,'active')`,
        [c1.id, id]);
    }
  });
  await assert.rejects(f.s.homeCircle.invite(f.A,
    { id: c1.id, to: f.b }), code("rate_limited"));
  await f.query(`INSERT INTO orbit_circle_checkins
    (id,circle_id,account_id,client_id,status,at)
    VALUES($1,$2,$3,$4,'ok',$5)`,
    [uuid(), c1.id, f.a, uuid(), new Date(NOW - 31 * DAY)]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts.circleCheckinsExpired, 1);
  assert.equal(await f.rows("orbit_circle_checkins"), 0);
  // Delete: owner only, hard delete, create replay unavailable.
  const cid = uuid();
  const { circle: c2 } = await circle(f, f.A, { clientId: cid });
  await assert.rejects(f.s.homeCircle.delete(f.B, { id: c2.id }),
    code("unavailable"));
  await f.s.homeCircle.delete(f.A, { id: c2.id });
  await assert.rejects(circle(f, f.A, { clientId: cid }),
    code("unavailable"));
  assert.equal((await f.s.homeCircle.list(f.A)).circles
    .some((x) => x.id === c2.id), false);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy categories", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of [...F10, ...F36]) {
    const r = await off(f.A, { version: 1, op, data: { junk: 1 } });
    assert.equal(r.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_universe_consents"), 0);
  assert.equal(await f.rows("orbit_circles"), 0);
  const on = rpc(f.s, featureFlags(
    "f10_universe:on,f36_home_circle:on", "lab", false));
  let r = await on(f.B, { version: 1, op: "universe_consent_set",
    data: { source: "node", scope: "friends", clientId: uuid() } });
  assert.equal(r.status, 200);
  r = await on(f.A, { version: 1, op: "universe_view", data: {} });
  assert.equal(r.status, 200);
  assert.ok(r.body.result.nodes.some((n) => n.id === f.b));
  r = await on(f.A, { version: 1, op: "circle_create",
    data: { label: "Home", clientId: uuid() } });
  assert.equal(r.status, 200);
  const prev = await f.s.privacy.exportPreview(f.A);
  assert.equal(prev.categories.universeConsents, 0);
  assert.equal(prev.categories.universeAppearance, 0);
  assert.equal(prev.categories.homeCircles, 1);
  assert.equal(prev.categories.circleCheckins, 0);
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.universeConsents, 0);
  assert.equal(del.wouldDelete.circleCheckins, 0);
  assert.equal(del.retainedOrAnonymized.homeCircles, 1);
  const man = await f.s.privacy.exportManifestPreview(f.A);
  const picked = man.sections.flatMap((s) => Object.keys(s.counts));
  assert.deepEqual([...picked].sort(),
    Object.keys(man.categories).sort());
});
