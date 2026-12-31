// B63-A adversarial: F03 double-lock snapshot/cardinality/
// retention, X-gate state visibility, promotion eligible-on-
// error. Embedded PGlite only; no real-PG/CI/device/provider
// claim, flags OFF, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { doubleLockService } from "../double-lock.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { evaluatePromotion, evaluatePromotionGate,
  PROMOTION_FEATURES, PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";

const code = (c) => (e) => e?.code === c;
const NOW = Date.UTC(2026, 11, 29, 0, 0);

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

test("BA63-1 double-lock snapshot-once: principal/transaction/input getters cannot flip", async (t) => {
  const f = await fixture(t);
  const r = await f.rev(f.direct);
  // Principal getter: first read is A (validated), second
  // read was B (acted on) -- consent must be A's, never B's.
  let reads = 0;
  const flipping = {};
  Object.defineProperties(flipping, {
    accountId: { enumerable: true,
      get: () => (++reads === 1 ? f.a : f.b) },
    deviceId: { enumerable: true, value: f.dev.get(f.a) },
  });
  const dl = doubleLockService(f.db, async () => flipping,
    () => NOW);
  const st = await dl.optIn("tok", { room: f.direct, rev: r });
  assert.equal(st.ownConsent, true);
  const consents = await f.query(
    "SELECT account_id FROM orbit_double_lock_consents");
  assert.deepEqual(consents.map((x) => x.account_id), [f.a],
    "flipping principal acted as the second-read account");
  // Transaction getter: the function validated at wiring is
  // the function pinned; a second-read substitute never runs.
  let txReads = 0, evil = 0;
  const dbShim = {};
  Object.defineProperty(dbShim, "transaction", {
    enumerable: true,
    get: () => (++txReads === 1
      ? f.db.transaction
      : async () => { evil++; throw new Error("evil"); }),
  });
  const dl2 = doubleLockService(dbShim,
    async () => ({ accountId: f.b, deviceId: f.dev.get(f.b) }),
    () => NOW);
  const st2 = await dl2.state("tok", { room: f.direct });
  assert.equal(st2.consentCount, 1);
  assert.equal(evil, 0, "second-read transaction pinned");
  // Throwing input getter is the pinned invalid_request,
  // never a raw throw (rpc internal_error).
  const bad = {};
  Object.defineProperty(bad, "room", {
    enumerable: true,
    get: () => { throw new Error("boom"); } });
  await assert.rejects(f.s.doubleLock.state(f.A, bad),
    code("invalid_request"));
});

test("BA63-2 double-lock direct room must have exactly two members (block cannot be bypassed)", async (t) => {
  const f = await fixture(t);
  const dl = f.s.doubleLock;
  // Corrupt/legacy direct room gains a third active member;
  // the A-B block check keyed on members.length===2 was
  // skipped, so a blocked pair could still opt in.
  await f.query(
    "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
    [f.direct, f.c]);
  await f.query(
    "INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.b, f.a]);
  const r = await f.rev(f.direct);
  await assert.rejects(dl.optIn(f.A, { room: f.direct, rev: r }),
    code("unavailable"));
  await assert.rejects(dl.state(f.A, { room: f.direct }),
    code("unavailable"));
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_double_locks"))[0].n, 0);
});

test("BA63-3 cleanup reaps closed/stale-revision and stale pending double locks", async (t) => {
  const f = await fixture(t);
  const dl = f.s.doubleLock;
  // Locked direct room, then block-style close + revision
  // bump: context refuses closed rooms, so the lazy reset
  // can never run and 2-consent locks were never reaped.
  const rd = await f.rev(f.direct);
  await dl.optIn(f.A, { room: f.direct, rev: rd });
  await dl.optIn(f.B, { room: f.direct, rev: rd });
  await f.query(
    `UPDATE orbit_rooms SET closed=true, revision=revision+1
     WHERE id=$1`, [f.direct]);
  // Pending group lock (2 of 3 consented) untouched 91 d:
  // <2-consent reap rule kept it forever.
  const rg = await f.rev(f.room);
  await dl.optIn(f.A, { room: f.room, rev: rg });
  await dl.optIn(f.B, { room: f.room, rev: rg });
  await f.query(
    `UPDATE orbit_double_locks SET created_at=$1, updated_at=$1
     WHERE room_id=$2`,
    [new Date(NOW - 91 * 86400_000), f.room]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts.doubleLockReaped, 2,
    JSON.stringify(counts.doubleLockReaped));
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_double_locks"))[0].n, 0);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_double_lock_consents"))[0].n,
    0);
  // A fresh locked room still persists (not reaped).
  const room2 = uuid();
  await f.query(
    "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
    [room2, f.a]);
  for (const id of [f.a, f.b])
    await f.query(
      "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room2, id]);
  const r2 = await f.rev(room2);
  await dl.optIn(f.A, { room: room2, rev: r2 });
  await dl.optIn(f.B, { room: room2, rev: r2 });
  const counts2 = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts2.doubleLockReaped, 0);
  assert.equal((await dl.state(f.A, { room: room2 })).state,
    "locked");
});

test("BA63-4 x-gate state shows only the caller's own evaluation", async (t) => {
  const f = await fixture(t);
  const x = f.s.xGates;
  const ev = await x.x02Evaluate(f.A,
    { room: f.room, clientId: uuid() });
  assert.equal(ev.promotionReady, false);
  // B is a room member but the evaluation's account-scoped
  // own-row counts are A's; state must not hand them to B.
  const other = await x.x02State(f.B, { room: f.room });
  assert.equal(other.latest, null,
    "another member's evaluation leaked via state");
  const own = await x.x02State(f.A, { room: f.room });
  assert.equal(own.latest?.id, ev.id);
  assert.equal(own.promotionReady, false);
});

test("BA63-5 promotion: malformed extras clear eligible, not just verdict", () => {
  const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5"; // B65-B realistic fixture
  const env = { real_postgres: "real_postgres", ci: "ci",
    device: "physical_device", provider: "provider",
    owner_approval: "owner", security_review: "review" };
  const iso = new Date(NOW).toISOString();
  const manifest = { version: 1, commit: COMMIT,
    generatedAt: iso,
    evidence: PROMOTION_FEATURES.flatMap((feature) =>
      PROMOTION_EVIDENCE_KINDS.map((kind) => ({
        feature, kind, result: "pass", commit: COMMIT,
        artifactSha256: ({ real_postgres: "111966f3307173a69adf5faef29a843bcc866d71af13bb2a32bb0944100f3c9e", ci: "c858d3902a3fd4ca792b3afec6129b8e026cf31c774818ff3c5364c1ab4e69ae", device: "e5cf893445a188d8e0948a10819ee8541c44b309deb40ee99cc3c92397af4caf", provider: "c7c89c7e87a7e8818ed6d4aee6703f64321b41ac3bcc4ecf8608c07c8ceaaf7b", owner_approval: "a441776b5ed08fa9db12d43f6594120691375decfe685c8405ac5fa56198250d", security_review: "0fce54b7d231c0a68f01f9928b91d285b8f6c20820f1900129a91b5ab5c87197" }[kind]), capturedAt: iso, // B65-B realistic distinct artifact per kind
        environment: env[kind], synthetic: false }))) };
  const clean = evaluatePromotion(manifest, { now: NOW });
  assert.equal(clean.eligibleCount, 56);
  assert.equal(clean.verdict, "eligible_for_owner_promotion");
  manifest.evidence.push({ bogus: true });
  const r = evaluatePromotion(manifest, { now: NOW });
  assert.equal(r.valid, false);
  assert.equal(r.verdict, "blocked");
  assert.equal(r.eligibleCount, 0,
    "eligible stayed populated beside valid:false");
  assert.deepEqual(r.eligible, []);
  assert.equal(r.promotedCount, 0);
  const gate = evaluatePromotionGate(manifest, "G01",
    { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.eligibleCount, 0);
  assert.deepEqual(gate.eligible, []);
});
