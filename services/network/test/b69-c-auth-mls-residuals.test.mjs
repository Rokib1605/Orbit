// B69-C: residual hardening across auth-ceremony /
// provider / MLS adapter / mls coordination.
// - B68-B hardened config.mjs only (hyphenated/generic
//   template host labels, more bare public suffixes and
//   non-DNS TLDs, your-*/test-client/client-id-here/
//   squashed-template/leet/common-password credentials);
//   the auth-ceremony contract validator and direct
//   provider() copies still accepted those shapes
//   non-lab (B68-C brought them to B67-B parity only).
// - Adapter op args / key-package and welcome entries
//   silently ignored extra fields (enumerable,
//   non-enumerable, symbol, inherited), unlike the
//   exact-shape mls.mjs ops; forbidden-key compounds
//   embedding senderdatakey/signaturekey/messagekey/
//   ratchetkey/membershipkey/confirmationkey/
//   presharedkey/psk/groupkey/sharedkey/initkey/
//   leafkey crossed in library results.
// - Provider finish() accepted array/function proofs
//   and proofs carrying extra/inherited fields.
// - pruneMlsRetention armed deletion from inherited
//   enabled/dryRun and ignored extra options;
//   rosterHash hashed rosters past the 257 adapter /
//   coordination cap (B68-C).
// Test doubles / local refusal only; no provider,
// credential or crypto claim, gates unchanged
// (0/56, flags OFF), lab synthetic preserved.
import assert from "node:assert/strict";
import test from "node:test";
import { validateAuthContract } from "../auth-ceremony.mjs";
import { provider } from "../../identity/provider.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { pruneMlsRetention, rosterHash } from "../mls.mjs";

const code = (c) => (e) => e?.code === c;
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b69-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b69-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b69-synthetic.com",
};

test("auth contract: B68-B template/suffix/reserved hosts", () => {
  assert.equal(validateAuthContract(REAL).ok, true);
  for (const host of ["your-own-domain.com",
      "id.my-domain.com", "id.domain.com",
      "id.hostname.com", "placeholder-domain.com",
      "sample-id.adda-b69-synthetic.com",
      "id.mydomain.com", "id.yourcompany.com",
      "run.app", "fly.dev", "gov.bd", "com.sg",
      "onrender.com", "blob.core.windows.net",
      "id.adda.crypto", "id.adda.wallet", "id.adda.exit"])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: `https://${host}` }).ok, false, host);
  for (const host of ["app.my-domain.com", "run.app",
      "app.adda.crypto"])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_REDIRECT_URI: `https://${host}/auth/callback`,
      ADDA_APP_LINK_HOST: host }).ok, false, host);
  // A my-<app> subdomain of a real domain stays allowed.
  assert.equal(validateAuthContract({ ...REAL,
    OIDC_ISSUER: "https://my-adda.adda-b69-synthetic.com" })
    .ok, true);
  // Lab synthetic shapes preserved.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "lab-secret-123456",
    OIDC_REDIRECT_URI:
      "https://app.adda.test/auth/callback" }).ok, true);
});

test("auth contract: B68-B placeholder credentials", () => {
  for (const bad of [
    { OIDC_CLIENT_ID: "your-client" },
    { OIDC_CLIENT_ID: "test-client-id" },
    { OIDC_CLIENT_ID: "example-secret-1" },
    { OIDC_CLIENT_ID: "client-id-here" },
    { OIDC_CLIENT_ID: "testclientid123" },
    { OIDC_CLIENT_SECRET: "p@ssw0rd123456789" },
    { OIDC_CLIENT_SECRET: "s3cret1234567890" },
    { OIDC_CLIENT_SECRET: "iloveyou!2026#42" },
    { OIDC_CLIENT_SECRET: "football12345678" },
  ])
    assert.equal(validateAuthContract({ ...REAL, ...bad }).ok,
      false, JSON.stringify(bad));
  assert.equal(validateAuthContract(REAL).ok, true);
  // A common word inside a longer passphrase still passes.
  assert.equal(validateAuthContract({ ...REAL,
    OIDC_CLIENT_SECRET: "football-club-secret-99x" }).ok,
    true);
});

test("provider: B68-B host/credential refused pre-discovery",
  async () => {
    const base = { ADDA_MODE: "production",
      OIDC_ISSUER: "https://id.adda-b69-synthetic.com",
      OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4" };
    for (const bad of [
      { OIDC_ISSUER: "https://your-own-domain.com" },
      { OIDC_ISSUER: "https://id.my-domain.com" },
      { OIDC_ISSUER: "https://run.app" },
      { OIDC_ISSUER: "https://id.adda.crypto" },
      { OIDC_CLIENT_ID: "test-client-id" },
      { OIDC_CLIENT_ID: "your-client" },
      { OIDC_CLIENT_SECRET: "p@ssw0rd123456789" },
      { OIDC_CLIENT_SECRET: "iloveyou!2026#42" },
    ])
      await assert.rejects(provider(false, { ...base, ...bad }),
        { message: "missing_config" }, JSON.stringify(bad));
    // Fixture lab path unchanged.
    const fx = await provider(true, { ADDA_MODE: "lab" });
    assert.ok((await fx.begin(
      "https://client.invalid/orbit/callback", "Maya")).url);
  });

test("provider: finish proof exact-shape, snapshot once",
  async () => {
    const fx = await provider(true, { ADDA_MODE: "lab" });
    const begun = await fx.begin(
      "https://client.invalid/orbit/callback", "Maya");
    // Extra / shapeless / inherited-field proofs refuse
    // before the code exchange (code not burned: the
    // clean proof below still finishes).
    await assert.rejects(
      fx.finish(begun.url, { ...begun.proof, admin: true }));
    await assert.rejects(
      fx.finish(begun.url, Object.assign([], begun.proof)));
    await assert.rejects(fx.finish(begun.url,
      Object.assign(() => {}, begun.proof)));
    await assert.rejects(fx.finish(begun.url,
      Object.assign(Object.create({ admin: true }),
        begun.proof)));
    await assert.rejects(fx.finish(begun.url,
      Object.create(begun.proof)));
    const identity = await fx.finish(begun.url, begun.proof);
    assert.equal(identity.subject, "Maya");
  });

const fakeLibrary = (overrides = {}) => ({
  name: "test-double", version: "0.0.0", ciphersuite: 1,
  createGroup: async ({ memberDeviceIds }) => ({ epoch: 0,
    commit: blob("commit0"),
    welcomes: memberDeviceIds.map((d) =>
      ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
  addMembers: async ({ epoch, deviceIds }) => ({
    epoch: epoch + 1, commit: blob("commit-add"),
    welcomes: deviceIds.map((d) =>
      ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
  removeMembers: async ({ epoch }) =>
    ({ epoch: epoch + 1, commit: blob("commit-remove"),
      welcomes: [] }),
  update: async ({ epoch }) =>
    ({ epoch: epoch + 1, commit: blob("commit-update"),
      welcomes: [] }),
  processWelcome: async ({ deviceId }) =>
    ({ epoch: 3, roster: [deviceId, uuid(9)] }),
  encrypt: async ({ epoch }) =>
    ({ epoch, ciphertext: blob("ciphertext-bytes") }),
  decrypt: async () => ({ plaintext: "hello" }),
  ...overrides,
});
const adapter = (overrides) => mlsGroupLifecycle(
  { enabled: true, library: fakeLibrary(overrides) });

test("adapter: exact-shape args and entries", async () => {
  let creates = 0;
  const a = adapter({ createGroup: async (arg) => {
    creates++; return fakeLibrary().createGroup(arg); } });
  const plain = { roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: [uuid(3)] };
  await assert.rejects(a.createGroup({ ...plain, epoch: 99 }),
    code("invalid_request"));
  await assert.rejects(
    a.createGroup({ ...plain, ciphersuite: 2 }),
    code("invalid_request"));
  const nonEnum = { ...plain };
  Object.defineProperty(nonEnum, "admin",
    { value: true, enumerable: false });
  await assert.rejects(a.createGroup(nonEnum),
    code("invalid_request"));
  await assert.rejects(
    a.createGroup({ ...plain, [Symbol("admin")]: true }),
    code("invalid_request"));
  await assert.rejects(a.createGroup(
    Object.assign(Object.create({ admin: true }), plain)),
    code("invalid_request"));
  assert.equal(creates, 0, "library called with extra args");
  // Plain op still works; key-package entry extra refuses
  // before the library, welcome entry extra is unavailable
  // with no half-created group.
  await a.createGroup(plain);
  await assert.rejects(a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp"),
      admin: true }] }), code("invalid_request"));
  assert.equal(a.state(uuid(1)).epoch, 0);
  const b = adapter({ createGroup: async () => ({ epoch: 0,
    commit: blob("c"),
    welcomes: [{ deviceId: uuid(3), welcome: blob("w"),
      admin: true }] }) });
  await assert.rejects(b.createGroup(plain),
    code("unavailable"));
  assert.throws(() => b.state(uuid(1)), code("unavailable"));
});

test("adapter: forbidden key-stem compounds in results",
  async () => {
    for (const key of ["mySenderDataKey", "signatureKeyBytes",
        "messageKeyHex", "ratchetKey", "membershipKey",
        "confirmationKey", "preSharedKey", "pskValue",
        "groupKeyBytes", "sharedKeyHex", "initKey",
        "leafKey"]) {
      const a = adapter({ encrypt: async ({ epoch }) =>
        ({ epoch, ciphertext: blob("ct"), [key]: "secret" }) });
      await a.createGroup({ roomId: uuid(1),
        creatorDeviceId: uuid(2) });
      await assert.rejects(a.encrypt({ roomId: uuid(1),
        deviceId: uuid(2), plaintext: "hi" }),
        code("unavailable"), key);
    }
    // Plain encrypt still works (keyPackages embeds no stem).
    const ok = adapter();
    await ok.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    assert.ok((await ok.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
  });

test("mls: prune exact-shape / rosterHash 257 cap", async () => {
  let queries = 0;
  const db = { query: async () => { queries++;
    return { rows: [{ n: 0, candidateGroups: 0, members: 0,
      commits: 0, welcomes: 0, rekeyQueue: 0,
      keyPackages: 0, claimAudit: 0 }], rowCount: 0 }; } };
  // Inherited enabled+dryRun must not arm deletion.
  await assert.rejects(pruneMlsRetention(db,
    Object.assign(
      Object.create({ enabled: true, dryRun: false }),
      { retentionDays: 90 })), code("invalid_request"));
  // Extra options are not silently ignored.
  await assert.rejects(pruneMlsRetention(db,
    { enabled: true, retentionDays: 90, force: true }),
    code("invalid_request"));
  assert.equal(queries, 0, "prune queried on shapeless opts");
  // Disabled and plain dry-run shapes unchanged.
  assert.equal((await pruneMlsRetention(null,
    { enabled: "true" })).enabled, false);
  assert.equal((await pruneMlsRetention(db,
    { enabled: true, retentionDays: 90 })).dryRun, true);
  // Roster hash: 257 unique devices hash, 258 refuse;
  // duplicates are the same roster (set semantics).
  const roster = Array.from({ length: 257 },
    (_, i) => uuid(i + 1));
  assert.match(rosterHash(roster), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(rosterHash([...roster, roster[0]]),
    rosterHash(roster));
  assert.throws(() => rosterHash([...roster, uuid(999)]),
    code("invalid_request"));
});

test("adapter: accessor args/result snapshotted once", async () => {
  // B68-A forbidden-key recursion refused every accessor
  // field, breaking the B46-C snapshot-once contract
  // (b46-c op-args test fails on the B68 base): a
  // flipping getter must be read exactly once and the
  // snapshot judged/applied, never re-read.
  const a = adapter({ update: async ({ epoch }) => {
    let reads = 0;
    const out = { commit: blob("commit-update"), welcomes: [] };
    Object.defineProperty(out, "epoch", { enumerable: true,
      get() { return ++reads === 1 ? epoch + 1 : 999; } });
    return out;
  } });
  await a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) });
  assert.equal((await a.update({ roomId: uuid(1),
    deviceId: uuid(2) })).epoch, 1);
  let reads = 0;
  const args = { deviceId: uuid(2) };
  Object.defineProperty(args, "roomId", { enumerable: true,
    get() { return ++reads === 1 ? uuid(1) : "not-a-uuid"; } });
  assert.equal((await a.update(args)).epoch, 2);
  // A getter materializing nested key material into the
  // snapshot is still refused, library not called.
  let calls = 0;
  const b = adapter({ createGroup: async (arg) => {
    calls++; return fakeLibrary().createGroup(arg); } });
  const evil = { roomId: uuid(1), creatorDeviceId: uuid(2) };
  Object.defineProperty(evil, "memberDeviceIds",
    { enumerable: true,
      get: () => [{ privateKey: "secret" }] });
  await assert.rejects(b.createGroup(evil),
    code("invalid_request"));
  assert.equal(calls, 0);
});
