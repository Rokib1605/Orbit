// B40-B IQ-09/F14 versioned live reactions (flag
// f14_reactions, default OFF). Embedded PGlite only; no
// real-PG, device, or two-phone claim, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { REACTIONS } from "../delivery.mjs";
import { schemaVersion } from "../database.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), c = uuid();
  const da = uuid(), dbd = uuid(), dc = uuid(), room = uuid();
  await db.transaction(async (q) => {
    for (const [id, dev] of [[a, da], [b, dbd], [c, dc]]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev, id]);
    }
    await q.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await q.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db);
  const issue = async (id, dev) =>
    (await s.issue({ issuer: "test", subject: id, deviceId: dev })).access;
  const A = await issue(a, da), B = await issue(b, dbd);
  const msg = (await s.delivery.send(A,
    { room, rev: 1, clientId: uuid(), envelope: "aGVsbG8" })).event;
  const react = (access, reaction, active, extra = {}) =>
    s.delivery.reactionSet(access,
      { room, rev: 1, clientId: uuid(), target: msg.id,
        reaction, active, ...extra });
  const events = async () => (await db.transaction((q) => q.query(
    "SELECT kind, reaction, reaction_active AS ra FROM orbit_events ORDER BY seq"))).rows;
  return { db, s, a, b, c, da, dbd, dc, room, A, B, msg, react, events, issue };
}
const code = (c) => (e) => e.code === c;

test("f14_reactions flag: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.deepEqual([...REACTIONS],
    ["heart", "laugh", "wow", "sad", "thanks"]);
  assert.equal(parseFlags("f14_reactions:on").get("f14_reactions"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const f = featureFlags("", mode, ack);
      assert.equal(f.enabled("f14_reactions"), false, mode);
      assert.equal(f.opEnabled("reaction_set"), false, mode);
    }
  assert.equal(featureFlags("f14_reactions:on", "lab", false)
    .opEnabled("reaction_set"), true);
  assert.equal(featureFlags("f14_reactions:on", "staging", false)
    .opEnabled("reaction_set"), false);
  assert.equal(featureFlags("f14_reactions:on", "staging", true)
    .opEnabled("reaction_set"), true);
  for (const mode of ["production", "unknown"])
    assert.equal(featureFlags("f14_reactions:on", mode, true)
      .opEnabled("reaction_set"), false, mode);
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f14_reactions:on" }),
    /f14_reactions in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging, ADDA_MODE: "production",
    ADDA_SYNTHETIC_DATA: "1", ADDA_FLAGS: "f14_reactions:on" }),
    /f14_reactions/);
});

test("set/replace/remove fold by seq, one active per account+target, sync+history+syncAll carry reaction", async (t) => {
  const f = await fixture(t);
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B) // 035 reactions + 036 branches (B41-B) + 037 push vault (B41-C) + 038 fair meet (B42-B) + 039 date keeper (B43-B) + 040 since-left (B44-B)
  const r1 = await f.react(f.B, "laugh", true);
  assert.equal(r1.duplicate, false);
  assert.equal(r1.event.kind, "reaction");
  assert.equal(r1.event.reaction, "laugh");
  assert.equal(r1.event.reactionActive, true);
  assert.equal(r1.event.target, f.msg.id);
  // Repeat of current state: duplicate, no new event (AB3).
  const again = await f.react(f.B, "laugh", true);
  assert.deepEqual([again.duplicate, again.event.seq], [true, r1.event.seq]);
  // Replace, then removal naming a non-current reaction is a
  // no-op that must not clear the current one.
  const r2 = await f.react(f.B, "wow", true);
  assert.equal(r2.duplicate, false);
  const noop = await f.react(f.B, "laugh", false);
  assert.deepEqual([noop.duplicate, noop.event.reaction], [true, "wow"]);
  const off = await f.react(f.B, "wow", false);
  assert.deepEqual([off.duplicate, off.event.reactionActive], [false, false]);
  // Removal while inactive: duplicate; a fresh set appends.
  assert.equal((await f.react(f.B, "sad", false)).duplicate, true);
  assert.equal((await f.react(f.B, "thanks", true)).duplicate, false);
  // Second account is independent state.
  assert.equal((await f.react(f.A, "heart", true)).duplicate, false);
  assert.deepEqual((await f.events()).map((e) => e.kind),
    ["message", "reaction", "reaction", "reaction", "reaction", "reaction"]);
  const page = await f.s.delivery.sync(f.A, { room: f.room, after: 0 });
  const reactions = page.events.filter((e) => e.kind === "reaction");
  assert.deepEqual(reactions.map((e) => [e.reaction, e.reactionActive]),
    [["laugh", true], ["wow", true], ["wow", false],
     ["thanks", true], ["heart", true]]);
  // Non-reaction events keep the pre-F14 shape (no null fields).
  assert.equal("reaction" in page.events[0], false);
  const hist = await f.s.delivery.history(f.A, { room: f.room });
  assert.equal(hist.events[0].kind, "reaction");
  const all = await f.s.inbox.syncAll(f.A,
    { cursors: { [f.room]: 0 }, limit: 50 });
  const viaAll = all.rooms[f.room].events
    .filter((e) => e.kind === "reaction");
  assert.deepEqual(viaAll.map((e) => e.reaction),
    ["laugh", "wow", "wow", "thanks", "heart"]);
});

test("legacy heart/unheart fold in the same state machine", async (t) => {
  const f = await fixture(t);
  const heart = (access, active) => f.s.delivery.heart(access,
    { room: f.room, rev: 1, clientId: uuid(), target: f.msg.id, active });
  assert.equal((await heart(f.B, true)).duplicate, false);
  // reaction_set heart repeats the heart state: duplicate.
  const dup = await f.react(f.B, "heart", true);
  assert.deepEqual([dup.duplicate, dup.event.kind], [true, "heart"]);
  // Switching to laugh appends; unheart must not clear laugh.
  assert.equal((await f.react(f.B, "laugh", true)).duplicate, false);
  const noop = await heart(f.B, false);
  assert.deepEqual([noop.duplicate, noop.event.reaction], [true, "laugh"]);
  // Removing laugh, then heart op appends again.
  assert.equal((await f.react(f.B, "laugh", false)).duplicate, false);
  assert.equal((await heart(f.B, true)).duplicate, false);
  assert.deepEqual((await f.events()).map((e) => e.kind),
    ["message", "heart", "reaction", "reaction", "heart"]);
});

test("clientId replay exact, reuse for another reaction/op conflicts, validation closed", async (t) => {
  const f = await fixture(t);
  const clientId = uuid();
  const first = await f.react(f.B, "sad", true, { clientId });
  const replay = await f.react(f.B, "sad", true, { clientId });
  assert.deepEqual([replay.duplicate, replay.event.seq],
    [true, first.event.seq]);
  await assert.rejects(f.react(f.B, "wow", true, { clientId }),
    code("id_conflict"));
  await assert.rejects(f.s.delivery.heart(f.B,
    { room: f.room, rev: 1, clientId, target: f.msg.id, active: true }),
    code("id_conflict"));
  await assert.rejects(f.react(f.B, "fire", true), code("invalid_request"));
  await assert.rejects(f.react(f.B, "❤️", true), code("invalid_request"));
  await assert.rejects(f.react(f.B, "wow", "yes"), code("invalid_request"));
  await assert.rejects(f.s.delivery.reactionSet(f.B,
    { room: f.room, rev: 1, clientId: uuid(), target: f.msg.id,
      reaction: "wow", active: true, accountId: f.a }),
    code("invalid_request"));
  await assert.rejects(f.react(f.B, "wow", true, { rev: 9 }),
    code("roster_changed"));
  await assert.rejects(f.react("garbage", "wow", true), code("sign_in"));
});

test("target rules: non-member, deleted, unknown and pre-join targets unavailable; blocked sender hidden", async (t) => {
  const f = await fixture(t);
  const C = await f.issue(f.c, f.dc);
  await assert.rejects(f.react(C, "wow", true), code("unavailable"));
  await assert.rejects(f.react(f.B, "wow", true, { target: uuid() }),
    code("unavailable"));
  await f.react(f.B, "laugh", true);
  // Block: B's reaction is a hidden stub for A, visible to B.
  await f.db.transaction((q) => q.query(
    "INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)", [f.a, f.b]));
  const forA = await f.s.delivery.sync(f.A, { room: f.room, after: 0 });
  assert.deepEqual(forA.events.at(-1),
    { room: f.room, seq: 2, rev: 1, kind: "hidden" });
  const forB = await f.s.delivery.sync(f.B, { room: f.room, after: 0 });
  assert.equal(forB.events.at(-1).reaction, "laugh");
  // Pre-join: C joins after the reaction (floor 2); the
  // reaction syncs as a hidden stub and reacting to the
  // pre-join message is unavailable.
  await f.db.transaction((q) => q.query(
    "INSERT INTO orbit_members(room_id,account_id,joined_after) VALUES($1,$2,2)",
    [f.room, f.c]));
  await assert.rejects(f.react(C, "wow", true), code("unavailable"));
  // Deleted target refuses new reactions.
  await f.s.delivery.delete(f.A,
    { room: f.room, rev: 1, clientId: uuid(), target: f.msg.id });
  await assert.rejects(f.react(f.B, "wow", true), code("unavailable"));
});

test("rpc: flag off is uniform unavailable with zero writes, flag on round-trips, extra field refused", async (t) => {
  const f = await fixture(t);
  const data = { room: f.room, rev: 1, clientId: uuid(),
    target: f.msg.id, reaction: "thanks", active: true };
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const d of [data, { bogus: true }, null]) {
    const res = await off(f.B, { version: 1, op: "reaction_set", data: d });
    assert.deepEqual([res.status, res.body.error.code], [403, "unavailable"]);
  }
  assert.equal((await f.events()).length, 1);
  const on = rpc(f.s, featureFlags("f14_reactions:on", "lab", false));
  const ok = await on(f.B, { version: 1, op: "reaction_set", data });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.result.event.reaction, "thanks");
  const extra = await on(f.B, { version: 1, op: "reaction_set",
    data: { ...data, clientId: uuid(), accountId: f.b } });
  assert.deepEqual([extra.status, extra.body.error.code],
    [400, "invalid_request"]);
});
