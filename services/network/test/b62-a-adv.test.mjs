// B62-A adversarial: X03-X05/G01-G03 gate checks +
// promotion gate wrapper. Embedded PGlite only; no
// real-PG/CI/device/provider claim, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { evaluatePromotionGate, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS } from "../promotion-evidence.mjs";

const NOW = Date.UTC(2026, 11, 20, 12, 0);
const at = (ms = 0) => new Date(NOW + ms);

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid()];
  const [a, b, o] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid();
  await db.transaction(async (q) => {
    for (const id of ids) {
      await q.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, () => NOW);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B] = await Promise.all([a, b].map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, o, A, B, room, query };
}
const checkOf = (r, id) =>
  r.checks.find((c) => c.id === id);

test("BA62-1 promotion gate wrapper: malformed extra evidence blocks gate verdict", () => {
  const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5"; // B65-B realistic fixture
  const env = { real_postgres: "real_postgres",
    ci: "ci", device: "physical_device",
    provider: "provider", owner_approval: "owner",
    security_review: "review" };
  const manifest = { version: 1, commit: COMMIT,
    generatedAt: at().toISOString(),
    evidence: PROMOTION_FEATURES.flatMap((feature) =>
      PROMOTION_EVIDENCE_KINDS.map((kind) => ({
        feature, kind, result: "pass", commit: COMMIT,
        artifactSha256: ({ real_postgres: "111966f3307173a69adf5faef29a843bcc866d71af13bb2a32bb0944100f3c9e", ci: "c858d3902a3fd4ca792b3afec6129b8e026cf31c774818ff3c5364c1ab4e69ae", device: "e5cf893445a188d8e0948a10819ee8541c44b309deb40ee99cc3c92397af4caf", provider: "c7c89c7e87a7e8818ed6d4aee6703f64321b41ac3bcc4ecf8608c07c8ceaaf7b", owner_approval: "a441776b5ed08fa9db12d43f6594120691375decfe685c8405ac5fa56198250d", security_review: "0fce54b7d231c0a68f01f9928b91d285b8f6c20820f1900129a91b5ab5c87197" }[kind]), // B65-B: realistic distinct artifact per kind
        capturedAt: at().toISOString(),
        environment: env[kind], synthetic: false }))) };
  const clean = evaluatePromotionGate(manifest, "G01",
    { now: NOW });
  assert.equal(clean.verdict,
    "eligible_for_owner_promotion");
  assert.equal(clean.promotedCount, 0);
  // BA61-3 parity: an unknown-feature extra entry makes
  // the manifest invalid; the gate verdict must block
  // too, not stay eligible beside valid:false.
  manifest.evidence.push({ feature: "F99",
    kind: "ci", result: "pass", commit: COMMIT,
    artifactSha256: "c66cf5a06b51e90b422d5005fef6c02af4939f9141e4c4896adea7dbc4ce7340",
    capturedAt: at().toISOString(), environment: "ci",
    synthetic: false });
  const r = evaluatePromotionGate(manifest, "G01",
    { now: NOW });
  assert.equal(r.valid, false);
  assert.equal(r.verdict, "blocked");
  assert.equal(r.promotedCount, 0);
});

test("BA62-2 X05: delivered mesh payload is legit; friends scope with consent rooms is not", async (t) => {
  const f = await fixture(t);
  const x = f.s.xGates;
  // Migration 074: delivered is non-terminal and its
  // payload IS NOT NULL by CHECK (nulled at ack/withdraw/
  // expiry). The gate must not fail a legit delivery.
  await f.query(
    `INSERT INTO orbit_mesh_envelopes(id,sender,recipient,
       client_id,payload_hash,payload,hops,max_hops,state,
       created_at,expires_at)
     VALUES($1,$2,$3,$4,'h','x',1,3,'delivered',$5,$6)`,
    [uuid(), f.a, f.b, uuid(), at(), at(3600_000)]);
  const ok = await x.x05Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(ok.violationCount, 0, JSON.stringify(ok.checks));
  assert.equal(ok.verdict,
    "synthetic_pass_promotion_blocked");
  // Universe consent rooms are forbidden unless scope is
  // 'rooms' (universe.mjs); 'friends' + room rows is
  // incoherent and must be counted.
  await f.query(
    `INSERT INTO orbit_universe_consents(owner,source,
       scope,client_id,updated_at)
     VALUES($1,'node','friends',$2,$3)`,
    [f.a, uuid(), at()]);
  await f.query(
    `INSERT INTO orbit_universe_consent_rooms(owner,
       source,room_id) VALUES($1,'node',$2)`,
    [f.a, f.room]);
  const bad = await x.x05Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(bad.verdict, "synthetic_failed");
  assert.ok(checkOf(bad,
    "universe_consent_scope_coherent").violations >= 1);
});

test("BA62-3 X03: active joke about a subject needs the subject's consent, not any third party", async (t) => {
  const f = await fixture(t);
  const x = f.s.xGates;
  const entry = uuid();
  await f.query(
    `INSERT INTO orbit_joke_entries(id,room_id,proposer,
       subject,client_id,term,meaning,payload_hash,state,
       created_at)
     VALUES($1,$2,$3,$4,$5,'term','meaning','h','active',$6)`,
    [entry, f.room, f.a, f.b, uuid(), at()]);
  // Consent from a third party (neither proposer nor
  // subject) does not satisfy F33 subject consent.
  await f.query(
    `INSERT INTO orbit_joke_consents(entry_id,account_id,
       client_id,created_at) VALUES($1,$2,$3,$4)`,
    [entry, f.o, uuid(), at()]);
  const bad = await x.x03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(bad.verdict, "synthetic_failed");
  assert.ok(checkOf(bad,
    "joke_active_requires_other_consent").violations >= 1);
  await f.query(
    `INSERT INTO orbit_joke_consents(entry_id,account_id,
       client_id,created_at) VALUES($1,$2,$3,$4)`,
    [entry, f.b, uuid(), at()]);
  const ok = await x.x03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(ok.violationCount, 0, JSON.stringify(ok.checks));
});

test("BA62-4 G02: terminal minute token and terminal mic holder are violations", async (t) => {
  const f = await fixture(t);
  const x = f.s.xGates;
  // same-minute terminate() nulls every clip token; a
  // token surviving in a finished session is retention.
  const minute = uuid();
  await f.query(
    `INSERT INTO orbit_minute_sessions(id,room_id,host,
       client_id,payload_hash,state,created_at,expires_at,
       terminal_at)
     VALUES($1,$2,$3,$4,'h','finished',$5,$6,$5)`,
    [minute, f.room, f.a, uuid(), at(), at(3600_000)]);
  await f.query(
    `INSERT INTO orbit_minute_clips(id,session_id,
       account_id,client_id,token,payload_hash,slot,state,
       created_at)
     VALUES($1,$2,$3,$4,'tok','h',0,'active',$5)`,
    [uuid(), minute, f.a, uuid(), at()]);
  // pass-the-mic terminate() nulls current_account; a
  // holder surviving in a finished session (even an
  // active participant) is incoherent.
  const mic = uuid();
  await f.query(
    `INSERT INTO orbit_mic_sessions(id,room_id,host,
       client_id,payload_hash,state,current_account,
       turn_no,created_at,expires_at,terminal_at)
     VALUES($1,$2,$3,$4,'h','finished',$3,1,$5,$6,$5)`,
    [mic, f.room, f.a, uuid(), at(), at(3600_000)]);
  await f.query(
    `INSERT INTO orbit_mic_participants(session_id,
       account_id,client_id,position,state,joined_at)
     VALUES($1,$2,$3,0,'active',$4)`,
    [mic, f.a, uuid(), at()]);
  const r = await x.g02Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(r.verdict, "synthetic_failed");
  assert.ok(checkOf(r,
    "minute_clip_cap_and_withdrawal").violations >= 1);
  assert.ok(checkOf(r,
    "mic_holder_is_active_participant").violations >= 1);
});

test("BA62-5 G03/G01: terminal shot photos retained; location/longitude columns counted", async (t) => {
  const f = await fixture(t);
  const x = f.s.xGates;
  // group-shot terminate() deletes all photos; an
  // offered ref surviving in an ended session (even
  // with consent) is retention.
  const shot = uuid();
  await f.query(
    `INSERT INTO orbit_shot_sessions(id,room_id,host,
       client_id,payload_hash,label,state,created_at,
       expires_at,terminal_at)
     VALUES($1,$2,$3,$4,'h',NULL,'ended',$5,$6,$5)`,
    [shot, f.room, f.a, uuid(), at(), at(3600_000)]);
  await f.query(
    `INSERT INTO orbit_shot_participants(session_id,
       account_id,client_id,state,consent,joined_at)
     VALUES($1,$2,$3,'active',true,$4)`,
    [shot, f.a, uuid(), at()]);
  await f.query(
    `INSERT INTO orbit_shot_photos(id,session_id,
       account_id,client_id,photo_ref,state,payload_hash,
       created_at)
     VALUES($1,$2,$3,$4,'ref-12345678','offered','h',$5)`,
    [uuid(), shot, f.a, uuid(), at()]);
  const g03 = await x.g03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(g03.verdict, "synthetic_failed");
  assert.ok(checkOf(g03,
    "shot_refs_require_consent").violations >= 1);
  // A literal location/longitude column must trip the
  // no-location-column checks (G01 missed 'location',
  // G03 missed 'longitude'/'gps'/'coord').
  await f.query(
    "ALTER TABLE orbit_fairmeets ADD COLUMN location text");
  await f.query(
    "ALTER TABLE orbit_circles ADD COLUMN longitude text");
  const g01 = await x.g01Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(g01,
    "fairmeet_no_location_columns").violations >= 1);
  const g03b = await x.g03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.ok(checkOf(g03b,
    "circle_checkins_active_members_only").violations >= 1);
});
