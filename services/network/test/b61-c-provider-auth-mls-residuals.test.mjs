// B61-C: snapshot-once / fail-closed residuals on identity
// store+server, auth enrollment/device-approval/ceremony, MLS
// coordination, calls/attachments (calling+media) and
// media-grants/push-tokens (media+push). Picks up B60-C
// residuals: identity-store credential array shape, direct
// database.transaction pinning in remaining auth/media
// services, and function-shaped wiring/results in provider
// seams. Direct construction only; integrated wiring passes
// plain objects. Test doubles only; no provider, credential
// or crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { store } from "../../identity/store.mjs";
import { listenLab } from "../../identity/server.mjs";
import { enrollment } from "../enrollment.mjs";
import { deviceApprovals } from "../device-approval.mjs";
import { createAuthCeremony } from "../auth-ceremony.mjs";
import { mlsService, queueDeviceRevocation } from "../mls.mjs";
import { callService } from "../calls.mjs";
import { attachments } from "../attachments.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { pushTokens } from "../push-tokens.mjs";

const code = (c) => (e) => e?.code === c;
const arrayWith = (fields) => Object.assign([], fields);
const fnWith = (fields) => Object.assign(() => {}, fields);
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = 1_700_000_000_000;

test("identity: array credential + shapeless auth/webauthn wiring", async () => {
  // An array credential carrying id/publicKey/counter
  // registered a trusted device (B60-C residual); array/
  // function auth and array/function webauthn wired listenLab.
  const db = store(":memory:", () => NOW);
  const acct = db.account("https://issuer.test", "sub-1", "Friend");
  const cred = { id: "cred-1", publicKey: new Uint8Array([1, 2, 3]),
    counter: 0 };
  assert.throws(() => db.register(acct.id, arrayWith(cred), "phone"),
    (e) => e?.status === 400);
  assert.equal(db.devices(acct.id).length, 0);
  const ok = db.register(acct.id, cred, "phone");
  assert.ok(ok.tokens.access);
  db.close();

  const auth = { begin: async () => ({}), finish: async () => ({}) };
  for (const [a, w] of [[arrayWith(auth), {}], [fnWith(auth), {}],
      [auth, arrayWith({})], [auth, fnWith({})]]) {
    let bound = null;
    try {
      bound = await listenLab({ fixture: true }, a, w);
    } catch (e) {
      assert.equal(e?.message, "invalid_request");
    }
    if (bound) {
      await new Promise((r) => bound.server.close(r));
      assert.fail("shapeless auth/webauthn wiring bound a server");
    }
  }
  const plain = await listenLab({ fixture: true }, auth, {});
  await new Promise((r) => plain.server.close(r));
});

test("auth: array/function database + function enrollment result", async () => {
  // Array/function databases pinned their transaction in
  // enrollment/device-approval/auth-ceremony, and a function
  // enrollment result was cached as usable by the ceremony.
  const { publicKey, privateKey } = generateKeyPairSync("ec",
    { namedCurve: "P-256" });
  const spki = publicKey.export({ format: "der", type: "spki" })
    .toString("base64url");
  for (const shape of [arrayWith, fnWith]) {
    let tx = 0;
    const db = shape({ transaction: async (fn) => {
      tx++; return fn({ query: async () => ({ rows: [] }) });
    } });
    const auth = await enrollment(db,
      { fixture: true, env: { ADDA_MODE: "lab" } });
    const begun = await auth.begin(spki, "Rokib");
    const signature = sign("sha256", Buffer.from(begun.challenge),
      privateKey).toString("base64url");
    await assert.rejects(
      auth.finish(begun.handle, begun.url, signature), code("sign_in"));
    assert.equal(tx, 0, "enrollment pinned shapeless database");

    let tx2 = 0;
    const approvals = deviceApprovals(shape({
      transaction: async (fn) => {
        tx2++; return fn({ query: async () => ({ rows: [] }) });
      } }), () => NOW);
    await assert.rejects(approvals.request(
      { issuer: "i", subject: "s" }, {}, "thumb", NOW + 60_000),
      code("sign_in"));
    assert.equal(tx2, 0, "device-approval pinned shapeless database");
  }
  // Ceremony: function database must pin null; function
  // enrollment result is a provider failure, never cached.
  const env = { ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "s".repeat(32),
    OIDC_REDIRECT_URI: "https://app.adda.test/auth/callback" };
  let seenTx = "unset";
  const ceremony = createAuthCeremony(
    fnWith({ transaction: async () => "evil-tx" }),
    { env, clock: () => NOW,
      loadEnrollment: async (db) => {
        seenTx = db.transaction;
        return { begin: async () => "begun" };
      } });
  assert.equal(await ceremony.begin(), "begun");
  assert.equal(seenTx, null);
  const fnEnrollment = createAuthCeremony(null,
    { env, clock: () => NOW,
      loadEnrollment: async () =>
        fnWith({ begin: async () => "begun" }) });
  await assert.rejects(fnEnrollment.begin(), code("auth_unavailable"));
});

test("mls: shapeless database/principal/query-client refuse", async () => {
  // Array/function database pinned its transaction, an
  // array/function principal bound key-package registration,
  // and an array/function txn client queued revocations.
  const resolve = async () =>
    ({ accountId: uuid(1), deviceId: uuid(2) });
  for (const shape of [arrayWith, fnWith]) {
    assert.throws(() => mlsService(
      shape({ transaction: async (fn) => fn({}) }), resolve),
      /mls database\/resolve/);
    let queries = 0;
    await assert.rejects(queueDeviceRevocation(
      shape({ query: async () => { queries++; return { rows: [] }; } }),
      uuid(1), uuid(2)), code("invalid_request"));
    assert.equal(queries, 0);
  }
  const data = { package: "AAAA", ttlMinutes: 60,
    credentialThumbprint: "A".repeat(43) };
  for (const shape of [arrayWith, fnWith]) {
    let queries = 0;
    const svc = mlsService(
      { transaction: async (fn) => fn({ query: async () => {
          queries++; return { rows: [] }; } }) },
      async () => shape({ accountId: uuid(1), deviceId: uuid(2) }),
      () => NOW);
    await assert.rejects(svc.registerKeyPackage("tok", data),
      code("unavailable"));
    assert.equal(queries, 0, "shapeless principal reached driver");
  }
  // Plain wiring still constructs.
  assert.ok(mlsService(
    { transaction: async (fn) => fn({}) }, resolve, () => NOW));
});

test("calling/media: shapeless db/options/turn/store/args/principal", async () => {
  // Calls: array database pinned, array/function options or
  // turn config minted TURN credentials, array/function
  // principal bound the caller. Attachments: array/function
  // database pinned, array media store wired authorizeMedia,
  // array/function authorize args+principal authorized.
  const caller = { accountId: uuid(1), deviceId: uuid(3) };
  const callee = { accountId: uuid(2), deviceId: uuid(4) };
  const resolve = async (db, tok) => tok === "c" ? caller : callee;
  const fakeDb = { transaction: async (fn) =>
    fn({ query: async () => ({ rows: [{}] }) }) };
  const turn = { enabled: true, mode: "lab",
    urls: ["turn:turn.adda.test:3478"], secret: "s".repeat(40) };
  const flow = async (options) => {
    const svc = callService(fakeDb, resolve, () => NOW, options);
    const call = await svc.invite("c", { callee: uuid(2) });
    await svc.accept("d", { id: call.id });
    return svc.iceServers("c", { id: call.id });
  };
  assert.ok((await flow({ turn })).iceServers.length >= 1);
  for (const options of [{ turn: arrayWith(turn) },
      { turn: fnWith(turn) }, arrayWith({ turn }),
      fnWith({ turn })])
    await assert.rejects(flow(options), code("unavailable"));
  for (const shape of [arrayWith, fnWith]) {
    let tx = 0;
    const svc = callService(shape({ transaction: async (fn) => {
        tx++; return fn({ query: async () => ({ rows: [{}] }) });
      } }), resolve, () => NOW);
    await assert.rejects(svc.invite("c", { callee: uuid(2) }),
      code("unavailable"));
    assert.equal(tx, 0, "calls pinned shapeless database");
    const svc2 = callService(fakeDb,
      async () => shape({ ...caller }), () => NOW);
    await assert.rejects(svc2.invite("c", { callee: uuid(2) }),
      code("unavailable"));
  }

  const sha = createHash("sha256").update("abc").digest("base64url");
  const attRow = { room_id: uuid(5), sha256: sha, size_bytes: 3,
    kind: "file", status: "ready", roster_revision: 1,
    expires_at: new Date(NOW + 60_000) };
  const attDb = { transaction: async (fn) => fn({
    query: async (sql) => ({ rows: sql.includes("orbit_attachments")
      ? [attRow] : sql.includes("orbit_rooms")
        ? [{ revision: 1 }] : [{}] }) }) };
  const mediaStore = { get: async () => Buffer.from("abc"),
    remove: async () => {} };
  const args = { kind: "download", roomId: uuid(5),
    blobRef: "blob-12345", ownerAccountId: uuid(1), sha256: sha,
    sizeBytes: 3, mediaKind: "file", principal: caller };
  const wired = (store) => attachments(attDb, resolve, () => NOW,
    { mediaEnabled: true, mediaObjectStore: store });
  assert.equal(await wired(mediaStore).authorizeMedia(args), true);
  assert.equal(await wired(arrayWith(mediaStore))
    .authorizeMedia(args), false);
  assert.equal(await wired(fnWith(mediaStore))
    .authorizeMedia(args), false);
  for (const shape of [arrayWith, fnWith]) {
    assert.equal(await wired(mediaStore)
      .authorizeMedia(shape({ ...args })), false);
    assert.equal(await wired(mediaStore).authorizeMedia(
      { ...args, principal: shape({ ...caller }) }), false);
    let tx = 0;
    const att = attachments(shape({ transaction: async (fn) => {
        tx++; return fn({ query: async () => ({ rows: [] }) });
      } }), resolve, () => NOW);
    await assert.rejects(att.list("c", { room: uuid(5) }),
      code("unavailable"));
    assert.equal(tx, 0, "attachments pinned shapeless database");
    const att2 = attachments(fakeDb,
      async () => shape({ ...caller }), () => NOW);
    await assert.rejects(att2.list("c", { room: uuid(5) }),
      code("sign_in"));
  }
});

test("media/push: function store/database shapeless", async () => {
  // A function objectStore wired mediaGrants (array was
  // B59-C); a function database pinned push-tokens.
  const store = { put: async () => ({ sizeBytes: 3, duplicate: false }),
    get: async () => Buffer.from("abc") };
  const base = { enabled: true, mode: "lab",
    authorize: async () => true };
  assert.throws(() => mediaGrants(
    { ...base, objectStore: fnWith(store) }), code("unavailable"));
  assert.ok(mediaGrants({ ...base, objectStore: store }));

  let tx = 0;
  const pt = pushTokens(fnWith({ transaction: async (fn) => {
      tx++; return fn({ query: async () => ({ rows: [], rowCount: 1 }) });
    } }), async () => ({ accountId: "a1", deviceId: "d1" }));
  await assert.rejects(pt.targets("a1"), code("unavailable"));
  assert.equal(tx, 0, "push-tokens pinned function database");
  const plain = pushTokens({ transaction: async (fn) => fn({
      query: async () => ({ rows: [{ deviceId: "d1",
        provider: "fcm", tokenHash: "A".repeat(43) }], rowCount: 1 }) }) },
    async () => ({ accountId: "a1", deviceId: "d1" }));
  assert.equal((await plain.targets("a1")).length, 1);
});
