// B58-B F37 Multiverse (pri44) + F41 Fusion (pri45,
// SIMULATED-labelled) + F48 Perfect Group Shot (pri46,
// consent ledger, no bytes/merge server-side) + F42
// Nearby Mesh (pri47, synthetic relay, unsupported
// modes disabled) + F38 Mystery Mode (pri48,
// pseudonymous vs peers, server-known). Embedded
// PGlite only; no real-PG/device/two-phone/media/
// crypto claim, 0/56. All text server-readable
// plaintext until P01+P02 (+P04/P05).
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
const FLAGS = [
  ["f37_multiverse", ["verse_open", "verse_join",
    "verse_scene", "verse_ack", "verse_state",
    "verse_leave", "verse_end"]],
  ["f41_fusion", ["fusion_open", "fusion_join",
    "fusion_sample", "fusion_state", "fusion_leave",
    "fusion_end"]],
  ["f48_group_shot", ["shot_open", "shot_join",
    "shot_offer", "shot_consent", "shot_state",
    "shot_withdraw", "shot_leave", "shot_end"]],
  ["f42_nearby_mesh", ["mesh_optin", "mesh_optout",
    "mesh_post", "mesh_claim", "mesh_deliver",
    "mesh_inbox", "mesh_ack", "mesh_state",
    "mesh_withdraw"]],
  ["f38_mystery_mode", ["mystery_open", "mystery_join",
    "mystery_post", "mystery_state", "mystery_leave",
    "mystery_end"]],
];
const ALL_OPS = FLAGS.flatMap(([, ops]) => ops);
const NOW = Date.UTC(2026, 11, 28, 12, 0);

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid(), uuid(), uuid(),
    uuid()];
  const [a, b, c, d, e, g] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of ids) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c, d, g])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, C, D, E, G] = await Promise.all(
    ids.map(issue));
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, issue, a, b, c, d, e, g, A, B, C, D, E, G,
    room, room2, rows, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("flags: five default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B)
  for (const [flag, ops] of FLAGS) {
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
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const [flag] of FLAGS) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F37 multiverse: host scene sync, ack/degrade, end", async (t) => {
  const f = await fixture(t);
  const v = f.s.multiverse;
  const open = { room: f.room, clientId: uuid(),
    ttlSeconds: 3600 };
  await assert.rejects(v.open(f.E, open), code("unavailable"));
  await assert.rejects(v.open(f.A,
    { ...open, clientId: uuid(), camera: "x" }),
    code("invalid_request"));
  const made = await v.open(f.A, open);
  assert.equal((await v.open(f.A, open)).duplicate, true);
  await assert.rejects(v.open(f.A,
    { ...open, ttlSeconds: 600 }), code("id_conflict"));
  await assert.rejects(v.open(f.B,
    { ...open, clientId: uuid() }), code("id_conflict"));
  const sid = made.id;
  await v.join(f.B, { room: f.room, session: sid,
    clientId: uuid() });
  await v.join(f.C, { room: f.room, session: sid,
    clientId: uuid() });
  await assert.rejects(v.state(f.G,
    { room: f.room, session: sid }), code("unavailable"));
  // Scene is host-only; seq increments; replay idempotent.
  const scene = { room: f.room, session: sid,
    clientId: uuid(), scene: "canyon-dusk" };
  await assert.rejects(v.scene(f.B, scene),
    code("unavailable"));
  assert.equal((await v.scene(f.A, scene)).seq, 1);
  assert.equal((await v.scene(f.A, scene)).duplicate, true);
  await assert.rejects(v.scene(f.A,
    { ...scene, scene: "other" }), code("id_conflict"));
  await assert.rejects(v.scene(f.A,
    { room: f.room, session: sid, clientId: uuid(),
      scene: "Bad Scene!" }), code("invalid_request"));
  let st = await v.state(f.B, { room: f.room, session: sid });
  assert.equal(st.scene, "canyon-dusk");
  assert.equal(st.seq, 1);
  assert.equal(st.syncState, "degraded"); // nobody acked yet
  await assert.rejects(v.ack(f.B,
    { room: f.room, session: sid, seq: 2 }),
    code("invalid_request")); // ack beyond current seq
  await v.ack(f.A, { room: f.room, session: sid, seq: 1 });
  await v.ack(f.B, { room: f.room, session: sid, seq: 1 });
  await v.ack(f.C, { room: f.room, session: sid, seq: 1 });
  st = await v.state(f.B, { room: f.room, session: sid });
  assert.equal(st.syncState, "synced");
  assert.equal(st.ackedCount, 3);
  // Host cannot leave live; non-host leave works.
  await assert.rejects(v.leave(f.A,
    { room: f.room, session: sid }), code("unavailable"));
  assert.equal((await v.leave(f.C,
    { room: f.room, session: sid })).left, true);
  assert.equal((await v.end(f.A,
    { room: f.room, session: sid })).state, "ended");
  const row = (await f.query(
    "SELECT scene FROM orbit_verse_sessions WHERE id=$1",
    [sid]))[0];
  assert.equal(row.scene, null);
});

test("F41 fusion simulated + F48 group shot consent ledger", async (t) => {
  const f = await fixture(t);
  const fu = f.s.fusion;
  const made = await fu.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 1800 });
  const sid = made.id;
  await fu.join(f.B, { room: f.room, session: sid,
    clientId: uuid() });
  // No biometric field accepted.
  await assert.rejects(fu.sample(f.A, { room: f.room,
    session: sid, clientId: uuid(), offsetMs: 10,
    driftMs: 2, faceScore: 1 }), code("invalid_request"));
  const s1 = { room: f.room, session: sid,
    clientId: uuid(), offsetMs: 100, driftMs: 10 };
  assert.equal((await fu.sample(f.A, s1)).duplicate, false);
  assert.equal((await fu.sample(f.A, s1)).duplicate, true);
  await assert.rejects(fu.sample(f.A,
    { ...s1, offsetMs: 200 }), code("id_conflict"));
  let st = await fu.state(f.B, { room: f.room, session: sid });
  assert.equal(st.simulated, true);
  assert.equal(st.simulatedScore, null); // <2 samples
  await fu.sample(f.B, { room: f.room, session: sid,
    clientId: uuid(), offsetMs: -100, driftMs: -10 });
  st = await fu.state(f.B, { room: f.room, session: sid });
  assert.equal(st.simulated, true);
  assert.equal(st.sampleCount, 2);
  assert.ok(Number.isInteger(st.simulatedScore));
  assert.equal((await fu.end(f.A,
    { room: f.room, session: sid })).state, "ended");
  assert.equal(await f.rows("orbit_fusion_samples"), 0);

  const sh = f.s.groupShot;
  const shot = await sh.open(f.A, { room: f.room,
    clientId: uuid(), label: "Eid adda shot",
    ttlSeconds: 3600 });
  const hid = shot.id;
  await sh.join(f.B, { room: f.room, session: hid,
    clientId: uuid() });
  await sh.join(f.C, { room: f.room, session: hid,
    clientId: uuid() });
  const offer = { room: f.room, session: hid,
    clientId: uuid(), photoRef: "sha256:abcdef0123456789" };
  assert.equal((await sh.offer(f.A, offer)).duplicate, false);
  assert.equal((await sh.offer(f.A, offer)).duplicate, true);
  await sh.offer(f.B, { room: f.room, session: hid,
    clientId: uuid(), photoRef: "sha256:0123456789abcdef" });
  // Bytes are never accepted, only a reference.
  await assert.rejects(sh.offer(f.C, { room: f.room,
    session: hid, clientId: uuid(),
    photoRef: "x", bytes: "AAAA" }), code("invalid_request"));
  await sh.consent(f.A, { room: f.room, session: hid,
    consent: true });
  await sh.consent(f.B, { room: f.room, session: hid,
    consent: true });
  st = await sh.state(f.A, { room: f.room, session: hid });
  assert.equal(st.mergeReady, false); // C has not consented
  assert.equal(st.mergePerformed, false);
  assert.equal(st.onDeviceOnly, true);
  await sh.consent(f.C, { room: f.room, session: hid,
    consent: true });
  st = await sh.state(f.A, { room: f.room, session: hid });
  assert.equal(st.mergeReady, true);
  // Withdrawal deletes the ref and revokes consent.
  assert.equal((await sh.withdraw(f.B,
    { room: f.room, session: hid })).withdrawn, true);
  st = await sh.state(f.A, { room: f.room, session: hid });
  assert.equal(st.mergeReady, false);
  const prow = (await f.query(
    `SELECT photo_ref FROM orbit_shot_photos
     WHERE session_id=$1 AND account_id=$2`, [hid, f.b]))[0];
  assert.equal(prow.photo_ref, null);
  assert.equal((await sh.end(f.A,
    { room: f.room, session: hid })).state, "ended");
  assert.equal(await f.rows("orbit_shot_photos"), 0);
});

test("F42 nearby mesh: opt-in relay, unsupported disabled, ack clears payload", async (t) => {
  const f = await fixture(t);
  const m = f.s.nearbyMesh;
  // Unsupported mode is refused, never silently enabled.
  await assert.rejects(m.optin(f.A,
    { mode: "unsupported", batteryBudgetPct: 10 }),
    code("invalid_request"));
  await m.optin(f.A, { mode: "ble", batteryBudgetPct: 10 });
  await m.optin(f.B, { mode: "wifi_direct",
    batteryBudgetPct: 20 });
  await m.optin(f.C, { mode: "ble", batteryBudgetPct: 5 });
  // Recipient must have opted in (consent); D has not.
  const post = { recipient: f.b, clientId: uuid(),
    payload: "synthetic hello", maxHops: 3,
    ttlSeconds: 3600 };
  await assert.rejects(m.post(f.A,
    { ...post, recipient: f.d, clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(m.post(f.D,
    { ...post, clientId: uuid() }), code("unavailable"));
  const made = await m.post(f.A, post);
  assert.equal((await m.post(f.A, post)).duplicate, true);
  await assert.rejects(m.post(f.A,
    { ...post, payload: "changed" }), code("id_conflict"));
  const eid = made.id;
  // Sender/recipient cannot relay their own envelope.
  await assert.rejects(m.claim(f.A, { envelope: eid }),
    code("unavailable"));
  await assert.rejects(m.claim(f.B, { envelope: eid }),
    code("unavailable"));
  await assert.rejects(m.claim(f.D, { envelope: eid }),
    code("unavailable")); // not opted in
  const claimed = await m.claim(f.C, { envelope: eid });
  assert.equal(claimed.hops, 1);
  assert.equal(claimed.payload, undefined); // relayer blind
  await assert.rejects(m.deliver(f.A, { envelope: eid }),
    code("unavailable"));
  assert.equal((await m.deliver(f.C,
    { envelope: eid })).state, "delivered");
  const inbox = await m.inbox(f.B, {});
  assert.equal(inbox.envelopes.length, 1);
  assert.equal(inbox.envelopes[0].payload, "synthetic hello");
  assert.equal((await m.ack(f.B,
    { envelope: eid })).state, "acked");
  const row = (await f.query(
    "SELECT payload FROM orbit_mesh_envelopes WHERE id=$1",
    [eid]))[0];
  assert.equal(row.payload, null);
  // Opt-out stops further posting.
  await m.optout(f.A, {});
  await assert.rejects(m.post(f.A,
    { ...post, clientId: uuid() }), code("unavailable"));
});

test("F38 mystery: pseudonyms only, no account ids, leave/end delete posts", async (t) => {
  const f = await fixture(t);
  const my = f.s.mystery;
  const made = await my.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  const sid = made.id;
  assert.ok(made.ownPseudonym);
  const jb = await my.join(f.B, { room: f.room,
    session: sid, clientId: uuid() });
  assert.ok(jb.ownPseudonym);
  assert.notEqual(jb.ownPseudonym, made.ownPseudonym);
  const post = { room: f.room, session: sid,
    clientId: uuid(), body: "guess who" };
  assert.equal((await my.post(f.B, post)).duplicate, false);
  assert.equal((await my.post(f.B, post)).duplicate, true);
  await assert.rejects(my.post(f.B,
    { ...post, body: "changed" }), code("id_conflict"));
  await assert.rejects(my.post(f.G, { room: f.room,
    session: sid, clientId: uuid(), body: "hi" }),
    code("unavailable")); // member but not joined
  const st = await my.state(f.A, { room: f.room,
    session: sid });
  assert.equal(st.pseudonymous, true);
  assert.equal(st.participantCount, 2);
  assert.equal(st.posts.length, 1);
  assert.equal(st.posts[0].pseudonym, jb.ownPseudonym);
  const blob = JSON.stringify(st);
  for (const id of [f.a, f.b, f.c])
    assert.ok(!blob.includes(id), "no account id leak");
  // Leave deletes own posts.
  assert.equal((await my.leave(f.B,
    { room: f.room, session: sid })).left, true);
  const st2 = await my.state(f.A, { room: f.room,
    session: sid });
  assert.equal(st2.posts.length, 0);
  assert.equal((await my.end(f.A,
    { room: f.room, session: sid })).state, "ended");
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ALL_OPS) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  for (const table of ["orbit_verse_sessions",
      "orbit_fusion_sessions", "orbit_shot_sessions",
      "orbit_mesh_envelopes", "orbit_mesh_optins",
      "orbit_mystery_sessions"])
    assert.equal(await f.rows(table), 0, table);
  const on = rpc(f.s, featureFlags(
    FLAGS.map(([flag]) => `${flag}:on`).join(","),
    "lab", false));
  for (const [op, data] of [
    ["verse_open", { room: f.room, clientId: uuid(),
      ttlSeconds: 300 }],
    ["fusion_open", { room: f.room, clientId: uuid(),
      ttlSeconds: 300 }],
    ["shot_open", { room: f.room, clientId: uuid(),
      label: "rpc shot", ttlSeconds: 300 }],
    ["mesh_optin", { mode: "ble", batteryBudgetPct: 10 }],
    ["mystery_open", { room: f.room, clientId: uuid(),
      ttlSeconds: 300 }],
  ]) {
    const r = await on(f.A, { version: 1, op, data });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  for (const k of ["verseSessions", "fusionSessions",
      "shotSessions", "meshRelay", "mysterySessions"])
    assert.ok(preview.categories[k] >= 1, k);
  assert.equal(Object.keys(preview.categories).length, 90) // +layers/vault (B63-B);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  for (const k of ["verseSessions", "fusionSessions",
      "shotSessions", "meshRelay", "mysterySessions"])
    assert.equal(deletion.wouldDelete[k],
      preview.categories[k], k);
  assert.equal(Object.keys(deletion.wouldDelete).length, 81);
  const manifest =
    await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  for (const k of ["verseSessions", "fusionSessions",
      "shotSessions", "meshRelay", "mysterySessions"])
    assert.ok(picked.includes(k), k);
  assert.equal(picked.length, 90);
  // Cleanup expires all five past TTL; tombstones reaped.
  f.setNow(NOW + 301000);
  let counts = await databaseCleanup(f.db,
    () => f.now()).runOnce();
  assert.equal(counts.verseExpired, 1);
  assert.equal(counts.fusionExpired, 1);
  assert.equal(counts.shotExpired, 1);
  assert.equal(counts.mysteryExpired, 1);
  const old = new Date(NOW - 31 * 86400_000);
  for (const table of ["orbit_verse_sessions",
      "orbit_fusion_sessions", "orbit_shot_sessions",
      "orbit_mystery_sessions"])
    await f.query(
      `UPDATE ${table} SET terminal_at=$1`, [old]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.verseReaped, 1);
  assert.equal(counts.fusionReaped, 1);
  assert.equal(counts.shotReaped, 1);
  assert.equal(counts.mysteryReaped, 1);
});
