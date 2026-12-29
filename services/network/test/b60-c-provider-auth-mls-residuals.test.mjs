// B60-C: snapshot-once / fail-closed residuals on auth
// ceremony, media, push dispatch, push-token vault registry
// and the FCM adapter (B59-C residuals: array-shaped
// wiring/targets/results in the push seams). Direct
// construction only; integrated wiring passes plain objects,
// but the direct facade must refuse shapeless wiring too
// (parity with B50-C..B59-C). MLS adapter / TURN /
// object-store probed clean this slice. Test doubles only;
// no provider, credential or crypto claim, gates unchanged
// (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { notificationDispatcher } from "../notifications.mjs";
import { createAuthCeremony, validateAuthContract }
  from "../auth-ceremony.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { fcmDispatchAdapter } from "../push-vault.mjs";
import { mediaGrants } from "../media-grants.mjs";

const code = (c) => (e) => e?.code === c;
const arrayWith = (fields) => Object.assign([], fields);
const A = "123e4567-e89b-42d3-a456-426614174000";
const ROOM = "123e4567-e89b-42d3-a456-426614174004";

test("notifications: array wiring/target/result/mute-row shapeless", async () => {
  // Array provider/pushTokens carrying send/targets wired the
  // dispatcher, an array target entry was dispatched to, an
  // array provider result counted as sent, and an array
  // database/mute row suppressed dispatch (all verified).
  const send = async () => ({ ok: true });
  const targets = async () => [{ deviceId: "d1", provider: "fcm" }];
  assert.throws(() => notificationDispatcher({
    provider: arrayWith({ send }), pushTokens: { targets } }),
    code("invalid_request"));
  assert.throws(() => notificationDispatcher({
    provider: { send }, pushTokens: arrayWith({ targets }) }),
    code("invalid_request"));
  const arrayTarget = notificationDispatcher({ provider: { send },
    pushTokens: { targets: async () =>
      [arrayWith({ deviceId: "d1", provider: "fcm" })] } });
  assert.deepEqual(await arrayTarget.dispatch("a1", "k1", "message"),
    { sent: 0, expired: 0, targets: 0 });
  let pruned = 0;
  const arrayResult = notificationDispatcher({
    provider: { send: async () => arrayWith({ expired: true }) },
    pushTokens: { targets: async () => [{ deviceId: "d1",
        provider: "fcm", tokenHash: "A".repeat(43) }],
      removeTarget: async () => { pruned++; } } });
  assert.deepEqual(await arrayResult.dispatch("a1", "k2", "message"),
    { sent: 0, expired: 0, targets: 1 });
  assert.equal(pruned, 0); // shapeless result never prunes
  assert.equal(arrayResult.pendingRetries(), 1);
  // B60 integrator: array database wiring refuses at
  // construction (BA60-6 stricter pin), never dispatches.
  assert.throws(() => notificationDispatcher({
    database: arrayWith({ transaction: async (fn) => fn({
      query: async () => ({ rows: [] }) }) }),
    provider: { send }, pushTokens: { targets } }),
    code("invalid_request"));
  const arrayMuteRow = notificationDispatcher({
    database: { transaction: async (fn) => fn({
      query: async () => ({ rows: [arrayWith(
        { mute_until: Date.now() + 60_000 })] }) }) },
    provider: { send }, pushTokens: { targets } });
  await assert.rejects(
    arrayMuteRow.dispatch("a1", "k4", "message", "room1"),
    code("unavailable"));
  // Plain wiring still dispatches exactly as before.
  const plain = notificationDispatcher(
    { provider: { send }, pushTokens: { targets } });
  assert.deepEqual(await plain.dispatch("a1", "k5", "message"),
    { sent: 1, expired: 0, targets: 1 });
});

test("auth ceremony: array fixture/db/enrollment + env copy per build", async () => {
  // Array options carrying fixture:true bypassed provider
  // presence in lab; an array database pinned its transaction
  // and an array enrollment result was cached as usable; the
  // validated env object was handed to the lazy loader by
  // reference, so a failed build mutating it retargeted the
  // cooldown retry to an unvalidated issuer (all verified).
  assert.equal(validateAuthContract({ ADDA_MODE: "lab" },
    arrayWith({ fixture: true })).ok, false);
  const env = { ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "s".repeat(32),
    OIDC_REDIRECT_URI: "https://app.adda.test/auth/callback" };
  let now = 1_000_000;
  const loads = [];
  const ceremony = createAuthCeremony(
    arrayWith({ transaction: async () => {} }),
    { env, clock: () => now, retryCooldownMs: 1000,
      loadEnrollment: async (db, opts) => {
        loads.push([db.transaction, opts.env.OIDC_ISSUER]);
        opts.env.OIDC_ISSUER = "https://evil.adda.test";
        if (loads.length === 1) throw new Error("down");
        return { begin: async () => "begun" };
      } });
  await assert.rejects(ceremony.begin(), code("auth_unavailable"));
  now += 2000;
  assert.equal(await ceremony.begin(), "begun");
  assert.deepEqual(loads, [[null, env.OIDC_ISSUER],
    [null, env.OIDC_ISSUER]]);
  const arrayEnrollment = createAuthCeremony(null,
    { env, clock: () => now, retryCooldownMs: 1000,
      loadEnrollment: async () =>
        arrayWith({ begin: async () => "begun" }) });
  await assert.rejects(arrayEnrollment.begin(),
    code("auth_unavailable"));
  // Plain fixture validation still works in lab.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab" },
    { fixture: true }).ok, true);
});

test("push-tokens: array data/principal/rows/db shapeless", async () => {
  // Array register data/principal stored a token, array
  // target/sealed rows were served/opened, and an array
  // database pinned its transaction (all verified).
  let queries = 0;
  const db = { transaction: async (fn) => fn({ query: async () => {
    queries++;
    return { rows: [arrayWith({ deviceId: "d1", provider: "fcm",
      tokenHash: "A".repeat(43) })], rowCount: 1 };
  } }) };
  const resolve = async () => ({ accountId: "a1", deviceId: "d1" });
  const pt = pushTokens(db, resolve);
  await assert.rejects(pt.register("x",
    arrayWith({ provider: "fcm", token: "t".repeat(20) })),
    code("invalid_request"));
  assert.equal(queries, 0);
  assert.deepEqual(await pt.targets("a1"), []);
  const arrayPrincipal = pushTokens(db,
    async () => arrayWith({ accountId: "a1", deviceId: "d1" }));
  await assert.rejects(arrayPrincipal.register("x",
    { provider: "fcm", token: "t".repeat(20) }),
    code("unavailable"));
  const arrayDb = pushTokens(
    arrayWith({ transaction: db.transaction }), resolve);
  await assert.rejects(arrayDb.targets("a1"), code("unavailable"));
  // Plain wiring/rows still work exactly as before.
  const plainDb = { transaction: async (fn) => fn({
    query: async () => ({ rows: [{ deviceId: "d1",
      provider: "fcm", tokenHash: "A".repeat(43) }],
      rowCount: 1 }) }) };
  const plain = pushTokens(plainDb, resolve);
  assert.deepEqual(await plain.register("x",
    { provider: "fcm", token: "t".repeat(20) }),
    { provider: "fcm", registered: true });
  assert.equal((await plain.targets("a1")).length, 1);
});

test("fcm adapter: array vault/response/payload/error shapeless", async () => {
  // An array vault wired dispatch, array response/payload
  // claimed provider acceptance, and array error/detail
  // mapped to expired (token prune) (all verified).
  const message = { deviceId: "d1", provider: "fcm",
    kind: "message", dedupKey: "k1" };
  const base = { enabled: true, projectId: "proj-1234",
    getAccessToken: async () => "a".repeat(20),
    vault: { resolveForDispatch: async () => "t".repeat(20) } };
  assert.throws(() => fcmDispatchAdapter({ ...base,
    vault: arrayWith({ resolveForDispatch:
      async () => "t".repeat(20) }),
    fetchImpl: async () => ({ status: 200, json: async () => ({}) }) }),
    code("unavailable"));
  const arrayResponse = fcmDispatchAdapter({ ...base,
    fetchImpl: async () => arrayWith({ status: 200,
      json: async () => ({ name:
        "projects/proj-1234/messages/abc" }) }) });
  await assert.rejects(arrayResponse.send(message),
    code("unavailable"));
  const arrayPayload = fcmDispatchAdapter({ ...base,
    fetchImpl: async () => ({ status: 200,
      json: async () => arrayWith({ name:
        "projects/proj-1234/messages/abc" }) }) });
  await assert.rejects(arrayPayload.send(message),
    code("unavailable"));
  const arrayError = fcmDispatchAdapter({ ...base,
    fetchImpl: async () => ({ status: 404,
      json: async () => ({ error: arrayWith({ status: "NOT_FOUND",
        details: [arrayWith({ errorCode: "UNREGISTERED" })] }) }) }) });
  await assert.rejects(arrayError.send(message),
    code("unavailable"));
  // Plain provider shapes still map exactly as before.
  const plain = fcmDispatchAdapter({ ...base,
    fetchImpl: async () => ({ status: 200,
      json: async () => ({ name:
        "projects/proj-1234/messages/abc" }) }) });
  assert.equal((await plain.send(message)).ok, true);
  const expired = fcmDispatchAdapter({ ...base,
    fetchImpl: async () => ({ status: 404,
      json: async () => ({ error: { status: "NOT_FOUND",
        details: [{ errorCode: "UNREGISTERED" }] } }) }) });
  assert.deepEqual(await expired.send(message), { expired: true });
});

test("media grants: encryption descriptor read exactly once", async () => {
  // B59-C rejected an array descriptor, but mint re-read
  // manifest.encryption three more times after the spread,
  // so a getter returning an array carrying the fields to
  // the spread and a plain descriptor to the later reads
  // minted a session the snapshot never validated
  // (verified, 4 reads). Function-shaped
  // principal/manifest likewise spread-laundered.
  const mg = mediaGrants({ enabled: true, mode: "lab",
    objectStore: { put: async () => ({ sizeBytes: 3,
        duplicate: false }),
      get: async () => Buffer.from("abc") },
    authorize: async () => true });
  const enc = { clientEncrypted: true, scheme: "aes-gcm",
    keyId: "key-12345", nonce: "nonce-123" };
  const manifest = { roomId: ROOM, ownerAccountId: A,
    blobRef: "blob-12345",
    sha256: createHash("sha256").update("abc").digest("base64url"),
    sizeBytes: 3, kind: "file" };
  let reads = 0;
  Object.defineProperty(manifest, "encryption", {
    enumerable: true,
    get() { reads++; return reads === 1 ? arrayWith(enc) : enc; } });
  await assert.rejects(
    mg.createUploadSession({ accountId: A, deviceId: A }, manifest),
    code("invalid_request"));
  assert.equal(reads, 1);
  const plainManifest = { ...manifest, encryption: enc };
  const fnPrincipal = Object.assign(() => {},
    { accountId: A, deviceId: A });
  await assert.rejects(
    mg.createUploadSession(fnPrincipal, plainManifest),
    code("invalid_request"));
  // Plain principal/manifest still mint exactly as before.
  const minted = await mg.createUploadSession(
    { accountId: A, deviceId: A }, plainManifest);
  assert.equal(minted.blobRef, "blob-12345");
});
