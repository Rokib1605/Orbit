// B48-C: identity store/server/fixture internals + MLS
// coordination seams snapshot parity. Getter/Proxy-shaped
// wiring inputs must fail closed with the pinned error, never
// crash raw, and a value validated once must be the value
// used (no validate-then-use flip). Fixture/synthetic only,
// no credentials, gates unchanged, no crypto claim.
import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import * as oidc from "openid-client";
import { store, Rejected } from "../../identity/store.mjs";
import { fixture } from "../../identity/fixture.mjs";
import { identity, listenLab } from "../../identity/server.mjs";
import { mlsService, pruneMlsRetention, queueDeviceRevocation,
  rosterHash } from "../mls.mjs";

const boom = () => { throw new Error("getter boom"); };
const throwing = (field) => Object.defineProperty({}, field,
  { enumerable: true, get: boom });
const flip = (obj, field, first, rest) => {
  let reads = 0;
  Object.defineProperty(obj, field, { enumerable: true,
    get: () => (++reads === 1 ? first : rest) });
  return () => reads;
};
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const THUMB = "t".repeat(43);
const pinned = (status, code) => (e) => e instanceof Rejected &&
  e.status === status && e.message === code;
const invalidReq = (e) => e.code === "invalid_request" &&
  e.message !== "getter boom";

test("store: constructor/clock/options pinned, pending exact-true", () => {
  assert.throws(() => store(":memory:", Date.now, null),
    pinned(400, "invalid_request"));
  assert.throws(() => store(":memory:", Date.now, "alpha"),
    pinned(400, "invalid_request"));
  assert.throws(() => store(":memory:", Date.now, throwing("alpha1")),
    pinned(400, "invalid_request"));
  assert.throws(() => store(42), pinned(400, "invalid_request"));
  assert.throws(() => store(":memory:", "now"),
    pinned(400, "invalid_request"));
  // Throwing / non-finite clock fails pinned, never raw and
  // never mints a session stamped NaN.
  const bad = store(":memory:", () => { throw new Error("clock boom"); });
  const u = bad.account("https://id.invalid", "u1", "U One");
  assert.throws(() => bad.register(u.id,
    { id: "cred-1", publicKey: new Uint8Array([1]), counter: 0 },
    "Phone"), pinned(503, "unavailable"));
  bad.close();
  const nan = store(":memory:", () => NaN);
  assert.throws(() => nan.devices("whoever"),
    pinned(503, "unavailable"));
  nan.close();
  // actor pending is exact-true: "false" must not let a
  // pending device act as trusted.
  const s = store();
  try {
    const user = s.account("https://id.invalid", "u2", "U Two");
    s.register(user.id,
      { id: "cred-a", publicKey: new Uint8Array([1]), counter: 0 },
      "First");
    const second = s.register(user.id,
      { id: "cred-b", publicKey: new Uint8Array([2]), counter: 0 },
      "Second");
    assert.throws(() => s.actor(second.tokens.access, "false"),
      pinned(403, "awaiting_approval"));
    assert.equal(s.actor(second.tokens.access, true).status, "pending");
    assert.throws(() => s.devices({}), pinned(400, "invalid_request"));
    assert.throws(() => s.devices("x".repeat(1000)),
      pinned(400, "invalid_request"));
  } finally { s.close(); }
});

test("store: register credential + mutate data snapshotted once", () => {
  const s = store();
  try {
    const user = s.account("https://id.invalid", "u3", "U Three");
    const cred = { publicKey: new Uint8Array([9]) };
    flip(cred, "id", "cred-good", "cred-evil");
    flip(cred, "counter", 0, 999);
    const { tokens } = s.register(user.id, cred, "Phone");
    // Stored credential is the validated one: authenticate
    // against cred-good at counter 0 -> 1 works.
    assert.ok(s.authenticate(user.id, "cred-good", 0, 1).access);
    // Throwing mutate getter: auth first (401 for a bad
    // token), then pinned 400 -- never the raw getter error.
    assert.throws(() => s.mutate("bad-token", throwing("op")),
      pinned(401, "sign_in"));
    assert.throws(() => s.mutate(tokens.access, throwing("op")),
      pinned(400, "invalid_request"));
    // B78-B: register shape failures are pinned
    // invalid_request (was the check() default unavailable).
    assert.throws(() => s.register(user.id, throwing("id"), "X"),
      pinned(400, "invalid_request"));
  } finally { s.close(); }
});

test("fixture: redirect params snapshotted, ctor/fetch pinned", async () => {
  await assert.rejects(fixture(null, "https://orbit.invalid"),
    (e) => e instanceof Rejected);
  await assert.rejects(fixture("orbit-local", "http://evil.example"),
    (e) => e instanceof Rejected);
  await assert.rejects(fixture("orbit-local", "https://orbit.invalid/"),
    (e) => e instanceof Rejected);
  const f = await fixture("orbit-local", "https://orbit.invalid");
  const params = { nonce: "nonce-1", code_challenge: "chal-1" };
  flip(params, "redirect_uri",
    "https://client.invalid/orbit/callback",
    "https://evil.example/steal");
  flip(params, "state", "state-1", "state-evil");
  const url = new URL(f.redirect(params, "Rokib"));
  assert.equal(url.origin, "https://client.invalid");
  assert.equal(url.searchParams.get("state"), "state-1");
  assert.throws(() => f.redirect(throwing("state"), "Rokib"),
    (e) => e instanceof Rejected && e.message !== "getter boom");
  // Token fetch: missing code_verifier / unreadable options
  // are the pinned refusal, not a raw digest TypeError.
  const fetchStub = f.config[oidc.customFetch];
  const code = url.searchParams.get("code");
  const body = new URLSearchParams({
    code, redirect_uri: "https://client.invalid/orbit/callback",
  }).toString();
  await assert.rejects(
    fetchStub("https://orbit.invalid/token", { body }),
    (e) => e instanceof Rejected);
  await assert.rejects(
    fetchStub("https://orbit.invalid/token", throwing("body")),
    (e) => e instanceof Rejected && e.message !== "getter boom");
  await assert.rejects(fetchStub(throwing("toString"), {}),
    (e) => e instanceof Rejected);
});

async function expectLabReject(args) {
  let app = null, err = null;
  try { app = await listenLab(...args); } catch (e) { err = e; }
  if (app) app.server.close();
  assert.ok(err instanceof Rejected && err.message !== "getter boom",
    `expected pinned Rejected, got ${err || "a listening server"}`);
  return err;
}
const labAuth = { begin: async () => ({ url: "https://id.invalid/a",
  proof: {} }), finish: async () => ({}) };

test("identity server: options/auth/webauthn snapshotted + pinned", async () => {
  await assert.rejects(identity("fixture"),
    pinned(400, "invalid_request"));
  await assert.rejects(identity(null), pinned(400, "invalid_request"));
  await assert.rejects(identity(throwing("fixture")),
    pinned(400, "invalid_request"));
  await expectLabReject([throwing("fixture"), labAuth, {}]);
  await expectLabReject([null, labAuth, {}]);
  await expectLabReject([{ fixture: true, path: 42 }, labAuth, {}]);
  await expectLabReject([{ fixture: true, watchTimeout: NaN },
    labAuth, {}]);
  await expectLabReject([{ fixture: true }, null, {}]);
  await expectLabReject([{ fixture: true },
    { begin: "x", finish: async () => ({}) }, {}]);
  await expectLabReject([{ fixture: true }, labAuth,
    throwing("generateRegistrationOptions")]);
  await expectLabReject([{ fixture: true }, labAuth, null]);
  // auth.begin is pinned at construction: a flipping getter
  // cannot swap the provider after wiring.
  let evil = false;
  const auth = { finish: async () => ({}) };
  flip(auth, "begin",
    async () => ({ url: "https://id.invalid/good", proof: {} }),
    async () => { evil = true;
      return { url: "https://evil.example/", proof: {} }; });
  const app = await listenLab({ fixture: true }, auth, {});
  try {
    const port = app.server.address().port;
    const body = await new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, method: "POST",
        path: "/login",
        headers: { host: `localhost:${port}`,
          origin: `http://localhost:${port}`,
          "content-type": "application/json" } }, (res) => {
        let d = ""; res.on("data", (c) => d += c);
        res.on("end", () => resolve(d));
      });
      req.on("error", reject);
      req.end(JSON.stringify({ account: "Rokib" }));
    });
    assert.equal(JSON.parse(body).url, "https://id.invalid/good");
    assert.equal(evil, false);
  } finally { app.server.close(); }
});

test("mls helpers: rosterHash/revocation/prune snapshot + validate", async () => {
  const ids = [];
  const reads = flip(ids, "0", A, B);
  ids.length = 1;
  assert.equal(rosterHash(ids), rosterHash([A]));
  assert.equal(reads(), 1);
  const hostile = [];
  Object.defineProperty(hostile, "0", { enumerable: true, get: boom });
  hostile.length = 1;
  assert.throws(() => rosterHash(hostile), invalidReq);
  let queries = 0;
  const db = { query: async () => { queries++;
    return { rows: [], rowCount: 0 }; } };
  await assert.rejects(queueDeviceRevocation(null, A, B), invalidReq);
  await assert.rejects(queueDeviceRevocation(db, "not-a-uuid", B),
    invalidReq);
  await assert.rejects(queueDeviceRevocation(db, A, {}), invalidReq);
  assert.equal(queries, 0);
  assert.deepEqual(await queueDeviceRevocation(db, A, B), { groups: 0 });
  await assert.rejects(pruneMlsRetention(db, throwing("enabled")),
    invalidReq);
  await assert.rejects(pruneMlsRetention(db, null), invalidReq);
  await assert.rejects(pruneMlsRetention(throwing("query"),
    { enabled: true, retentionDays: 30 }), invalidReq);
  await assert.rejects(pruneMlsRetention(db,
    { enabled: true, retentionDays: 30, now: "soon" }), invalidReq);
  // Disabled prune still deletes nothing and needs no db.
  const off = await pruneMlsRetention(null, { enabled: "true" });
  assert.equal(off.enabled, false);
});

const fakeDb = (handler) => ({ query: async (sql, params) =>
  handler(sql, params) });
const principal = async () => ({ accountId: A, deviceId: B });

test("mlsService: ctor/clock/principal pinned", async () => {
  assert.throws(() => mlsService(null, principal), /mls/);
  assert.throws(() => mlsService({ transaction: async () => {} },
    "resolve"), /mls/);
  assert.throws(() => mlsService({ transaction: async () => {} },
    principal, "now"), /clock/);
  const database = { transaction: async (work) => work(fakeDb(
    async () => ({ rows: [{ stock: 0, lastResort: 0,
      nextExpiry: null }] }))) };
  const badClock = mlsService(database, principal,
    () => { throw new Error("clock boom"); });
  await assert.rejects(badClock.keyPackageStatus("access"),
    (e) => e.code === "unavailable" && e.message !== "clock boom");
  // Shapeless principal never reaches a query.
  let queries = 0;
  const counting = { transaction: async (work) => work(fakeDb(
    async () => { queries++; return { rows: [] }; })) };
  const shapeless = mlsService(counting, async () => ({}));
  await assert.rejects(shapeless.keyPackageStatus("access"),
    (e) => e.code === "unavailable");
  assert.equal(queries, 0);
  const flipping = {};
  flip(flipping, "accountId", A, C);
  flip(flipping, "deviceId", B, C);
  const svc = mlsService(database, async () => flipping);
  assert.equal((await svc.keyPackageStatus("access")).stock, 0);
});

test("mls data snapshot: register/claim validated value is used", async () => {
  const seen = [];
  const db = fakeDb(async (sql, params) => {
    seen.push([sql, params]);
    if (sql.includes("count(*) FILTER")) return { rows: [{
      regular: 0, lastResort: 0, stock: 1 }] };
    if (sql.includes("orbit_device_keys"))
      return { rows: [{ thumbprint: THUMB }] };
    if (sql.includes("count(*)::int")) return { rows: [{ n: 1 }] };
    return { rows: [] };
  });
  const database = { transaction: async (work) => work(db) };
  const svc = mlsService(database, principal);
  const data = { ttlMinutes: 60 };
  flip(data, "package", "good-package", "x".repeat(100_000));
  flip(data, "credentialThumbprint", THUMB, "u".repeat(43));
  await svc.registerKeyPackage("access", data);
  const insert = seen.find(([sql]) =>
    sql.includes("INSERT INTO orbit_mls_key_packages"));
  assert.ok(insert, "insert ran");
  assert.equal(insert[1][4], "good-package");
  assert.equal(insert[1][7], THUMB);
  await assert.rejects(svc.registerKeyPackage("access",
    throwing("package")), invalidReq);
  await assert.rejects(svc.claimKeyPackage("access",
    throwing("deviceId")), invalidReq);
  await assert.rejects(svc.createGroup("access", throwing("room")),
    invalidReq);
  await assert.rejects(svc.state("access", throwing("room")),
    invalidReq);
  await assert.rejects(svc.queueWelcome("access", throwing("room")),
    invalidReq);
  await assert.rejects(svc.fetchCommits("access", throwing("room")),
    invalidReq);
  // Claim: deviceId read once, every query names that device.
  const claimSeen = [];
  const claimDb = fakeDb(async (sql, params) => {
    claimSeen.push(params);
    if (sql.includes("FROM orbit_devices"))
      return { rows: [{ account_id: A }] };
    if (sql.includes("orbit_mls_claim_audit") &&
        sql.includes("SELECT")) return { rows: [{ target: 0, total: 0 }] };
    if (sql.includes("UPDATE orbit_mls_key_packages"))
      return { rows: [{ id: C, package: "pkg",
        expires_at: new Date(), credential_thumbprint: THUMB,
        ciphersuite: 1 }] };
    return { rows: [] };
  });
  const claimSvc = mlsService(
    { transaction: async (work) => work(claimDb) }, principal);
  const claimData = {};
  flip(claimData, "deviceId", C, A);
  const claimed = await claimSvc.claimKeyPackage("access", claimData);
  assert.equal(claimed.id, C);
  // Every target-device position names C, never flipped A
  // (A appears only as the claimer account id).
  assert.ok(claimSeen.some((p) => p?.[0] === C));
  assert.ok(claimSeen.every((p) => !p || p[0] !== A || p.length === 1 || p[1] === C));
});

test("mls commit snapshot: add/remove/blob validated value is used", async () => {
  const seen = [];
  const db = fakeDb(async (sql, params) => {
    seen.push([sql, params]);
    if (sql.includes("FROM orbit_rooms WHERE id=$1 AND NOT closed"))
      return { rows: [{ kind: "group", owner: A }] };
    if (sql.includes("FROM orbit_members WHERE room_id=$1 AND account_id"))
      return { rows: [{ 1: 1 }] };
    if (sql.includes("FROM orbit_mls_commits WHERE id="))
      return { rows: [] };
    if (sql.includes("FROM orbit_devices dv"))
      return { rows: [{ 1: 1 }] };
    if (sql.includes("FROM orbit_mls_groups WHERE room_id=$1 FOR UPDATE"))
      return { rows: [{ epoch: 0, roster_hash: "h", suspended: false }] };
    if (sql.includes("count(*)::int AS n FROM orbit_mls_commits"))
      return { rows: [{ n: 0 }] };
    // B68-C integrator: roster-count query (fixture
    // shape only; a real count(*) always returns a row).
    if (sql.includes("count(*)::int AS n FROM orbit_mls_members"))
      return { rows: [{ n: 1 }] };
    if (sql.includes("FROM orbit_mls_members WHERE room_id=$1 AND device_id"))
      return { rows: params[1] === B ? [{ 1: 1 }] : [] };
    if (sql.includes("SELECT owner FROM orbit_rooms"))
      return { rows: [{ owner: A }] };
    if (sql.includes("SELECT 1 FROM orbit_mls_members"))
      return { rows: [] };
    if (sql.includes("SELECT device_id FROM orbit_mls_members"))
      return { rows: [{ device_id: B }, { device_id: C }] };
    if (sql.includes("count(*)::int AS n FROM orbit_mls_rekey_queue"))
      return { rows: [{ n: 0 }] };
    return { rows: [] };
  });
  const svc = mlsService({ transaction: async (work) => work(db) },
    principal);
  const data = { room: A, commitId: B, epoch: 0, remove: [] };
  flip(data, "commit", "good-commit", "evil-commit");
  flip(data, "add", [{ deviceId: C, accountId: A }],
    [{ deviceId: B, accountId: C }]);
  const result = await svc.commit("access", data);
  assert.equal(result.epoch, 1);
  const commitInsert = seen.find(([sql]) =>
    sql.includes("INSERT INTO orbit_mls_commits"));
  assert.equal(commitInsert[1][5], "good-commit");
  const memberInsert = seen.find(([sql]) =>
    sql.includes("INSERT INTO orbit_mls_members"));
  assert.deepEqual(memberInsert[1], [A, A, C, 1]);
  await assert.rejects(svc.commit("access", throwing("room")),
    invalidReq);
  const badAdd = { room: A, commitId: B, epoch: 0, commit: "blob",
    add: [throwing("deviceId")] };
  await assert.rejects(svc.commit("access", badAdd), invalidReq);
});
