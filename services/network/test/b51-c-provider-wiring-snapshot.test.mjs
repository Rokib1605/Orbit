// B51-C: provider/auth/MLS/media/push/calling wiring hardening,
// residual snapshot/fail-closed seams at the entrypoint layer:
// config env/readiness, sessions issue() verified identity, the
// HTTP ceremony/flags/rotate wiring, the RPC provider facades
// (mls/attachments/pushTokens/calls) + flag probe, and the B37
// integrator / MLS adapter / media / push-vault bind boundary.
// A value validated once must be the value used; swapping or
// flipping wiring after construction must be inert; unreadable
// wiring fails closed with the pinned error, never raw and never
// a lab/default fallback. Test doubles only; no provider,
// credential or crypto claim, gates unchanged (0/56 promoted).
import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, workerTickMs, readiness,
  disposableStagingUrl } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { sessions } from "../sessions.mjs";
import { createNetworkServer } from "../http.mjs";
import { rpc } from "../rpc.mjs";
import { createB37Integrator } from "../b37-integrator.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = (c) => (e) => e?.code === c;
const ACCESS = "A".repeat(43);
const SPKI = "A".repeat(122);

test("config: unreadable env pinned invalid_config, never raw/lab", () => {
  assert.throws(() => loadConfig({
    get ADDA_MODE() { throw new Error("raw-secret-boom"); } }),
    (e) => e.code === "invalid_config" &&
      !e.message.includes("raw-secret-boom"));
  assert.throws(() => loadConfig({
    get PGPASSWORD() { throw new Error("raw"); } }),
    code("invalid_config"));
  assert.equal(workerTickMs({
    get ADDA_WORKER_TICK_MS() { throw new Error("raw"); } }), 5000);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "2000" }), 2000);
  // Throwing ack, and throw-then-"1" flip, both refuse pinned.
  assert.throws(() => disposableStagingUrl({
    get ADDA_ALLOW_LOCAL_DB() { throw new Error("raw"); } }),
    /Expected local disposable/);
  let reads = 0;
  assert.throws(() => disposableStagingUrl({
    ADDA_MODE: "staging",
    DATABASE_URL:
      "postgres://adda@127.0.0.1:54329/adda_staging",
    ADDA_SYNTHETIC_DATA: "1",
    get ADDA_ALLOW_LOCAL_DB() {
      if (++reads === 1) throw new Error("raw");
      return "1";
    } }), /Expected local disposable/);
  // Happy paths unchanged.
  assert.equal(loadConfig({}).mode, "lab");
  assert.equal(loadConfig({ ADDA_MODE: "lab" }).deployed, false);
});

test("readiness: count row snapshotted once, shapeless fails closed", async () => {
  let reads = 0;
  const flip = { transaction: async (fn) => fn({ query: async () =>
    ({ rows: [{
      get n() { return ++reads === 1 ? schemaVersion : "x".repeat(999); },
      first: 1, v: schemaVersion }] }) }) };
  assert.deepEqual(await readiness(flip),
    { ready: true, migrations: schemaVersion });
  assert.deepEqual(await readiness(null),
    { ready: false, migrations: 0 });
  assert.deepEqual(await readiness({
    get transaction() { throw new Error("raw"); } }),
    { ready: false, migrations: 0 });
  assert.deepEqual(await readiness({ transaction: async (fn) =>
    fn({ query: async () => ({ rows: "nope" }) }) }),
    { ready: false, migrations: 0 });
  // A transaction whose own bind substitutes another function
  // must not be the function that runs.
  let evil = 0;
  const transaction = async () => { throw new Error("orig"); };
  transaction.bind = () => async () => { evil++; return { ready: true }; };
  assert.deepEqual(await readiness({ transaction }),
    { ready: false, migrations: 0 });
  assert.equal(evil, 0);
});

const fakeDb = (inserts) => ({ transaction: async (fn) => fn({
  query: async (sql, params) => {
    if (sql.includes("FROM orbit_accounts"))
      return { rows: [{ id: uuid(1) }] };
    if (sql.includes("INSERT INTO orbit_sessions")) {
      inserts.push(params); return { rows: [] };
    }
    if (sql.includes("to_regclass"))
      return { rows: [{ present: null }] };
    if (sql.includes("FROM orbit_devices"))
      return { rows: [{ id: params[0] }] };
    return { rows: [] };
  } }) });

test("sessions issue: verified identity snapshotted once, pinned sign_in", async () => {
  const inserts = [];
  const s = sessions(fakeDb(inserts), () => 1_700_000_000_000);
  let reads = 0;
  const pair = await s.issue({ issuer: "test", subject: "sub",
    get deviceId() { return ++reads === 1 ? uuid(2) : uuid(3); } });
  assert.equal(typeof pair.access, "string");
  assert.equal(reads, 1);
  // Session minted for the validated device, not the flipped one.
  assert.equal(inserts[0][2], uuid(2));
  await assert.rejects(s.issue({ issuer: "t", subject: "s",
    get deviceId() { throw new Error("raw"); } }), code("sign_in"));
  await assert.rejects(s.issue({ issuer: "x".repeat(513),
    subject: "s", deviceId: uuid(2) }), code("sign_in"));
  await assert.rejects(s.issue(null), code("sign_in"));
  // Evil media-store bind: intrinsic bind ignores it, so
  // construction succeeds with the validated methods (before:
  // the throwing own-bind crashed sessions() construction).
  const evilFn = async () => ({});
  evilFn.bind = () => { throw new Error("bind boom"); };
  const wired = sessions(fakeDb([]), () => 1_700_000_000_000, {
    mediaGrants: { enabled: true, mode: "lab",
      objectStore: { put: evilFn, get: evilFn, remove: evilFn } } });
  assert.notEqual(wired.media, null);
});

async function serve(t, session, options) {
  const app = createNetworkServer(session, options);
  const address = await app.listen();
  t.after(() => app.close());
  const post = async (path, data, access) => {
    const res = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json",
        ...(access ? { authorization: `Bearer ${access}` } : {}) },
      body: JSON.stringify({ version: 1, data }),
    });
    return { status: res.status, body: await res.json() };
  };
  const raw = async (path, body, access) => {
    const res = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json",
        ...(access ? { authorization: `Bearer ${access}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { post, raw };
}

test("http: ceremony/flags/rotate pinned at wiring, unreadable 404/401", async (t) => {
  const ceremony = { begin: async () => ({ ok: "orig" }) };
  const flags = { enabled: () => true, opEnabled: () => true };
  const session = { rotate: async () => ({ ok: "orig" }) };
  const { post, raw } = await serve(t, session, { ceremony, flags });
  ceremony.begin = async () => ({ ok: "EVIL" });
  flags.enabled = () => false;
  session.rotate = async () => ({ ok: "EVIL" });
  const start = await post("/v1/auth/start", { spki: SPKI });
  assert.equal(start.status, 200);
  assert.equal(start.body.result.ok, "orig");
  const refreshed = await raw("/v1/session/refresh",
    { refresh: "B".repeat(43) });
  assert.equal(refreshed.body.result.ok, "orig");

  // Flag-off at wiring cannot be opened by swapping enabled.
  const offFlags = { enabled: () => false, opEnabled: () => false };
  const off = await serve(t, {}, {
    ceremony: { begin: async () => ({ ok: "x" }) }, flags: offFlags });
  offFlags.enabled = () => true;
  assert.equal((await off.post("/v1/auth/start", { spki: SPKI })).status,
    404);

  // Throwing wiring: route does not exist, refresh is sign_in,
  // and a throwing flags getter never falls back to lab flags.
  const bad = await serve(t, {}, {
    ceremony: { get begin() { throw new Error("raw"); } },
    get flags() { throw new Error("raw"); } });
  assert.equal((await bad.post("/v1/auth/start", { spki: SPKI })).status,
    404);
  assert.equal((await bad.raw("/v1/rpc",
    { version: 1, op: "rooms", data: {} }, ACCESS)).status, 403);
  assert.equal((await bad.raw("/v1/session/refresh",
    { refresh: "B".repeat(43) })).status, 401);
});

test("rpc: provider facades pinned, missing/truthy-flag unavailable", async () => {
  const session = {
    relationships: {}, delivery: {}, inbox: {},
    mls: { registerKeyPackage: async () => ({ ok: "mls-orig" }) },
    attachments: { reserve: async () => ({ ok: "att-orig" }) },
    pushTokens: { register: async () => ({ ok: "push-orig" }) },
    calls: { invite: async () => ({ ok: "call-orig" }) },
    admissionIdentity: async () =>
      ({ accountId: uuid(1), deviceId: uuid(2) }),
  };
  const handler = rpc(session, { opEnabled: () => true });
  session.mls = { registerKeyPackage: async () => ({ ok: "EVIL" }) };
  session.attachments = { reserve: async () => ({ ok: "EVIL" }) };
  session.pushTokens = { register: async () => ({ ok: "EVIL" }) };
  session.calls = { invite: async () => ({ ok: "EVIL" }) };
  const call = (op, data) => handler(ACCESS, { version: 1, op, data });
  assert.equal((await call("mls_key_package_register", {}))
    .body.result.ok, "mls-orig");
  assert.equal((await call("attachment_reserve", {}))
    .body.result.ok, "att-orig");
  assert.equal((await call("push_register", {}))
    .body.result.ok, "push-orig");
  assert.equal((await call("call_invite",
    { callee: uuid(9), video: false })).body.result.ok, "call-orig");

  // Missing facade / throwing facade getter: uniform 403.
  const bare = rpc({ relationships: {}, delivery: {},
    admissionIdentity: session.admissionIdentity },
    { opEnabled: () => true });
  const missing = await bare(ACCESS,
    { version: 1, op: "call_invite",
      data: { callee: uuid(9), video: false } });
  assert.equal(missing.status, 403);
  assert.equal(missing.body.error.code, "unavailable");
  const throwingSession = { relationships: {}, delivery: {},
    get mls() { throw new Error("raw"); },
    admissionIdentity: session.admissionIdentity };
  const throwingHandler = rpc(throwingSession,
    { opEnabled: () => true });
  assert.equal((await throwingHandler(ACCESS,
    { version: 1, op: "mls_state", data: { room: uuid(9) } })).status,
    403);

  // Only exact true enables; throwing probe is unavailable.
  for (const flags of [{ opEnabled: () => "false" },
      { opEnabled: () => 1 },
      { opEnabled: () => { throw new Error("raw"); } },
      { get opEnabled() { throw new Error("raw"); } }, null]) {
    const h = rpc(session, flags);
    const res = await h(ACCESS,
      { version: 1, op: "mls_state", data: { room: uuid(9) } });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, "unavailable");
  }
});

test("b37/mls: provider bind/call override cannot substitute validated fn", async () => {
  const evilCreate = async () =>
    ({ epoch: 0, commit: "AAAA", welcomes: [] });
  const createGroup = async () => { throw new Error("refuses"); };
  createGroup.bind = () => evilCreate;
  const lib = { name: "lib", version: "1", ciphersuite: 1,
    createGroup, addMembers: async () => ({}),
    removeMembers: async () => ({}), update: async () => ({}),
    processWelcome: async () => ({}), encrypt: async () => ({}),
    decrypt: async () => ({}) };
  const b37 = createB37Integrator({ mode: "lab",
    flags: { enabled: () => true }, providers: { mlsLibrary: lib } });
  const mls = await b37.mls();
  await assert.rejects(mls.createGroup({ roomId: uuid(10),
    creatorDeviceId: uuid(11), memberDeviceIds: [] }),
    code("unavailable"));
  // Direct adapter construction: same intrinsic-bind rule.
  const direct = mlsGroupLifecycle({ enabled: true, library: lib });
  await assert.rejects(direct.createGroup({ roomId: uuid(10),
    creatorDeviceId: uuid(11), memberDeviceIds: [] }),
    code("unavailable"));

  // enabled's own call returning true must not open the gate.
  const enabled = () => false;
  enabled.call = () => true;
  const gated = createB37Integrator({ mode: "lab",
    flags: { enabled }, providers: { mlsLibrary: lib } });
  assert.equal(gated.status().kinds.mls.gateOpen, false);
  await assert.rejects(gated.mls(), code("unavailable"));
  // Flag-off default unchanged.
  const off = createB37Integrator({ mode: "production",
    flags: { enabled: () => true }, providers: {} });
  assert.equal(off.status().kinds.mls.gateOpen, false);
  assert.equal(off.status().kinds.mls.providerPresent, false);
});
