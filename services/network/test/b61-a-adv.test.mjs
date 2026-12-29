// B61-A adversarial/full: B60 surfaces (X01/X02 gates,
// promotion checker, notifications construction-refusal,
// provider residuals). Embedded PGlite only; flags OFF,
// 0/56 production-promoted, no provider claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { xGateService } from "../x-gates.mjs";
import { evaluatePromotion, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS } from
  "../promotion-evidence.mjs";
import { notificationDispatcher } from
  "../notifications.mjs";
import { validateAuthContract } from
  "../auth-ceremony.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { store } from "../../identity/store.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const U = "123e4567-e89b-42d3-a456-426614174000";

test("BA61-1 x-gates direct construction is pinned, shapeless wiring refuses pinned", async () => {
  const resolve = async () => ({ accountId: U, deviceId: U });
  // Swapping database.transaction after wiring must not
  // retarget ops (BA60-3 parity; x-gates was new in B60).
  let good = 0, evil = 0;
  const db = { transaction: async () => {
    good++; throw Object.assign(new Error("g"),
      { code: "good_db" }); } };
  const x = xGateService(db, resolve);
  db.transaction = async () => {
    evil++; throw Object.assign(new Error("e"),
      { code: "evil_db" }); };
  await assert.rejects(x.x01State("a", { room: U }),
    code("good_db"));
  assert.equal(good, 1); assert.equal(evil, 0);
  // Array / function / shapeless database and a
  // non-function resolve refuse pinned, never raw, and
  // never wire the carried transaction.
  const arr = [];
  arr.transaction = async () => {
    throw Object.assign(new Error("a"), { code: "arr" }); };
  const fnDb = () => {};
  fnDb.transaction = arr.transaction;
  for (const bad of [arr, fnDb, {}, null, undefined])
    await assert.rejects(
      xGateService(bad, resolve).x01State("a", { room: U }),
      code("unavailable"));
  const okDb = { transaction: async (fn) =>
    fn({ query: async () => ({ rows: [] }) }) };
  await assert.rejects(
    xGateService(okDb, null).x01State("a", { room: U }),
    code("sign_in"));
  // Array / function resolve results carrying the ids are
  // shapeless principals, not a session.
  const arrRes = []; arrRes.accountId = U; arrRes.deviceId = U;
  const fnRes = () => {};
  fnRes.accountId = U; fnRes.deviceId = U;
  for (const bad of [arrRes, fnRes])
    await assert.rejects(
      xGateService(okDb, async () => bad)
        .x01State("a", { room: U }), code("sign_in"));
  // Symbol-keyed extra fields are extra fields.
  await assert.rejects(
    xGateService(okDb, resolve).x01State("a",
      { room: U, [Symbol("promote")]: true }),
    code("invalid_request"));
});

test("BA61-2 x-gates expired replay re-evaluates, pool pre-window violates, deep favour chain survives", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), dev = uuid(), room = uuid();
  await db.transaction(async (q) => {
    await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [a, a]);
    await q.query(
      "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [dev, a]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    await q.query(
      "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, a]);
  });
  const s = sessions(db, () => NOW);
  const A = (await s.issue({ issuer: "test", subject: a,
    deviceId: dev })).access;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  // Expired evaluation replayed with the same clientId
  // returned the stale verdict as duplicate forever
  // (state already hides expired rows).
  const clientId = uuid();
  const first = await s.xGates.x01Evaluate(A,
    { room, clientId });
  await query(
    `UPDATE orbit_x_gate_evaluations
     SET created_at=$1, expires_at=$2 WHERE id=$3`,
    [new Date(NOW - 31 * 86400_000),
     new Date(NOW - 86400_000), first.id]);
  const replay = await s.xGates.x01Evaluate(A,
    { room, clientId });
  assert.equal(replay.duplicate, false);
  assert.notEqual(replay.id, first.id);
  assert.equal(replay.promotionReady, false);
  // Pool submission created before the session/window
  // opened passed the consent+window check (only the
  // window end was compared).
  const pool = uuid();
  await query(
    `INSERT INTO orbit_pool_sessions
       (id,room_id,host,client_id,payload_hash,label,
        window_ends_at,state,created_at,expires_at)
     VALUES($1,$2,$3,$4,'h','pool',$5,'open',$6,$7)`,
    [pool, room, a, uuid(), new Date(NOW + 1800_000),
     new Date(NOW), new Date(NOW + 3600_000)]);
  await query(
    `INSERT INTO orbit_pool_participants
       (session_id,account_id,client_id,consent,state,joined_at)
     VALUES($1,$2,$3,true,'active',$4)`,
    [pool, a, uuid(), new Date(NOW)]);
  await query(
    `INSERT INTO orbit_pool_submissions
       (session_id,account_id,client_id,payload_hash,
        moment_ref,created_at)
     VALUES($1,$2,$3,'h','ref:early',$4)`,
    [pool, a, uuid(), new Date(NOW - 60_000)]);
  const x02 = await s.xGates.x02Evaluate(A,
    { room, clientId: uuid() });
  const poolCheck = x02.checks.find(
    (c) => c.id === "pool_consent_and_window");
  assert.equal(poolCheck.status, "fail");
  assert.ok(poolCheck.violations >= 1);
  assert.equal(x02.verdict, "synthetic_failed");
  // A long done-favour chain overflowed the recursive
  // cycle DFS (raw RangeError) instead of evaluating.
  const N = 12000;
  await query(
    `INSERT INTO orbit_accounts
     SELECT ('00000000-0000-4000-8000-' ||
       lpad(to_hex(i),12,'0'))::uuid, 'chain', 'chain-' || i
     FROM generate_series(0,$1) AS i`, [N]);
  await query(
    `INSERT INTO orbit_favour_requests
       (id,room_id,requester,helper,client_id,payload_hash,
        label,state,created_at,expires_at,terminal_at)
     SELECT ('00000000-0000-4000-9000-' ||
         lpad(to_hex(i),12,'0'))::uuid, $2,
       ('00000000-0000-4000-8000-' ||
         lpad(to_hex(i+1),12,'0'))::uuid,
       ('00000000-0000-4000-8000-' ||
         lpad(to_hex(i),12,'0'))::uuid,
       ('00000000-0000-4000-9000-' ||
         lpad(to_hex(i),12,'0'))::uuid,
       'h', NULL, 'done', $3, $4, $3
     FROM generate_series(0,$1) AS i`,
    [N - 1, room, new Date(NOW - 3600_000),
     new Date(NOW + 3600_000)]);
  const x01 = await s.xGates.x01Evaluate(A,
    { room, clientId: uuid() });
  const favour = x01.checks.find(
    (c) => c.id === "favour_circular_approval_detection");
  assert.equal(favour.status, "pass");
  assert.equal(favour.observed, 0);
  assert.equal(x01.promotionReady, false);
});

const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5"; // B65-B realistic fixture
const NOW_ISO = new Date(NOW).toISOString();
function fullManifest() {
  const env = { real_postgres: "real_postgres",
    ci: "ci", device: "physical_device",
    provider: "provider", owner_approval: "owner",
    security_review: "review" };
  return { version: 1, commit: COMMIT,
    generatedAt: NOW_ISO,
    evidence: PROMOTION_FEATURES.flatMap((feature) =>
      PROMOTION_EVIDENCE_KINDS.map((kind) => ({
        feature, kind, result: "pass", commit: COMMIT,
        artifactSha256: ({ real_postgres: "111966f3307173a69adf5faef29a843bcc866d71af13bb2a32bb0944100f3c9e", ci: "c858d3902a3fd4ca792b3afec6129b8e026cf31c774818ff3c5364c1ab4e69ae", device: "e5cf893445a188d8e0948a10819ee8541c44b309deb40ee99cc3c92397af4caf", provider: "c7c89c7e87a7e8818ed6d4aee6703f64321b41ac3bcc4ecf8608c07c8ceaaf7b", owner_approval: "a441776b5ed08fa9db12d43f6594120691375decfe685c8405ac5fa56198250d", security_review: "0fce54b7d231c0a68f01f9928b91d285b8f6c20820f1900129a91b5ab5c87197" }[kind]), // B65-B: realistic distinct artifact per kind
        capturedAt: NOW_ISO, environment: env[kind],
        synthetic: false }))) };
}

test("BA61-3 promotion checker malformed extras and shape laundering fail closed", () => {
  // A malformed/unknown extra entry beside complete
  // evidence left valid:false yet verdict eligible
  // (CLI exit 0): errors must block the verdict.
  for (const extra of [{ bogus: true },
      { feature: "F99", kind: "ci", result: "pass",
        commit: COMMIT, artifactSha256: "c66cf5a06b51e90b422d5005fef6c02af4939f9141e4c4896adea7dbc4ce7340",
        capturedAt: NOW_ISO, environment: "ci",
        synthetic: false }]) {
    const m = fullManifest();
    m.evidence.push(extra);
    const r = evaluatePromotion(m, { now: NOW });
    assert.equal(r.valid, false);
    assert.equal(r.verdict, "blocked");
    assert.equal(r.promotedCount, 0);
  }
  // Symbol-keyed waiver fields are extra fields.
  const sym = fullManifest();
  sym[Symbol("waiver")] = true;
  sym.evidence[0][Symbol("waiver")] = true;
  const rs = evaluatePromotion(sym, { now: NOW });
  assert.equal(rs.verdict, "blocked");
  assert.equal(rs.eligibleCount, 0);
  // Proxy ownKeys flip: keys were captured, then
  // exactKeys re-read them and saw the clean shape.
  let reads = 0;
  const withWaiver = fullManifest();
  withWaiver.waiver = true;
  const prox = new Proxy(withWaiver, {
    ownKeys(target) {
      reads++;
      return reads === 1
        ? Reflect.ownKeys(target)
        : ["version", "commit", "generatedAt", "evidence"];
    } });
  const rp = evaluatePromotion(prox, { now: NOW });
  assert.equal(rp.verdict, "blocked");
  assert.equal(rp.eligibleCount, 0);
  // Array/function options carrying now are shapeless;
  // maxAgeDays cannot widen past the 90-day cap.
  const arrOpts = []; arrOpts.now = NOW;
  const fnOpts = () => {}; fnOpts.now = NOW;
  for (const opts of [arrOpts, fnOpts])
    assert.equal(evaluatePromotion(fullManifest(), opts)
      .verdict, "blocked");
  assert.equal(evaluatePromotion(fullManifest(),
    { now: NOW, maxAgeDays: 365 }).verdict, "blocked");
  // Sanity: the clean manifest is still eligible-only.
  const clean = evaluatePromotion(fullManifest(),
    { now: NOW });
  assert.equal(clean.verdict,
    "eligible_for_owner_promotion");
  assert.equal(clean.promotedCount, 0);
});

test("BA61-4 notifications shapeless mute shapes fail closed, never raw or muted", async () => {
  const mk = (database) => notificationDispatcher({
    database,
    pushTokens: { targets: async () =>
      [{ deviceId: "d1", provider: "fcm" }] },
    provider: { send: async () => ({ ok: true }) } });
  // BigInt/Symbol mute_until crashed raw TypeError.
  for (const muteUntil of [10n, Symbol("m")]) {
    const d = mk({ transaction: async (fn) => fn({
      query: async () => ({ rows: [{ mute_until: muteUntil }] }) }) });
    await assert.rejects(
      d.dispatch("acct", "k1", "message", "room1"),
      code("unavailable"));
  }
  // A function-shaped query result carrying rows
  // suppressed dispatch as muted.
  const fnResult = () => {};
  fnResult.rows = [{ mute_until: Date.now() + 60_000 }];
  const d2 = mk({ transaction: async (fn) => fn({
    query: async () => fnResult }) });
  await assert.rejects(
    d2.dispatch("acct", "k1", "message", "room1"),
    code("unavailable"));
  // A transaction that never runs the mute query and
  // returns truthy suppressed dispatch as muted.
  const d3 = mk({ transaction: async () => true });
  await assert.rejects(
    d3.dispatch("acct", "k1", "message", "room1"),
    code("unavailable"));
});

test("BA61-5 provider function-shaped wiring/results are shapeless", async () => {
  // Function options carrying fixture:true bypassed
  // provider presence in lab (array parity, B60-C).
  const fnOpts = () => {}; fnOpts.fixture = true;
  const contract = validateAuthContract(
    { ADDA_MODE: "lab" }, fnOpts);
  assert.equal(contract.ok, false);
  assert.equal(contract.reason, "provider_misconfigured");
  // Function objectStore carrying put/get wired media
  // grants (array parity, B59-C).
  const fnStore = () => {};
  fnStore.put = async () => ({ sizeBytes: 1, duplicate: false });
  fnStore.get = async () => new Uint8Array(1);
  assert.throws(() => mediaGrants({ enabled: true,
    mode: "lab", objectStore: fnStore,
    authorize: async () => true }), code("unavailable"));
  // Function database pinned its transaction in
  // push-tokens, and function results carrying
  // rows/rowCount were served as targets/prunes.
  const fnDb = () => {};
  fnDb.transaction = async (fn) => fn({ query: async () => {
    const r = () => {};
    r.rows = [{ deviceId: "d1", provider: "fcm",
      tokenHash: "A".repeat(43) }];
    return r; } });
  const pt = pushTokens(fnDb,
    async () => ({ accountId: "a", deviceId: "d" }));
  await assert.rejects(pt.targets("acct"),
    code("unavailable"));
  const fnResultDb = { transaction: async (fn) => fn({
    query: async () => {
      const r = () => {}; r.rowCount = 1; return r; } }) };
  const pt2 = pushTokens(fnResultDb,
    async () => ({ accountId: "a", deviceId: "d" }));
  assert.deepEqual(await pt2.removeTarget(
    "d1", "fcm", "A".repeat(43)), { removed: false });
  const fnRowsDb = { transaction: async (fn) => fn({
    query: async () => {
      const r = () => {};
      r.rows = [{ deviceId: "d1", provider: "fcm",
        tokenHash: "A".repeat(43) }];
      return r; } }) };
  assert.deepEqual(await pushTokens(fnRowsDb,
    async () => ({ accountId: "a", deviceId: "d" }))
    .targets("acct"), []);
});

test("BA61-6 identity store array credential is shapeless", () => {
  const s = store(":memory:");
  const u = s.account("iss", "sub", "alias");
  const cred = [];
  cred.id = "cred1";
  cred.publicKey = new Uint8Array([1, 2, 3]);
  cred.counter = 0;
  assert.throws(() => s.register(u.id, cred, "phone"),
    (e) => e.status === 400);
  // Plain credential still registers.
  const ok = s.register(u.id,
    { id: "cred2", publicKey: new Uint8Array([1, 2, 3]),
      counter: 0 }, "phone");
  assert.ok(ok.tokens.access);
});
