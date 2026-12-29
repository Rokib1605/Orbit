// B64-A adversarial: F13/F24 (B63-B new) snapshot-once,
// direct-room cardinality, cleanup retention, no-op touch
// retention defeat, promotion evidence iteration shape.
// Embedded PGlite only; no real-PG/CI/device/provider
// claim, flags OFF, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { messageLayerService } from "../message-layers.mjs";
import { friendshipVaultService } from "../friendship-vault.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { evaluatePromotion } from "../promotion-evidence.mjs";

const code = (c) => (e) => e?.code === c;
const NOW = Date.UTC(2026, 11, 29, 0, 0);
const DAY = 86400_000;

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid(), uuid()];
  const [a, b, c, d] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid(), direct = uuid();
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
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
  });
  const s = sessions(db, () => NOW);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C] = await Promise.all([a, b, c].map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const rev = async (r) => (await query(
    "SELECT revision FROM orbit_rooms WHERE id=$1", [r]))[0].revision;
  return { db, s, a, b, c, d, dev, A, B, C, room, direct,
    query, rev };
}

test("BA64-1 F13/F24 snapshot-once: principal/transaction/input/audience getters cannot flip", async (t) => {
  const f = await fixture(t);
  const r = await f.rev(f.room);
  const rd = await f.rev(f.direct);
  // Flipping principal: validated as a, must not act as b.
  const flipping = () => {
    let reads = 0;
    return { deviceId: f.dev.get(f.a),
      get accountId() { return ++reads === 1 ? f.a : f.b; } };
  };
  const layers = messageLayerService(f.db,
    async () => flipping(), () => NOW);
  const st = await layers.create("x",
    { room: f.room, rev: r, audience: [f.a, f.b] });
  assert.equal((await f.query(
    "SELECT creator FROM orbit_message_layers WHERE id=$1",
    [st.layer]))[0].creator, f.a);
  const vault = friendshipVaultService(f.db,
    async () => flipping(), () => NOW);
  await vault.propose("x",
    { room: f.direct, rev: rd, threshold: 2 });
  assert.equal((await f.query(
    "SELECT proposer FROM orbit_vault_policies WHERE room_id=$1",
    [f.direct]))[0].proposer, f.a);
  // Flipping transaction getter: first read is pinned, the
  // substitute is never used.
  let txReads = 0, substituteUsed = false;
  const flipDb = { get transaction() {
    return ++txReads === 1 ? f.db.transaction
      : async () => { substituteUsed = true;
          throw new Error("substitute"); };
  } };
  const layers2 = messageLayerService(flipDb,
    async () => ({ accountId: f.a, deviceId: f.dev.get(f.a) }),
    () => NOW);
  assert.equal((await layers2.list("x", { room: f.room }))
    .layers.length, 1);
  assert.equal(substituteUsed, false);
  // Throwing input getter pins invalid_request, never raw.
  const evil = {};
  Object.defineProperty(evil, "room", {
    enumerable: true,
    get() { throw new Error("boom"); } });
  await assert.rejects(f.s.messageLayers.list(f.A, evil),
    code("invalid_request"));
  await assert.rejects(f.s.vault.state(f.A, evil),
    code("invalid_request"));
  // Audience element flipping after validation must not
  // insert a non-member outsider into the audience.
  let reads = 0;
  const audience = [f.a, f.b];
  Object.defineProperty(audience, "1", {
    enumerable: true, configurable: true,
    get() { return ++reads <= 4 ? f.b : f.d; } });
  const st2 = await f.s.messageLayers.create(f.A,
    { room: f.room, rev: r, audience });
  const members = (await f.query(
    `SELECT account_id FROM orbit_message_layer_audience
     WHERE layer_id=$1 ORDER BY account_id`, [st2.layer]))
    .map((x) => x.account_id);
  assert.deepEqual(members, [f.a, f.b].sort());
});

test("BA64-2 F13/F24 direct room is exactly two members or unavailable (block bypass)", async (t) => {
  const f = await fixture(t);
  const rd = await f.rev(f.direct);
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.b, f.a]);
  // Third active member in a direct room skipped the block
  // check entirely (BA63-2 pattern in the new modules).
  await f.query(
    "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
    [f.direct, f.c]);
  await assert.rejects(f.s.messageLayers.create(f.A,
    { room: f.direct, rev: rd, audience: [f.a, f.b] }),
    code("unavailable"));
  await assert.rejects(f.s.messageLayers.list(f.A,
    { room: f.direct }), code("unavailable"));
  await assert.rejects(f.s.vault.propose(f.A,
    { room: f.direct, rev: rd, threshold: 2 }),
    code("unavailable"));
  await assert.rejects(f.s.vault.state(f.A, { room: f.direct }),
    code("unavailable"));
  // Plain group room still works.
  const r = await f.rev(f.room);
  assert.equal((await f.s.messageLayers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.b] })).state,
    "pending");
});

test("BA64-3 cleanup reaps closed/revision-stale layers+policies and stale not-active vault", async (t) => {
  const f = await fixture(t);
  const r = await f.rev(f.room);
  const rd = await f.rev(f.direct);
  // Active layer + active vault in the direct room, then
  // the room closes: context refuses closed rooms, so
  // cleanup is the only reap path (BA63-3 pattern).
  const layer = await f.s.messageLayers.create(f.A,
    { room: f.direct, rev: rd, audience: [f.a, f.b] });
  await f.s.messageLayers.consent(f.B,
    { room: f.direct, layer: layer.layer, rev: rd });
  await f.s.vault.propose(f.A,
    { room: f.direct, rev: rd, threshold: 2 });
  await f.s.vault.consent(f.B, { room: f.direct, rev: rd });
  // Pending 2-of-3 vault in the group room, stale: the
  // <2-consent rule retained it forever.
  await f.s.vault.propose(f.A, { room: f.room, rev: r, threshold: 2 });
  await f.s.vault.consent(f.B, { room: f.room, rev: r });
  await f.query(
    "UPDATE orbit_rooms SET closed=true WHERE id=$1", [f.direct]);
  await f.query(
    "UPDATE orbit_vault_policies SET created_at=$1, updated_at=$1 WHERE room_id=$2",
    [new Date(NOW - 91 * DAY), f.room]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts.messageLayersReaped, 1);
  assert.equal(counts.vaultPoliciesReaped, 2);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_message_layers"))[0].n, 0);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_vault_policies"))[0].n, 0);
  // Fresh active layer/policy in an open room persist.
  const layer2 = await f.s.messageLayers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.b] });
  await f.s.messageLayers.consent(f.B,
    { room: f.room, layer: layer2.layer, rev: r });
  await f.s.vault.propose(f.A, { room: f.room, rev: r, threshold: 2 });
  await f.s.vault.consent(f.B, { room: f.room, rev: r });
  await f.s.vault.consent(f.C, { room: f.room, rev: r });
  const counts2 = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.deepEqual([counts2.messageLayersReaped,
    counts2.vaultPoliciesReaped], [0, 0]);
});

test("BA64-4 no-op revoke/cancel does not refresh updated_at (retention defeat)", async (t) => {
  const f = await fixture(t);
  const r = await f.rev(f.room);
  // Pending layer (b never consented) + pending vault
  // (1 consent), both 91 d untouched.
  const layer = await f.s.messageLayers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.b] });
  await f.s.vault.propose(f.A, { room: f.room, rev: r, threshold: 2 });
  const old = new Date(NOW - 91 * DAY);
  await f.query(
    "UPDATE orbit_message_layers SET created_at=$1, updated_at=$1",
    [old]);
  await f.query(
    "UPDATE orbit_vault_policies SET created_at=$1, updated_at=$1",
    [old]);
  // No-op pokes: b revokes a consent never given; c (never
  // consented) revokes/cancels a recovery that is not open.
  await f.s.messageLayers.revoke(f.B,
    { room: f.room, layer: layer.layer });
  await f.s.vault.recoveryCancel(f.C, { room: f.room });
  await f.s.vault.revoke(f.C, { room: f.room });
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.deepEqual([counts.messageLayersReaped,
    counts.vaultPoliciesReaped], [1, 1]);
});

test("BA64-5 promotion evidence iteration/length shape fails closed, never throws raw", () => {
  const commit = "4672c18a88586bc74d450d40ef54e36878c5e3f5";
  const base = { version: 1, commit,
    generatedAt: new Date(NOW).toISOString(), evidence: [] };
  // Iterator that throws mid-iteration.
  const throwing = new Proxy([], {
    get(target, prop, recv) {
      if (prop === Symbol.iterator)
        return function* () { throw new Error("boom"); };
      return Reflect.get(target, prop, recv);
    } });
  let out = evaluatePromotion({ ...base, evidence: throwing },
    { now: NOW });
  // B64 integrator: C snapshot never invokes iterator; empty
  // evidence is a valid manifest, blocked with nobody eligible.
  assert.deepEqual([out.valid, out.verdict, out.eligibleCount,
    out.promotedCount], [true, "blocked", 0, 0]);
  // Length getter that throws.
  const badLength = new Proxy([], {
    get(target, prop, recv) {
      if (prop === "length") throw new Error("boom");
      return Reflect.get(target, prop, recv);
    } });
  out = evaluatePromotion({ ...base, evidence: badLength },
    { now: NOW });
  assert.deepEqual([out.valid, out.verdict, out.eligibleCount],
    [false, "blocked", 0]);
  // Iterator yielding far beyond the declared cap while
  // length lies small: bounded, blocked, shape error.
  const entry = { feature: "F01", kind: "ci", result: "pass",
    commit, artifactSha256: "c66cf5a06b51e90b422d5005fef6c02af4939f9141e4c4896adea7dbc4ce7340",
    capturedAt: new Date(NOW).toISOString(),
    environment: "ci", synthetic: false };
  const endless = new Proxy([], {
    get(target, prop, recv) {
      if (prop === "length") return 0;
      if (prop === Symbol.iterator)
        return function* () {
          for (let i = 0; i < 100000; i++) yield entry;
        };
      return Reflect.get(target, prop, recv);
    } });
  out = evaluatePromotion({ ...base, evidence: endless },
    { now: NOW });
  // Integrator C semantics: iterator never invoked, length-0
  // evidence yields nobody eligible (no shape error needed).
  assert.deepEqual([out.valid, out.verdict, out.eligibleCount],
    [true, "blocked", 0]);
  // Plain empty manifest still evaluates (blocked, valid).
  out = evaluatePromotion(base, { now: NOW });
  assert.deepEqual([out.valid, out.verdict, out.eligibleCount],
    [true, "blocked", 0]);
});
