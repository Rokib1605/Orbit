// B60-B X01/X02 gate evaluation + promotion evidence
// checker. Embedded PGlite only; no real-PG/CI/device/
// provider claim, 0/56 production-promoted.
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
import { evaluatePromotion,
  emptyPromotionManifest, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS } from
  "../promotion-evidence.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const FLAGS = [
  ["x01_gate", ["x01_evaluate", "x01_state"]],
  ["x02_gate", ["x02_evaluate", "x02_state"]],
];

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid()];
  const [a, b, outsider] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid();
  let now = NOW;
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
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, O] = await Promise.all(ids.map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, outsider, A, B, O, room, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("flags: x01/x02 default off, synthetic opt-in only, production refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B)
  for (const [flag, ops] of FLAGS) {
    assert.equal(parseFlags(`${flag}:on`).get(flag), true);
    for (const mode of ["lab", "staging", "production"])
      for (const ack of [false, true]) {
        const fl = featureFlags("", mode, ack);
        assert.equal(fl.enabled(flag), false, mode);
        for (const op of ops)
          assert.equal(fl.opEnabled(op), false, op);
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
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda",
    OIDC_ISSUER: "https://idp.invalid",
    OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const [flag] of FLAGS) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("X01/X02 evaluate: invariants, never promotion-ready, idempotent, member-only", async (t) => {
  const f = await fixture(t);
  const x = f.s.xGates;
  // Seed real constituent data through the services:
  // a settled exact split, a done favour cycle of 2,
  // a pact within budget, a consented pool submission.
  const split = await f.s.splitSettle.open(f.A,
    { room: f.room, clientId: uuid(), label: "tea",
      currency: "BDT", totalMinor: 1000, ttlSeconds: 3600 });
  await f.s.splitSettle.share(f.A,
    { room: f.room, split: split.id, clientId: uuid(),
      shareMinor: 600 });
  await f.s.splitSettle.share(f.B,
    { room: f.room, split: split.id, clientId: uuid(),
      shareMinor: 400 });
  await f.s.splitSettle.settle(f.A,
    { room: f.room, split: split.id });
  for (const [who, other] of [[f.A, f.B], [f.B, f.A]]) {
    const favour = await f.s.favourLoop.offer(who,
      { room: f.room, clientId: uuid(), label: "help",
        ttlSeconds: 3600 });
    await f.s.favourLoop.claim(other,
      { room: f.room, favour: favour.id, clientId: uuid() });
    await f.s.favourLoop.done(other,
      { room: f.room, favour: favour.id });
  }
  const pool = await f.s.momentPool.open(f.A,
    { room: f.room, clientId: uuid(), label: "pool",
      windowSeconds: 1800, ttlSeconds: 3600 });
  await f.s.momentPool.join(f.A,
    { room: f.room, session: pool.id, clientId: uuid() });
  await f.s.momentPool.consent(f.A,
    { room: f.room, session: pool.id, consent: true });
  await f.s.momentPool.submit(f.A,
    { room: f.room, session: pool.id, clientId: uuid(),
      momentRef: "ref:1" });

  const clientId = uuid();
  const x01 = await x.x01Evaluate(f.A,
    { room: f.room, clientId });
  assert.equal(x01.verdict,
    "synthetic_pass_promotion_blocked");
  assert.equal(x01.promotionReady, false);
  assert.equal(x01.violationCount, 0);
  assert.deepEqual(x01.features,
    ["F38", "F39", "F43", "F44", "F45", "F50", "F53", "F54"]);
  assert.ok(x01.blockers.includes(
    "prerequisite_G01_not_evidenced"));
  assert.ok(x01.blockers.includes(
    "evidence_real_postgres_missing"));
  const byId = Object.fromEntries(
    x01.checks.map((c) => [c.id, c]));
  assert.equal(byId.no_money_columns.status, "pass");
  assert.equal(byId.split_integer_exact_balance.observed, 1);
  assert.ok(byId.favour_circular_approval_detection
    .observed >= 1, "2-cycle detected");
  // Replay is idempotent; differing room conflicts.
  const replay = await x.x01Evaluate(f.A,
    { room: f.room, clientId });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, x01.id);
  const room2 = uuid();
  await f.query(
    "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
    [room2, f.a]);
  await f.query(
    "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
    [room2, f.a]);
  await assert.rejects(x.x01Evaluate(f.A,
    { room: room2, clientId }), code("id_conflict"));
  // Non-member: uniform unavailable, no oracle.
  await assert.rejects(x.x01Evaluate(f.O,
    { room: f.room, clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(x.x01State(f.O, { room: f.room }),
    code("unavailable"));
  // Extra fields refused (no promotion claim field).
  await assert.rejects(x.x01Evaluate(f.A,
    { room: f.room, clientId: uuid(), promote: true }),
    code("invalid_request"));

  const x02 = await x.x02Evaluate(f.B,
    { room: f.room, clientId: uuid() });
  assert.equal(x02.verdict,
    "synthetic_pass_promotion_blocked");
  assert.deepEqual(x02.features,
    ["F46", "F47", "F49", "F51", "F55"]);
  assert.ok(x02.blockers.includes(
    "prerequisite_CP04_CP05_CP06_not_evidenced"));
  assert.equal(Object.fromEntries(
    x02.checks.map((c) => [c.id, c]))
    .pool_consent_and_window.status, "pass");
  // B63-A BA63-4: state is the caller's own latest only
  // (account-scoped own-row counts are not room-visible).
  const state = await x.x02State(f.B, { room: f.room });
  assert.equal(state.latest.id, x02.id);
  assert.equal((await x.x02State(f.A, { room: f.room }))
    .latest, null);
  assert.equal(state.promotionReady, false);

  // Corrupt an invariant directly (settled split no
  // longer balances): next evaluation fails synthetically.
  await f.query(
    "UPDATE orbit_split_shares SET share_minor=1");
  const failed = await x.x01Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(failed.verdict, "synthetic_failed");
  assert.ok(failed.violationCount >= 1);
  assert.equal(failed.promotionReady, false);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ["x01_evaluate", "x01_state",
      "x02_evaluate", "x02_state"]) {
    const r = await off(f.A, { version: 1, op,
      data: { room: f.room, clientId: uuid(), bogus: 1 } });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_x_gate_evaluations"
  ))[0].n, 0);
  const on = rpc(f.s, featureFlags(
    "x01_gate:on,x02_gate:on", "lab", false));
  for (const op of ["x01_evaluate", "x02_evaluate"]) {
    const r = await on(f.A, { version: 1, op,
      data: { room: f.room, clientId: uuid() } });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
    assert.equal(r.body.result.promotionReady, false);
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.equal(preview.categories.xGateEvaluations, 2);
  assert.equal(Object.keys(preview.categories).length, 90);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  assert.equal(deletion.wouldDelete.xGateEvaluations, 2);
  assert.equal(Object.keys(deletion.wouldDelete).length, 81);
  const manifest =
    await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  assert.ok(picked.includes("xGateEvaluations"));
  assert.equal(picked.length, 90);
  // Cleanup reaps evaluations at expiry (30 d TTL;
  // backdate expiry instead of advancing past the
  // database clock).
  await f.query(
    `UPDATE orbit_x_gate_evaluations
     SET created_at=$1, expires_at=$2`,
    [new Date(NOW - 31 * 86400_000),
     new Date(NOW - 86400_000)]);
  const counts = await databaseCleanup(f.db,
    () => f.now()).runOnce();
  assert.equal(counts.xGateReaped, 2);
  const state = await f.s.xGates.x01State(f.A,
    { room: f.room });
  assert.equal(state.latest, null);
});

const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5"; // B65-B realistic fixture
const NOW_ISO = new Date(NOW).toISOString();
function fullManifest(mutate) {
  const env = { real_postgres: "real_postgres",
    ci: "ci", device: "physical_device",
    provider: "provider", owner_approval: "owner",
    security_review: "review" };
  const manifest = { version: 1, commit: COMMIT,
    generatedAt: NOW_ISO,
    evidence: PROMOTION_FEATURES.flatMap((feature) =>
      PROMOTION_EVIDENCE_KINDS.map((kind) => ({
        feature, kind, result: "pass", commit: COMMIT,
        artifactSha256: ({ real_postgres: "111966f3307173a69adf5faef29a843bcc866d71af13bb2a32bb0944100f3c9e", ci: "c858d3902a3fd4ca792b3afec6129b8e026cf31c774818ff3c5364c1ab4e69ae", device: "e5cf893445a188d8e0948a10819ee8541c44b309deb40ee99cc3c92397af4caf", provider: "c7c89c7e87a7e8818ed6d4aee6703f64321b41ac3bcc4ecf8608c07c8ceaaf7b", owner_approval: "a441776b5ed08fa9db12d43f6594120691375decfe685c8405ac5fa56198250d", security_review: "0fce54b7d231c0a68f01f9928b91d285b8f6c20820f1900129a91b5ab5c87197" }[kind]), // B65-B: realistic distinct artifact per kind
        capturedAt: NOW_ISO, environment: env[kind],
        synthetic: false }))) };
  if (mutate) mutate(manifest);
  return manifest;
}

test("promotion checker: empty/synthetic/embedded/emulator/stale/wrong-commit all fail closed 0/56", () => {
  const empty = evaluatePromotion(
    { ...emptyPromotionManifest(COMMIT),
      generatedAt: NOW_ISO }, { now: NOW });
  assert.equal(empty.verdict, "blocked");
  assert.equal(empty.promotedCount, 0);
  assert.equal(empty.eligibleCount, 0);
  assert.ok(empty.blockers.F01.includes(
    "missing_real_postgres"));
  assert.ok(empty.blockers.F56.includes("missing_device"));
  for (const bad of [null, undefined, 42, "x", [],
      {}, { version: 2 }, { version: 1, commit: "nope",
        generatedAt: NOW_ISO, evidence: [] }]) {
    const r = evaluatePromotion(bad, { now: NOW });
    assert.equal(r.verdict, "blocked");
    assert.equal(r.eligibleCount, 0);
    assert.equal(r.promotedCount, 0);
  }
  const cases = [
    ["synthetic", (m) => { m.evidence[0].synthetic = true; },
      "synthetic_real_postgres"],
    ["embedded pg", (m) => {
      m.evidence[0].environment = "embedded_pglite"; },
      "environment_real_postgres"],
    ["emulator", (m) => {
      m.evidence.find((e) => e.kind === "device")
        .environment = "emulator"; },
      "environment_device"],
    ["fail result", (m) => {
      m.evidence.find((e) => e.kind === "ci")
        .result = "fail"; }, "not_pass_ci"],
    ["wrong commit", (m) => {
      m.evidence.find((e) => e.kind === "provider")
        .commit = "bdf31b6aec4f0e350b062b3aa40433a5a3ef05d0"; }, "commit_provider"],
    ["stale", (m) => {
      m.evidence[0].capturedAt =
        new Date(NOW - 91 * 86400_000).toISOString(); },
      "stale_real_postgres"],
    ["future", (m) => {
      m.evidence[0].capturedAt =
        new Date(NOW + 3600_000).toISOString(); },
      "future_dated_real_postgres"],
    ["bad hash", (m) => {
      m.evidence[0].artifactSha256 = "xyz"; },
      "artifact_hash_real_postgres"],
    ["waiver field", (m) => {
      m.evidence[0].waiver = true; }, "missing_real_postgres"],
    ["duplicate", (m) => {
      m.evidence.push({ ...m.evidence[0] }); },
      "duplicate_real_postgres"],
    ["missing provider", (m) => {
      m.evidence = m.evidence.filter((e) =>
        !(e.feature === "F01" && e.kind === "provider")); },
      "missing_provider"],
  ];
  for (const [name, mutate, blocker] of cases) {
    const r = evaluatePromotion(fullManifest(mutate),
      { now: NOW });
    assert.equal(r.verdict, "blocked", name);
    assert.equal(r.promotedCount, 0, name);
    assert.ok(r.blockers.F01.includes(blocker),
      `${name}: ${JSON.stringify(r.blockers.F01)}`);
    assert.ok(!r.eligible.includes("F01"), name);
  }
  // Expected-commit pinning fails the whole manifest.
  const pinned = evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: "bdf31b6aec4f0e350b062b3aa40433a5a3ef05d0" });
  assert.equal(pinned.eligibleCount, 0);
  assert.ok(pinned.errors.includes(
    "manifest_commit_mismatch"));
});

test("promotion checker: complete fresh evidence is eligible only, still 0 promoted", () => {
  const r = evaluatePromotion(fullManifest(), { now: NOW });
  assert.equal(r.valid, true);
  assert.equal(r.verdict, "eligible_for_owner_promotion");
  assert.equal(r.eligibleCount, 56);
  assert.equal(r.promotedCount, 0);
  assert.equal(r.total, 56);
});
