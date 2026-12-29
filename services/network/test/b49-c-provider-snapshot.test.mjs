// B49-C: provider/auth/MLS hardening, residual snapshot /
// fail-closed seams in auth ceremony, MLS adapter, media
// grants, push tokens/vault/FCM, TURN and object store.
// Getter/Proxy-shaped wiring or provider results must fail
// closed with the pinned error, never crash raw, and a value
// validated once must be the value used. No credentials, no
// network, no invented crypto/provider, gates unchanged.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { createAuthCeremony, validateAuthContract,
  AuthUnavailableError } from "../auth-ceremony.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { sealPushToken, openPushToken, fcmDispatchAdapter }
  from "../push-vault.mjs";
import { turnCredentials, verifyTurnCredential } from "../turn.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const code = (c) => (e) => e?.code === c;
const throwing = (obj, field) => Object.defineProperty(obj, field,
  { enumerable: true, get() { throw new Error("getter boom"); } });

// ---------- auth ceremony ----------
test("ceremony: throwing clock + shapeless load fail 503, recover", async () => {
  // Throwing clock crashed ceremony() raw instead of mounting
  // the fail-closed facade behaviour per-request.
  const badClock = createAuthCeremony(null, {
    env: {}, fixture: true,
    clock: () => { throw new Error("clock boom"); },
    loadEnrollment: async () => ({ begin: async () => ({}) }),
  });
  await assert.rejects(badClock.begin("x"),
    (e) => e instanceof AuthUnavailableError && e.status === 503 &&
      e.message === "auth_unavailable");
  // A shapeless/flipping enrollment result was cached forever:
  // ops crashed raw TypeError and recovery was impossible.
  let loads = 0;
  const cer = createAuthCeremony(null, {
    env: {}, fixture: true, retryCooldownMs: 0,
    loadEnrollment: async () => {
      loads++;
      if (loads === 1) return null;
      if (loads === 2) return { begin: "not-a-function" };
      let reads = 0;
      const built = {};
      Object.defineProperty(built, "begin", { enumerable: true,
        get: () => (++reads === 1
          ? async () => ({ ok: true })
          : async () => ({ ok: "swapped" })) });
      return built;
    },
  });
  await assert.rejects(cer.begin("x"),
    (e) => e instanceof AuthUnavailableError);
  await assert.rejects(cer.begin("x"),
    (e) => e instanceof AuthUnavailableError);
  assert.deepEqual(await cer.begin("x"), { ok: true });
  assert.deepEqual(await cer.begin("x"), { ok: true }); // pinned op
  assert.equal(loads, 3);
  // Invalid mode was echoed verbatim (unbounded, newline-bearing)
  // into status()/operator logs.
  const evilMode = "x".repeat(5000) + "\nINJECTED";
  assert.equal(validateAuthContract({ ADDA_MODE: evilMode }).mode,
    null);
  assert.equal(createAuthCeremony(null,
    { env: { ADDA_MODE: evilMode } }).status().mode, null);
});

// ---------- MLS adapter ----------
function fakeLibrary(overrides = {}) {
  return {
    name: "test-double", version: "0.0.0", ciphersuite: 1,
    createGroup: async ({ memberDeviceIds }) => ({ epoch: 0,
      commit: blob("commit0"),
      welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
    addMembers: async ({ epoch, deviceIds }) => ({ epoch: epoch + 1,
      commit: blob("commit-add"),
      welcomes: deviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
    removeMembers: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("commit-remove"), welcomes: [] }),
    update: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("commit-update"), welcomes: [] }),
    processWelcome: async ({ deviceId }) =>
      ({ epoch: 3, roster: [deviceId, uuid(9)] }),
    encrypt: async ({ epoch }) =>
      ({ epoch, ciphertext: blob("ciphertext-bytes") }),
    decrypt: async () => ({ plaintext: "hello" }),
    ...overrides,
  };
}

test("mls adapter: library roster/welcomes arrays snapshotted once", async () => {
  // processWelcome re-read the live roster array four times
  // (every/Set/includes/Set): a flipping element validated as
  // the joining device, then stored a roster without it (or
  // with an unvalidated id) -- adapter/server divergence.
  let reads = 0;
  const roster = [uuid(9)];
  Object.defineProperty(roster, "0", { enumerable: true,
    get: () => (++reads <= 3 ? uuid(2) : uuid(7)) });
  roster.length = 2;
  roster[1] = uuid(9);
  const a = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    processWelcome: async () => ({ epoch: 3, roster }) }) });
  const view = await a.processWelcome({ roomId: uuid(1),
    deviceId: uuid(2), welcome: blob("welcome") });
  assert.deepEqual(view.roster, [uuid(2), uuid(9)].sort());
  assert.deepEqual(a.state(uuid(1)).roster, view.roster);
  // Welcome list flipping length/entries after the length
  // check must not mint welcomes for unvalidated devices.
  const b = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    createGroup: async () => {
      let n = 0;
      const welcomes = [{ deviceId: uuid(3), welcome: blob("w3") }];
      Object.defineProperty(welcomes, "0", { enumerable: true,
        get: () => (++n === 1
          ? { deviceId: uuid(3), welcome: blob("w3") }
          : { deviceId: uuid(8), welcome: blob("w8") }) });
      return { epoch: 0, commit: blob("commit0"), welcomes };
    } }) });
  const created = await b.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] });
  assert.deepEqual(created.welcomes,
    [{ deviceId: uuid(3), welcome: blob("w3") }]);
});

// ---------- media grants ----------
function mediaSetup(overrides = {}) {
  const store = syntheticObjectStore({ mode: "lab" });
  const grants = mediaGrants({ enabled: true, mode: "lab",
    objectStore: store, authorize: async () => true, ...overrides });
  const bytes = Buffer.from("client-ciphertext-bytes");
  const manifest = { roomId: uuid(1), ownerAccountId: uuid(2),
    blobRef: "blobref123", kind: "image", sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("base64url"),
    encryption: { clientEncrypted: true, scheme: "mls-exporter-aead",
      keyId: "keyref1234", nonce: "nonce12345" } };
  return { store, grants, bytes, manifest,
    owner: { accountId: uuid(2), deviceId: uuid(3) } };
}

test("media: throwing clock/principal/authorizer/store pinned", async () => {
  // Throwing clock threw raw out of mint/consume/liveSessions.
  const badClock = mediaSetup({
    clock: () => { throw new Error("clock boom"); } });
  await assert.rejects(
    badClock.grants.createUploadSession(badClock.owner,
      badClock.manifest), code("unavailable"));
  assert.throws(() => badClock.grants.liveSessions(),
    code("unavailable"));
  // Far-future finite clock minted an Invalid Date expiry.
  const far = mediaSetup({ clock: () => 1e20 });
  await assert.rejects(
    far.grants.createUploadSession(far.owner, far.manifest),
    code("unavailable"));
  // Throwing principal getter on upload/download crashed raw
  // (mint already pinned it).
  const m = mediaSetup();
  const up = await m.grants.createUploadSession(m.owner, m.manifest);
  await assert.rejects(m.grants.upload(
    throwing({ deviceId: uuid(3) }, "accountId"), up.token, m.bytes),
    code("invalid_request"));
  // Throwing authorizer / unknown store error propagated raw
  // (may embed manifest/provider detail); pinned unavailable.
  const deny = mediaSetup({
    authorize: async () => { throw new Error("db detail leak"); } });
  await assert.rejects(
    deny.grants.createUploadSession(deny.owner, deny.manifest),
    (e) => e.code === "unavailable" &&
      !/leak/.test(e.message));
  const brokenStore = mediaGrants({ enabled: true, mode: "lab",
    authorize: async () => true,
    objectStore: { put: async () => { throw new Error("s3 leak"); },
      get: async () => { throw new Error("s3 leak"); } } });
  const up2 = await brokenStore.createUploadSession(m.owner, m.manifest);
  await assert.rejects(brokenStore.upload(m.owner, up2.token, m.bytes),
    (e) => e.code === "unavailable" && !/leak/.test(e.message));
  // Pinned store refusals (digest id_conflict) still propagate.
  const up3 = await m.grants.createUploadSession(m.owner, m.manifest);
  await assert.rejects(m.grants.upload(m.owner, up3.token,
    Buffer.from("x".repeat(m.bytes.length))), code("id_conflict"));
});

// ---------- push tokens (durable) ----------
function fakePushDb(onQuery) {
  const queries = [];
  const database = { transaction: async (fn) => fn({
    query: async (sql, params) => {
      queries.push(params);
      return onQuery ? onQuery(sql, params)
        : { rows: [], rowCount: 1 };
    } }) };
  return { database, queries };
}

test("push tokens: data/principal/row snapshots, shapeless wiring", async () => {
  // Throwing data getter crashed raw before validation.
  const { database, queries } = fakePushDb();
  const api = pushTokens(database,
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }));
  await assert.rejects(api.register("access",
    throwing({ token: "t".repeat(32) }, "provider")),
    code("invalid_request"));
  await assert.rejects(api.unregister("access",
    throwing({}, "provider")), code("invalid_request"));
  await assert.rejects(api.resolveForDispatch(
    throwing({ provider: "fcm" }, "deviceId")),
    code("invalid_request"));
  // Principal fields were re-read across awaits: hash row,
  // move-delete and seal could name different devices/accounts.
  let aReads = 0, dReads = 0;
  const principal = {};
  Object.defineProperty(principal, "accountId", { enumerable: true,
    get: () => (++aReads === 1 ? uuid(1) : uuid(8)) });
  Object.defineProperty(principal, "deviceId", { enumerable: true,
    get: () => (++dReads === 1 ? uuid(2) : uuid(9)) });
  const key = randomBytes(32);
  const vaultApi = pushTokens(database, async () => principal,
    { vaultEnabled: true, vaultKey: key });
  await vaultApi.register("access",
    { provider: "fcm", token: "t".repeat(32) });
  assert.ok(!queries.flat().includes(uuid(8)) &&
    !queries.flat().includes(uuid(9)),
    "flipped principal never reaches a query");
  // targets() rows were filtered then re-read for the map: a
  // flipping provider/device escaped the validated shape.
  let pReads = 0;
  const row = { deviceId: uuid(2), tokenHash: "A".repeat(43) };
  Object.defineProperty(row, "provider", { enumerable: true,
    get: () => (++pReads === 1 ? "fcm" : "sms") });
  const t = fakePushDb(() => ({ rows: [row], rowCount: 1 }));
  const targets = await pushTokens(t.database, async () => ({}))
    .targets(uuid(1));
  assert.deepEqual(targets, [{ deviceId: uuid(2), provider: "fcm",
    tokenHash: "A".repeat(43) }]);
  // Shapeless database/resolve crashed the first op raw, and
  // swapping database.transaction after wiring retargeted it.
  const shapeless = pushTokens(null, null);
  await assert.rejects(shapeless.register("access",
    { provider: "fcm", token: "t".repeat(32) }), code("unavailable"));
  await assert.rejects(shapeless.targets(uuid(1)),
    code("unavailable"));
  const swap = fakePushDb();
  const pinned = pushTokens(swap.database,
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }));
  swap.database.transaction = async () => {
    throw new Error("swapped transaction"); };
  assert.deepEqual(await pinned.register("access",
    { provider: "fcm", token: "t".repeat(32) }),
    { provider: "fcm", registered: true });
  // Non-object options silently meant hash-only (fail-open if
  // the integrator believed the vault was requested).
  const badOpts = pushTokens(fakePushDb().database,
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }), "vault");
  await assert.rejects(badOpts.register("access",
    { provider: "fcm", token: "t".repeat(32) }), code("unavailable"));
});

// ---------- push vault seal/open + FCM ----------
test("push vault: seal/open inputs validated, no raw/unbounded", () => {
  const key = randomBytes(32);
  // Non-string/oversized token and shapeless ids crashed raw in
  // cipher/AAD or sealed unbounded plaintext.
  for (const args of [
    [key, uuid(1), uuid(2), "fcm", null],
    [key, uuid(1), uuid(2), "fcm", "x".repeat(513)],
    [key, uuid(1), uuid(2), "fcm", "short"],
    [key, null, uuid(2), "fcm", "t".repeat(32)],
    [key, uuid(1), uuid(2), "sms", "t".repeat(32)],
    [key, { toJSON() { throw new Error("boom"); } }, uuid(2),
      "fcm", "t".repeat(32)],
  ]) assert.throws(() => sealPushToken(...args),
    (e) => e.code === "invalid_request" || e.code === "unavailable");
  const sealed = sealPushToken(key, uuid(1), uuid(2), "fcm",
    "t".repeat(32));
  assert.equal(openPushToken(key, uuid(1), uuid(2), "fcm", sealed),
    "t".repeat(32));
  // Flipping sealed fields: validated/opened bytes are one read.
  let reads = 0;
  const flipping = { v: 1, iv: sealed.iv, tag: sealed.tag };
  Object.defineProperty(flipping, "body", { enumerable: true,
    get: () => (++reads === 1 ? sealed.body : "AAAA") });
  assert.equal(openPushToken(key, uuid(1), uuid(2), "fcm", flipping),
    "t".repeat(32));
  assert.equal(reads, 1);
  for (const bad of [null, "x", { iv: 1, tag: sealed.tag,
      body: sealed.body },
    { iv: "A".repeat(100), tag: sealed.tag, body: sealed.body },
    { iv: sealed.iv, tag: sealed.tag, body: "A".repeat(5000) }])
    assert.throws(() => openPushToken(key, uuid(1), uuid(2), "fcm", bad),
      code("unavailable"));
});

test("fcm adapter: token/access-token/name/details snapshotted", async () => {
  const message = { deviceId: uuid(3), provider: "fcm",
    kind: "message", dedupKey: "dedup-1" };
  const make = ({ token, accessToken, payload, status = 200 }) => {
    let fetched = 0;
    const adapter = fcmDispatchAdapter({ enabled: true,
      vault: { resolveForDispatch: async () => token },
      projectId: "adda-test",
      getAccessToken: async () => accessToken,
      fetchImpl: async () => { fetched++;
        return { status, json: async () => payload }; } });
    return { adapter, fetched: () => fetched };
  };
  // Shapeless vault token was sent to the provider verbatim.
  for (const token of [null, { evil: 1 }, "has space token 1234",
      "x".repeat(513)]) {
    const { adapter, fetched } = make({ token,
      accessToken: "a".repeat(32), payload: {} });
    await assert.rejects(adapter.send(message), code("unavailable"));
    assert.equal(fetched(), 0);
  }
  // Whitespace/CRLF/oversized access token reached the header.
  for (const accessToken of ["a".repeat(16) + "\r\nInjected: 1",
      "a".repeat(8192)]) {
    const { adapter, fetched } = make({ token: "t".repeat(32),
      accessToken, payload: {} });
    await assert.rejects(adapter.send(message), code("unavailable"));
    assert.equal(fetched(), 0);
  }
  // Oversized provider message name was returned verbatim
  // (log-injection / unbounded operator surface).
  const big = make({ token: "t".repeat(32),
    accessToken: "a".repeat(32),
    payload: { name: "projects/adda-test/messages/" +
      "x".repeat(5000) } });
  await assert.rejects(big.adapter.send(message), code("unavailable"));
  // details errorCode was read in find() then re-read: a flip
  // to UNREGISTERED pruned a live token on a malformed payload.
  let reads = 0;
  const detail = {};
  Object.defineProperty(detail, "errorCode", { enumerable: true,
    get: () => (++reads === 1 ? "SENDER_ID_MISMATCH" : "UNREGISTERED") });
  const flip = make({ token: "t".repeat(32),
    accessToken: "a".repeat(32), status: 404,
    payload: { error: { status: "NOT_FOUND", details: [detail] } } });
  await assert.rejects(flip.adapter.send(message),
    code("unavailable"));
});

// ---------- TURN ----------
test("turn: whitespace/oversized secret refused mint + verify", () => {
  const base = { urls: ["turn:turn.example.com:3478"],
    accountId: "acct-1", now: 1_700_000_000_000 };
  // 32 spaces passed the >=32 check: an effectively empty,
  // dictionary-trivial coturn secret minted credentials.
  assert.throws(() => turnCredentials(
    { ...base, secret: " ".repeat(32) }), code("unavailable"));
  assert.throws(() => turnCredentials(
    { ...base, secret: "s".repeat(4096) }), code("unavailable"));
  const minted = turnCredentials({ ...base, secret: "s".repeat(40) });
  const { username, credential } = minted.iceServers[0];
  assert.equal(verifyTurnCredential({ secret: " ".repeat(32),
    username, credential, now: base.now }), false);
  assert.equal(verifyTurnCredential({ secret: "s".repeat(40),
    username, credential, now: base.now }), true);
  // Duplicate urls handed to clients verbatim.
  assert.throws(() => turnCredentials({ ...base,
    secret: "s".repeat(40),
    urls: ["turn:turn.example.com:3478",
      "turn:turn.example.com:3478"] }), code("invalid_request"));
});

// ---------- object store ----------
test("object store: shapeless options + unbounded byte cap refused", () => {
  // Array options carrying mode:"lab" minted the synthetic
  // store; maxTotalBytes was unbounded (memory-cap bypass by
  // configuration typo, maxBlobs was already capped).
  const arr = []; arr.mode = "lab";
  assert.throws(() => syntheticObjectStore(arr),
    /refused outside lab/);
  assert.throws(() => syntheticObjectStore(
    { mode: "lab", maxTotalBytes: Number.MAX_SAFE_INTEGER }),
    code("invalid_request"));
  const store = syntheticObjectStore({ mode: "lab",
    maxTotalBytes: 1024 * 1024 });
  assert.equal(store.synthetic, true);
});
