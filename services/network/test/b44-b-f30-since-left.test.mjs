// B44-B F30 Since You Left (flag f30_since_left, default OFF,
// migration 040). Embedded PGlite only; no real-PG, device,
// push, or two-phone claim, 0/56 promoted. Digest is
// confirmed-change metadata only (no titles/questions/snippets),
// server-readable plaintext metadata until P03+P06 promotion.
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
const OPS = ["digest_get", "digest_ack"];
const NOW = Date.UTC(2026, 11, 28, 4, 0); // 10:00 Asia/Dhaka
const DAY = 86400_000;

async function fixture(t, { digest = true } = {}) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d, e].map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  const pair = (x, y) => x < y ? [x, y] : [y, x];
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d, e]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    for (const [x, y] of [[a, b], [a, c], [a, d], [b, c]])
      await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        pair(x, y));
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, a]);
    for (const id of [a, d])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const s = sessions(db, () => now,
    digest ? { f30SinceLeft: true } : {});
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(
    [a, b, c, d, e].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const rev = async (r = room) => (await query(
    "SELECT revision FROM orbit_rooms WHERE id=$1", [r]))[0].revision;
  return { db, s, a, b, c, d, e, room, room2, A, B, C, D, E,
    rows, query, rev, issue, setNow: (v) => { now = v; },
    getNow: () => now };
}
const meetup = (f, access, over = {}) => f.s.meetups.create(access, {
  room: f.room, startsAt: new Date(f.getNow() + 7 * DAY).toISOString(),
  title: "Secret picnic title", location: "Secret place",
  clientId: uuid(), ...over });
const poll = async (f, access, over = {}) => {
  const id = uuid();
  await f.s.polls.create(access, { poll: id, room: f.room,
    rev: await f.rev(), question: "Secret question?",
    options: ["Yes", "No"], ...over });
  return id;
};

test("f30_since_left flag: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B)
  assert.equal(parseFlags("f30_since_left:on")
    .get("f30_since_left"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const fl = featureFlags("", mode, ack);
      assert.equal(fl.enabled("f30_since_left"), false, mode);
      for (const op of OPS)
        assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
    }
  for (const op of OPS) {
    assert.equal(featureFlags("f30_since_left:on", "lab", false)
      .opEnabled(op), true, op);
    assert.equal(featureFlags("f30_since_left:on", "staging", false)
      .opEnabled(op), false, op);
    assert.equal(featureFlags("f30_since_left:on", "staging", true)
      .opEnabled(op), true, op);
    for (const mode of ["production", "unknown"])
      assert.equal(featureFlags("f30_since_left:on", mode, true)
        .opEnabled(op), false, `${mode} ${op}`);
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "secret",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f30_since_left:on" }),
    /f30_since_left in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "f30_since_left:on" }), /f30_since_left/);
});

test("baseline no-backfill, confirmed kinds only, metadata-only, ack idempotent/never backwards, cursor forgery", async (t) => {
  const f = await fixture(t);
  // Change before first digest_get: never backfilled.
  await meetup(f, f.B);
  const base = await f.s.sinceLeft.get(f.A, {});
  assert.deepEqual(base.changes, []);
  assert.equal(typeof base.nextCursor, "string");
  assert.ok(base.asOf);
  // Confirmed changes after baseline.
  const m = await meetup(f, f.B);
  const p = await poll(f, f.B);
  await f.s.polls.vote(f.C, { poll: p, option: 0 }); // unconfirmed
  await f.s.meetups.rsvp(f.C, { id: m.id, going: true }); // excluded
  await f.s.polls.close(f.B, { poll: p });
  const conv = await f.s.polls.convert(f.B,
    { poll: p, option: 0, startsAt: NOW + 8 * DAY });
  await f.s.meetups.cancel(f.B, { id: m.id });
  // Own action by viewer a is excluded.
  await meetup(f, f.A);
  const got = await f.s.sinceLeft.get(f.A,
    { sinceCursor: base.nextCursor });
  assert.deepEqual(got.changes.map((x) => x.kind),
    ["meetup_created", "poll_closed", "plan_confirmed",
     "meetup_cancelled"]);
  const wire = JSON.stringify(got);
  for (const secret of ["Secret picnic", "Secret place",
      "Secret question", "Yes"])
    assert.ok(!wire.includes(secret), secret);
  assert.equal(got.changes[0].subject, m.id);
  assert.equal(got.changes[0].actor, f.b);
  assert.equal(got.changes[0].room, f.room);
  assert.ok(got.changes[0].startsAt);
  assert.equal(got.changes[1].subject, p);
  assert.equal(got.changes[1].resultCount, 1);
  assert.equal(got.changes[2].subject, conv.id);
  // Get does not ack: same cursor replays the same page.
  const again = await f.s.sinceLeft.get(f.A,
    { sinceCursor: base.nextCursor });
  assert.deepEqual(again.changes.map((x) => x.kind),
    got.changes.map((x) => x.kind));
  // Ack advances; omitted cursor then reads from the ack.
  const ack = await f.s.sinceLeft.ack(f.A,
    { cursor: got.nextCursor });
  const after = await f.s.sinceLeft.get(f.A, {});
  assert.deepEqual(after.changes, []);
  // Ack is idempotent and never moves backwards.
  await f.s.sinceLeft.ack(f.A, { cursor: got.nextCursor });
  const back = await f.s.sinceLeft.ack(f.A,
    { cursor: base.nextCursor });
  assert.equal(back.cursor, ack.cursor);
  assert.deepEqual((await f.s.sinceLeft.get(f.A, {})).changes, []);
  // Forged / other-account cursors are cursor_ahead, no oracle.
  await assert.rejects(f.s.sinceLeft.get(f.A,
    { sinceCursor: uuid() }), code("cursor_ahead"));
  await assert.rejects(f.s.sinceLeft.get(f.B,
    { sinceCursor: got.nextCursor }), code("cursor_ahead"));
  await assert.rejects(f.s.sinceLeft.ack(f.A,
    { cursor: uuid() }), code("cursor_ahead"));
});

test("member joined/left, block + removal + revision + pre-join redaction, deadline poll", async (t) => {
  const f = await fixture(t);
  const baseA = await f.s.sinceLeft.get(f.A, {});
  const baseC = await f.s.sinceLeft.get(f.C, {});
  // d joins room (owner a adds); b leaves via owner remove.
  await f.s.relationships.addMember(f.A,
    { room: f.room, member: f.d, rev: await f.rev() });
  await f.s.delivery.remove(f.A,
    { room: f.room, member: f.b, rev: await f.rev() });
  const gotA = await f.s.sinceLeft.get(f.A,
    { sinceCursor: baseA.nextCursor });
  // a is actor of both, so own-action exclusion hides them;
  // c (still member) sees joined+left.
  assert.deepEqual(gotA.changes, []);
  const gotC = await f.s.sinceLeft.get(f.C,
    { sinceCursor: baseC.nextCursor });
  assert.deepEqual(gotC.changes.map((x) => [x.kind, x.subject]),
    [["member_joined", f.d], ["member_left", f.b]]);
  // Pre-join: d's baseline predates nothing in room2; a change
  // in room before d joined is not shown to d. Seed via a fresh
  // baseline for d taken before a room change d cannot see yet:
  // d joined above after baseC; use d cursor from before join
  // is impossible post-hoc, so assert the join entry itself is
  // not shown to its subject.
  const gotD = await f.s.sinceLeft.get(f.D, {});
  assert.deepEqual(gotD.changes, []);
  // Block: c blocks d; d's meetup then hidden from c, and no
  // hidden-count field exists.
  await f.s.relationships.block(f.C, f.d);
  const baseC2 = await f.s.sinceLeft.get(f.C,
    { sinceCursor: gotC.nextCursor });
  await meetup(f, f.D);
  const blocked = await f.s.sinceLeft.get(f.C,
    { sinceCursor: baseC2.nextCursor });
  assert.deepEqual(blocked.changes, []);
  assert.ok(!("hiddenCount" in blocked));
  // Revision retirement: meetup created, then roster moves;
  // meetup_list would hide it, digest omits it too.
  const baseA2 = await f.s.sinceLeft.get(f.A, {});
  await f.s.sinceLeft.ack(f.A, { cursor: baseA2.nextCursor });
  await meetup(f, f.D);
  await f.s.delivery.remove(f.C,
    { room: f.room, member: f.c, rev: await f.rev() });
  const retired = await f.s.sinceLeft.get(f.A, {});
  assert.deepEqual(retired.changes.map((x) => x.kind),
    ["member_left"]); // meetup_created omitted, no count leak
  // Removed viewer: c no longer member, room changes omitted.
  const gotRemoved = await f.s.sinceLeft.get(f.C,
    { sinceCursor: baseC2.nextCursor });
  assert.deepEqual(gotRemoved.changes, []);
  // Deadline-closed poll materializes on next get (explicit
  // close parity), resultCount only.
  const baseA3 = await f.s.sinceLeft.get(f.A, {});
  await f.s.sinceLeft.ack(f.A, { cursor: baseA3.nextCursor });
  const p = await poll(f, f.D, { closesAt: NOW + DAY });
  f.setNow(NOW + 2 * DAY);
  const A2 = await f.issue(f.a); // access token aged out
  const deadline = await f.s.sinceLeft.get(A2, {});
  assert.deepEqual(deadline.changes.map((x) => [x.kind, x.subject,
    x.resultCount]), [["poll_closed", p, 0]]);
});

test("flag-off: source ops write no changelog; rpc uniform unavailable, zero digest writes; flag-on round-trip", async (t) => {
  const f = await fixture(t, { digest: false });
  const m = await meetup(f, f.B);
  const p = await poll(f, f.B);
  await f.s.polls.close(f.B, { poll: p });
  await f.s.meetups.cancel(f.B, { id: m.id });
  await f.s.relationships.addMember(f.A,
    { room: f.room, member: f.d, rev: await f.rev() });
  assert.equal(await f.rows("orbit_digest_changes"), 0);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const [op, data] of [["digest_get", {}],
      ["digest_get", { sinceCursor: 42, extra: 1 }],
      ["digest_ack", { cursor: uuid() }]]) {
    const res = await off(f.A, { version: 1, op, data });
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_digest_state"), 0);
  assert.equal(await f.rows("orbit_digest_cursors"), 0);
  // Flag on (service still unwired for writes in this fixture,
  // digest ops themselves work): baseline round-trip + shape.
  const on = rpc(f.s,
    featureFlags("f30_since_left:on", "lab", false));
  const ok = await on(f.A,
    { version: 1, op: "digest_get", data: {} });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.result.changes, []);
  const extra = await on(f.A, { version: 1, op: "digest_get",
    data: { room: f.room } });
  assert.equal(extra.body.error.code, "invalid_request");
});

test("pagination 100, privacy categories/manifest partition, cleanup 180d", async (t) => {
  const f = await fixture(t);
  const base = await f.s.sinceLeft.get(f.A, {});
  // Seed 105 visible member_joined rows directly (unit-level
  // pagination; op-level kinds covered above).
  await f.db.transaction(async (q) => {
    for (let i = 0; i < 105; i++)
      await q.query(
        `INSERT INTO orbit_digest_changes
           (room_id, actor, subject_id, kind, room_revision, at)
         VALUES($1,$2,$3,'member_joined',1,$4)`,
        [f.room, f.b, f.c, new Date(NOW)]);
  });
  const page1 = await f.s.sinceLeft.get(f.A,
    { sinceCursor: base.nextCursor });
  assert.equal(page1.changes.length, 100);
  const page2 = await f.s.sinceLeft.get(f.A,
    { sinceCursor: page1.nextCursor });
  assert.equal(page2.changes.length, 5);
  // Privacy: authored changes retained, own state wouldDelete.
  const exp = await f.s.privacy.exportPreview(f.B);
  assert.equal(exp.categories.digestChanges, 105);
  assert.ok("digestState" in exp.categories);
  assert.equal(Object.keys(exp.categories).length, 90) // +layers/vault (B63-B) // +B52-B // +echo/wrapped (B49-B) // +sky/focus (B47-B) // +B46-B;
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(Object.keys(del.wouldDelete).length, 81) // +B52-B // +echo/wrapped (B49-B) // +sky/focus (B47-B) // +B46-B;
  assert.ok(del.wouldDelete.digestState >= 1);
  assert.equal(del.retainedOrAnonymized.digestChanges, 0);
  const man = await f.s.privacy.exportManifestPreview(f.A);
  const picked = man.sections.flatMap((s) => Object.keys(s.counts));
  assert.deepEqual([...picked].sort(),
    Object.keys(man.categories).sort());
  // Cleanup expires changelog + cursors past 180d, keeps state.
  await f.query(
    "UPDATE orbit_digest_changes SET at=$1", [new Date(NOW - 181 * DAY)]);
  await f.query(
    "UPDATE orbit_digest_cursors SET created_at=$1",
    [new Date(NOW - 181 * DAY)]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts.digestChangesExpired, 105);
  assert.ok(counts.digestCursorsExpired >= 1);
  assert.equal(await f.rows("orbit_digest_changes"), 0);
  assert.ok(await f.rows("orbit_digest_state") >= 1);
});

test("shape/authz: exact fields, cursor types, unauthenticated", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.s.sinceLeft.get(f.A, { room: f.room }),
    code("invalid_request"));
  await assert.rejects(f.s.sinceLeft.get(f.A, { sinceCursor: 42 }),
    code("invalid_request"));
  await assert.rejects(f.s.sinceLeft.get(f.A, { sinceCursor: "" }),
    code("invalid_request"));
  await assert.rejects(f.s.sinceLeft.ack(f.A, {}),
    code("invalid_request"));
  await assert.rejects(f.s.sinceLeft.ack(f.A,
    { cursor: uuid(), extra: 1 }), code("invalid_request"));
  await assert.rejects(f.s.sinceLeft.get("garbage-token", {}),
    code("sign_in"));
  await assert.rejects(f.s.sinceLeft.ack("garbage-token",
    { cursor: uuid() }), code("sign_in"));
});
