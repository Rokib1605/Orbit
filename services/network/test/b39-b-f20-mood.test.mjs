// B39-B IQ-09/F20 durable mood appearance prefs (flag
// f20_mood, default OFF). Embedded PGlite only; no real-PG,
// device, or two-phone claim, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { MOODS } from "../mood.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev, id]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const make = () => sessions(db);
  const s = make();
  const issue = async (svc, id, dev) =>
    (await svc.issue({ issuer: "test", subject: id, deviceId: dev })).access;
  const rows = async () => (await db.transaction((c) => c.query(
    "SELECT count(*)::int AS n FROM orbit_mood_prefs"))).rows[0].n;
  return { db, s, make, a, b, da, dbd, room, issue, rows };
}
const code = (c) => (e) => e.code === c;

test("f20_mood flag: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.deepEqual([...MOODS],
    ["calm", "bright", "focus", "night", "default"]);
  assert.equal(parseFlags("f20_mood:on").get("f20_mood"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const f = featureFlags("", mode, ack);
      assert.equal(f.enabled("f20_mood"), false, mode);
      assert.equal(f.opEnabled("mood_set"), false, mode);
      assert.equal(f.opEnabled("mood_list"), false, mode);
    }
  assert.equal(featureFlags("f20_mood:on", "lab", false)
    .opEnabled("mood_set"), true);
  assert.equal(featureFlags("f20_mood:on", "staging", false)
    .opEnabled("mood_set"), false);
  assert.equal(featureFlags("f20_mood:on", "staging", true)
    .opEnabled("mood_set"), true);
  for (const mode of ["production", "unknown"])
    assert.equal(featureFlags("f20_mood:on", mode, true)
      .opEnabled("mood_set"), false, mode);
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "0123456789abcdef0123",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f20_mood:on" }),
    /f20_mood in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging, ADDA_MODE: "production",
    ADDA_SYNTHETIC_DATA: "1", ADDA_FLAGS: "f20_mood:on" }),
    /f20_mood/);
});

test("self+chat set/list survive restart, own rows only, precedence inputs intact", async (t) => {
  const f = await fixture(t);
  const A = await f.issue(f.s, f.a, f.da);
  const B = await f.issue(f.s, f.b, f.dbd);
  assert.deepEqual(await f.s.mood.list(A),
    { self: { mood: "default", version: 0 }, chats: [] });
  assert.equal(await f.rows(), 0); // list writes nothing
  assert.deepEqual(await f.s.mood.set(A, { scope: "self", mood: "calm" }),
    { scope: "self", room: null, mood: "calm", version: 1 });
  assert.deepEqual(await f.s.mood.set(A,
    { scope: "chat", room: f.room, mood: "night" }),
    { scope: "chat", room: f.room, mood: "night", version: 1 });
  await f.s.mood.set(B, { scope: "chat", room: f.room, mood: "bright" });
  // Restart: fresh sessions over same DB; B's mood never leaks to A.
  const s2 = f.make();
  const A2 = await f.issue(s2, f.a, f.da);
  assert.deepEqual(await s2.mood.list(A2), {
    self: { mood: "calm", version: 1 },
    chats: [{ room: f.room, mood: "night", version: 1 }],
  });
});

test("versioning: no-op replay, stale expectedVersion conflicts, clear keeps version continuity", async (t) => {
  const f = await fixture(t);
  const A = await f.issue(f.s, f.a, f.da);
  // Fresh default is a no-op: no row, version 0, any expectedVersion.
  assert.deepEqual(await f.s.mood.set(A,
    { scope: "self", mood: "default", expectedVersion: 7 }),
    { scope: "self", room: null, mood: "default", version: 0 });
  assert.equal(await f.rows(), 0);
  const v1 = await f.s.mood.set(A,
    { scope: "self", mood: "focus", expectedVersion: 0 });
  assert.equal(v1.version, 1);
  // Lost-response retry of the same set: replay, no bump/conflict.
  assert.deepEqual(await f.s.mood.set(A,
    { scope: "self", mood: "focus", expectedVersion: 0 }), v1);
  // State-changing set with stale version conflicts.
  await assert.rejects(f.s.mood.set(A,
    { scope: "self", mood: "calm", expectedVersion: 0 }),
    code("id_conflict"));
  const cleared = await f.s.mood.set(A,
    { scope: "self", mood: "default", expectedVersion: 1 });
  assert.deepEqual(cleared,
    { scope: "self", room: null, mood: "default", version: 2 });
  // Stale device cannot resurrect via pre-clear version.
  await assert.rejects(f.s.mood.set(A,
    { scope: "self", mood: "focus", expectedVersion: 1 }),
    code("id_conflict"));
  assert.deepEqual((await f.s.mood.list(A)).self,
    { mood: "default", version: 2 });
});

test("validation + membership: closed enum, scope/room shape, non-member and left-room hiding", async (t) => {
  const f = await fixture(t);
  const A = await f.issue(f.s, f.a, f.da);
  for (const bad of [
    { scope: "self", mood: "angry" },
    { scope: "self", mood: "calm", room: f.room },
    { scope: "chat", mood: "calm" },
    { scope: "chat", room: "nope", mood: "calm" },
    { scope: "room", room: f.room, mood: "calm" },
    { scope: "self", mood: "calm", expectedVersion: -1 },
    { scope: "self", mood: "calm", expectedVersion: 1.5 },
    null, "calm", [],
  ]) await assert.rejects(f.s.mood.set(A, bad), code("invalid_request"));
  assert.equal(await f.rows(), 0);
  // Unknown room is indistinguishable unavailable.
  await assert.rejects(f.s.mood.set(A,
    { scope: "chat", room: uuid(), mood: "calm" }), code("unavailable"));
  await f.s.mood.set(A, { scope: "chat", room: f.room, mood: "bright" });
  // Leaving stops listing and further chat sets; row retained.
  await f.db.transaction((c) => c.query(
    `UPDATE orbit_members SET active=false
     WHERE room_id=$1 AND account_id=$2`, [f.room, f.a]));
  assert.deepEqual((await f.s.mood.list(A)).chats, []);
  await assert.rejects(f.s.mood.set(A,
    { scope: "chat", room: f.room, mood: "calm" }), code("unavailable"));
  assert.equal(await f.rows(), 1);
  // Unauthenticated access never reads/writes a pref.
  await assert.rejects(f.s.mood.list("garbage"), code("sign_in"));
  await assert.rejects(f.s.mood.set("garbage",
    { scope: "self", mood: "calm" }), code("sign_in"));
});

test("rpc: flag-off unavailable (no schema oracle), flag-on round-trip, extra field refused", async (t) => {
  const f = await fixture(t);
  const A = await f.issue(f.s, f.a, f.da);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const data of [{ scope: "self", mood: "calm" }, { bogus: 1 }]) {
    const r = await off(A, { version: 1, op: "mood_set", data });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "unavailable");
  }
  assert.equal(await f.rows(), 0);
  const on = rpc(f.s, featureFlags("f20_mood:on", "lab", false));
  const extra = await on(A, { version: 1, op: "mood_set",
    data: { scope: "self", mood: "calm", accountId: f.b } });
  assert.equal(extra.body.error.code, "invalid_request");
  const set = await on(A, { version: 1, op: "mood_set",
    data: { scope: "self", mood: "calm" } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.body.result,
    { scope: "self", room: null, mood: "calm", version: 1 });
  const list = await on(A, { version: 1, op: "mood_list", data: {} });
  assert.deepEqual(list.body.result.self, { mood: "calm", version: 1 });
});

test("privacy previews count mood rows in categories + wouldDelete", async (t) => {
  const f = await fixture(t);
  const A = await f.issue(f.s, f.a, f.da);
  await f.s.mood.set(A, { scope: "self", mood: "night" });
  await f.s.mood.set(A, { scope: "chat", room: f.room, mood: "calm" });
  const exp = await f.s.privacy.exportPreview(A);
  assert.equal(exp.categories.moodPrefs, 2);
  const del = await f.s.privacy.deletionPreview(A);
  assert.equal(del.wouldDelete.moodPrefs, 2);
});
