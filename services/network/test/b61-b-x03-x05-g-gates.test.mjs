// B61-B X03-X05 + G01-G03 gate evaluation + gate
// promotion-evidence. Embedded PGlite only; no real-PG/
// CI/device/provider claim, 0/56 production-promoted.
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
import { evaluatePromotionGate, PROMOTION_GATES,
  emptyPromotionManifest } from "../promotion-evidence.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const GATES = [
  ["x03_gate", "x03", ["F33", "F35", "F56"]],
  ["x04_gate", "x04", ["F37", "F40", "F41"]],
  ["x05_gate", "x05", ["F10", "F42"]],
  ["g01_gate", "g01", ["F31"]],
  ["g02_gate", "g02", ["F27", "F29", "F34"]],
  ["g03_gate", "g03", ["F36", "F48"]],
];

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid()];
  const [a, b] = ids;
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
  const [A, B, O] = await Promise.all(ids.map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, A, B, O, room, query };
}

test("flags: x03-x05/g01-g03 default off, synthetic opt-in only, production refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B)
  for (const [flag, p] of GATES) {
    const ops = [`${p}_evaluate`, `${p}_state`];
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
    OIDC_CLIENT_ID: "x", OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const [flag] of GATES) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("all six gates evaluate: invariants, never promotion-ready, idempotent, member-only", async (t) => {
  const f = await fixture(t);
  const x = f.s.xGates;
  for (const [, p, features] of GATES) {
    const clientId = uuid();
    const r = await x[`${p}Evaluate`](f.A,
      { room: f.room, clientId });
    assert.equal(r.verdict,
      "synthetic_pass_promotion_blocked", p);
    assert.equal(r.promotionReady, false, p);
    assert.equal(r.violationCount, 0, p);
    assert.deepEqual(r.features, features, p);
    assert.ok(r.checks.length >= 2, p);
    assert.ok(r.blockers.some((b) =>
      b.startsWith("prerequisite_")), p);
    assert.ok(r.blockers.includes(
      "evidence_real_postgres_missing"), p);
    assert.ok(r.blockers.includes(
      "owner_promotion_not_granted"), p);
    const replay = await x[`${p}Evaluate`](f.A,
      { room: f.room, clientId });
    assert.equal(replay.duplicate, true, p);
    assert.equal(replay.id, r.id, p);
    // B63-A BA63-4: own latest only, not room-visible.
    const state = await x[`${p}State`](f.A,
      { room: f.room });
    assert.equal(state.latest.id, r.id, p);
    assert.equal((await x[`${p}State`](f.B,
      { room: f.room })).latest, null, p);
    assert.equal(state.promotionReady, false, p);
    await assert.rejects(x[`${p}Evaluate`](f.O,
      { room: f.room, clientId: uuid() }),
      code("unavailable"), p);
    await assert.rejects(x[`${p}Evaluate`](f.A,
      { room: f.room, clientId: uuid(), promote: true }),
      code("invalid_request"), p);
  }
  // Corrupt an invariant directly: a bluff vote surviving
  // reveal (votes must be deleted at reveal).
  const round = uuid();
  await f.query(
    `INSERT INTO orbit_bluff_rounds(id,room_id,host,
       client_id,payload_hash,statement,truth,state,
       created_at,expires_at)
     VALUES($1,$2,$3,$4,'h','s',true,'revealed',$5,$6)`,
    [round, f.room, f.a, uuid(),
     new Date(NOW), new Date(NOW + 3600_000)]);
  await f.query(
    `INSERT INTO orbit_bluff_votes(id,round_id,account_id,
       client_id,choice,payload_hash,created_at)
     VALUES($1,$2,$3,$4,'bluff','h',$5)`,
    [uuid(), round, f.b, uuid(), new Date(NOW)]);
  const failed = await x.x03Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(failed.verdict, "synthetic_failed");
  assert.ok(failed.violationCount >= 1);
  assert.equal(failed.promotionReady, false);
  // Corrupt G02: a sound-table note by a non-participant.
  const table = uuid();
  await f.query(
    `INSERT INTO orbit_sound_tables(id,room_id,host,
       client_id,payload_hash,name,state,created_at,
       expires_at)
     VALUES($1,$2,$3,$4,'h','t','open',$5,$6)`,
    [table, f.room, f.a, uuid(),
     new Date(NOW), new Date(NOW + 3600_000)]);
  await f.query(
    `INSERT INTO orbit_table_notes(id,table_id,account_id,
       client_id,note,payload_hash,created_at)
     VALUES($1,$2,$3,$4,'n','h',$5)`,
    [uuid(), table, f.b, uuid(), new Date(NOW)]);
  const g02 = await x.g02Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(g02.verdict, "synthetic_failed");
  assert.ok(g02.violationCount >= 1);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const [, p] of GATES)
    for (const op of [`${p}_evaluate`, `${p}_state`]) {
      const r = await off(f.A, { version: 1, op,
        data: { room: f.room, clientId: uuid(), bogus: 1 } });
      assert.equal(r.status, 403, op);
      assert.equal(r.body.error.code, "unavailable", op);
    }
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_x_gate_evaluations"
  ))[0].n, 0);
  const on = rpc(f.s, featureFlags(
    GATES.map(([flag]) => `${flag}:on`).join(","),
    "lab", false));
  for (const [, p] of GATES) {
    const r = await on(f.A, { version: 1,
      op: `${p}_evaluate`,
      data: { room: f.room, clientId: uuid() } });
    assert.equal(r.status, 200,
      p + JSON.stringify(r.body));
    assert.equal(r.body.result.promotionReady, false);
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.equal(preview.categories.xGateEvaluations, 6);
  assert.equal(Object.keys(preview.categories).length, 90);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  assert.equal(deletion.wouldDelete.xGateEvaluations, 6);
  assert.equal(Object.keys(deletion.wouldDelete).length, 81);
  await f.query(
    `UPDATE orbit_x_gate_evaluations
     SET created_at=$1, expires_at=$2`,
    [new Date(NOW - 31 * 86400_000),
     new Date(NOW - 86400_000)]);
  const counts = await databaseCleanup(f.db,
    () => NOW).runOnce();
  assert.equal(counts.xGateReaped, 6);
  const state = await f.s.xGates.g01State(f.A,
    { room: f.room });
  assert.equal(state.latest, null);
});

test("gate promotion evidence: empty/unknown fail closed 0 promoted; mapping frozen", () => {
  assert.deepEqual(Object.keys(PROMOTION_GATES).sort(),
    ["G01", "G02", "G03", "X01", "X02", "X03", "X04",
     "X05"]);
  assert.deepEqual(PROMOTION_GATES.X03,
    ["F33", "F35", "F56"]);
  assert.deepEqual(PROMOTION_GATES.G01, ["F31"]);
  assert.ok(Object.isFrozen(PROMOTION_GATES));
  const manifest = { ...emptyPromotionManifest(
    "4672c18a88586bc74d450d40ef54e36878c5e3f5"),
    generatedAt: new Date(NOW).toISOString() };
  for (const gate of Object.keys(PROMOTION_GATES)) {
    const r = evaluatePromotionGate(manifest, gate,
      { now: NOW });
    assert.equal(r.verdict, "blocked", gate);
    assert.equal(r.promotedCount, 0, gate);
    assert.equal(r.eligibleCount, 0, gate);
    assert.deepEqual(r.features,
      [...PROMOTION_GATES[gate]], gate);
  }
  for (const bad of ["X99", "x03", null, 42, undefined]) {
    const r = evaluatePromotionGate(manifest, bad,
      { now: NOW });
    assert.equal(r.verdict, "blocked");
    assert.equal(r.promotedCount, 0);
    assert.deepEqual(r.features, []);
  }
  const malformed = evaluatePromotionGate(null, "X03",
    { now: NOW });
  assert.equal(malformed.verdict, "blocked");
  assert.equal(malformed.promotedCount, 0);
});
