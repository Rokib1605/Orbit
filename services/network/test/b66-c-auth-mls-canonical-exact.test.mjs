// B66-C: auth/MLS residual parity. B65-B canonical-host /
// placeholder-credential rules landed only in config.mjs;
// the auth-ceremony contract validator (documented as the
// re-check for callers bypassing loadConfig) and direct
// provider() construction still accepted single-label /
// uppercase / trailing-dot / :443 issuers, placeholder
// credentials and (provider) plain-http / short-secret
// deployed config, reaching discovery instead of refusing
// locally. B65-C exact-shape/forbidden boundary likewise
// missed mls.mjs commit/queueWelcome/add-entries and
// adapter forbidden-key variants; adapter processWelcome
// accepted epochs beyond the mls.mjs integer bound and a
// control-char library identity. Test doubles / loopback
// refusal only; no provider/credential/crypto claim, gates
// unchanged (0/56, flags OFF), lab synthetic preserved.
import assert from "node:assert/strict";
import test from "node:test";
import { validateAuthContract } from "../auth-ceremony.mjs";
import { provider } from "../../identity/provider.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { mlsService } from "../mls.mjs";

const code = (c) => (e) => e?.code === c;
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b66-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123",
  OIDC_REDIRECT_URI: "https://app.adda-b66-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b66-synthetic.com",
};

test("auth contract: canonical issuer/redirect/app-link (non-lab)", () => {
  assert.equal(validateAuthContract(REAL).ok, true);
  // Explicit :443 redirect stays accepted (G5 pinned).
  assert.equal(validateAuthContract({ ...REAL,
    OIDC_REDIRECT_URI:
      "https://app.adda-b66-synthetic.com:443/auth/callback" }).ok, true);
  for (const bad of [
    { OIDC_ISSUER: "https://idp" },
    { OIDC_ISSUER: "https://ID.adda-b66-synthetic.com" },
    { OIDC_ISSUER: "https://id.adda-b66-synthetic.com." },
    { OIDC_ISSUER: "https://id.adda-b66-synthetic.com:443" },
    { OIDC_ISSUER: "https://id_host.adda-b66-synthetic.com" },
    { OIDC_ISSUER: "https://id.adda-b66-synthetic.com/" },
    { OIDC_ISSUER: "https://id.adda-b66-synthetic.com/oidc/" },
    { OIDC_ISSUER: "https://foo.localhost" },
    { OIDC_REDIRECT_URI: "https://APP.adda-b66-synthetic.com/auth/callback" },
    { OIDC_REDIRECT_URI: "https://app.adda-b66-synthetic.com./auth/callback" },
    { OIDC_REDIRECT_URI: "https://app/auth/callback",
      ADDA_APP_LINK_HOST: "app" },
    { ADDA_APP_LINK_HOST: "app.adda-b66-synthetic.123",
      OIDC_REDIRECT_URI: "https://app.adda-b66-synthetic.123/auth/callback" },
  ])
    assert.equal(validateAuthContract({ ...REAL, ...bad }).ok,
      false, JSON.stringify(bad));
  // Lab synthetic shapes preserved.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "s".repeat(32),
    OIDC_REDIRECT_URI: "https://app.adda.test/auth/callback" }).ok, true);
});

test("auth contract: placeholder credentials refused (non-lab)", () => {
  for (const bad of [
    { OIDC_CLIENT_SECRET: "x".repeat(32) },
    { OIDC_CLIENT_SECRET: "passwordpassword" },
    { OIDC_CLIENT_SECRET: "changeme-changeme-1" },
    { OIDC_CLIENT_SECRET: "  s3cure-random-secret-123  " },
    { OIDC_CLIENT_ID: "changeme" },
    { OIDC_CLIENT_ID: "a".repeat(16) },
  ])
    assert.equal(validateAuthContract({ ...REAL, ...bad }).ok,
      false, JSON.stringify(Object.keys(bad)));
  assert.equal(validateAuthContract(REAL).ok, true);
});

test("provider: deployed config refused before discovery", async () => {
  // Loopback :9 refuses fast if discovery is attempted; the
  // pinned refusal must be local missing_config instead.
  const base = { ADDA_MODE: "production",
    OIDC_ISSUER: "https://127.0.0.1:9",
    OIDC_CLIENT_ID: "adda-android",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" };
  await assert.rejects(provider(false, base),
    { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_ISSUER: "https://idp" }), { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_ISSUER: "https://id.adda-b66-synthetic.com/",
    }), { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_CLIENT_SECRET: "x".repeat(32) }),
    { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_CLIENT_SECRET: "short" }), { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_CLIENT_ID: "adda android" }), { message: "missing_config" });
  // Plain http to a non-loopback host in lab, and http
  // loopback without the explicit seam flag: local refusal.
  await assert.rejects(provider(false, { ADDA_MODE: "lab",
    OIDC_ISSUER: "http://127.0.0.1:9", OIDC_CLIENT_ID: "adda",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" }),
    { message: "missing_config" });
  // Fixture lab path and its redirect exceptions unchanged.
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok((await fx.begin(
    "https://client.invalid/orbit/callback", "Maya")).url);
  assert.ok((await fx.begin(
    "http://localhost:4184/callback", "Maya")).url);
});

test("mls commit/queueWelcome/add-entry: exact shape only", async () => {
  let txns = 0;
  const db = { transaction: async () => { txns++; throw Object.assign(
    new Error("unavailable"), { code: "unavailable" }); } };
  const svc = mlsService(db,
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }));
  const commit = { room: uuid(3), commitId: uuid(4), epoch: 0,
    commit: blob("commit") };
  const welcome = { room: uuid(3), deviceId: uuid(5), epoch: 1,
    welcome: blob("welcome") };
  // Plain data reaches the transaction (fake refuses there).
  await assert.rejects(svc.commit("access", commit),
    code("unavailable"));
  await assert.rejects(svc.queueWelcome("access", welcome),
    code("unavailable"));
  assert.equal(txns, 2);
  const nonEnum = (o, k) =>
    Object.defineProperty(o, k, { value: "secret", enumerable: false });
  for (const bad of [
    { ...commit, plaintext: "secret" },
    nonEnum({ ...commit }, "privateKey"),
    { ...commit, [Symbol("x")]: 1 },
    { ...commit, add: [{ deviceId: uuid(5), accountId: uuid(6),
        plaintext: "secret" }] },
    { ...commit, add: [nonEnum(
        { deviceId: uuid(5), accountId: uuid(6) }, "privateKey")] },
  ])
    await assert.rejects(svc.commit("access", bad),
      code("invalid_request"));
  for (const bad of [
    { ...welcome, plaintext: "secret" },
    nonEnum({ ...welcome }, "groupSecret"),
    { ...welcome, [Symbol("x")]: 1 },
  ])
    await assert.rejects(svc.queueWelcome("access", bad),
      code("invalid_request"));
  assert.equal(txns, 2, "shapeless data reached transaction");
});

const fakeLibrary = (overrides = {}) => ({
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
});
const adapter = (overrides) => mlsGroupLifecycle(
  { enabled: true, library: fakeLibrary(overrides) });

test("adapter: forbidden-key variants refused both directions", async () => {
  let calls = 0;
  const counting = {};
  for (const m of ["createGroup", "addMembers", "removeMembers",
      "update", "processWelcome", "encrypt", "decrypt"]) {
    const inner = fakeLibrary()[m];
    counting[m] = async (arg) => { calls++; return inner(arg); };
  }
  const a = adapter(counting);
  for (const key of ["secret", "signingKey", "private_key",
      "sessionKey", "accessToken", "password"])
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), [key]: "secret" }),
      code("invalid_request"), key);
  assert.equal(calls, 0, "library called with forbidden args");
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp"),
      signingKey: "secret" }] }), code("invalid_request"));
  // Library result / welcome entry variants: unavailable,
  // no half-created group, plain retry succeeds.
  let creates = 0;
  const b = adapter({ createGroup: async ({ memberDeviceIds }) => {
    creates++;
    const out = { epoch: 0, commit: blob("c0"),
      welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w-" + d) })) };
    return creates === 1 ? { ...out, secret: "secret" } : out;
  } });
  await assert.rejects(b.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
    code("unavailable"));
  assert.throws(() => b.state(uuid(1)), code("unavailable"));
  await b.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: [uuid(3)] });
});

test("adapter: epoch bound, identity shape, empty plaintext", async () => {
  const huge = adapter({ processWelcome: async ({ deviceId }) =>
    ({ epoch: 2147483648, roster: [deviceId] }) });
  await assert.rejects(huge.processWelcome({ roomId: uuid(1),
    deviceId: uuid(2), welcome: blob("welcome") }),
    code("unavailable"));
  assert.throws(() => huge.state(uuid(1)), code("unavailable"));
  const atCap = adapter({ processWelcome: async ({ deviceId }) =>
    ({ epoch: 2147483647, roster: [deviceId] }) });
  assert.equal((await atCap.processWelcome({ roomId: uuid(1),
    deviceId: uuid(2), welcome: blob("welcome") })).epoch, 2147483647);
  // Control-char / newline library identity: adapter stays
  // disabled (status must not carry a spoofable identity).
  for (const name of ["OpenMLS\nadmin", " OpenMLS", "OpenMLS\u0000"])
    assert.equal(mlsGroupLifecycle({ enabled: true,
      library: fakeLibrary({ name }) }).status().enabled, false, name);
  assert.equal(adapter().status().enabled, true);
  // Decrypt returning empty plaintext (encrypt refuses empty
  // input): unavailable, group state unchanged.
  const empty = adapter({ decrypt: async () => ({ plaintext: "" }) });
  await empty.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(empty.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0, ciphertext: blob("ct") }),
    code("unavailable"));
  const plain = adapter();
  await plain.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  assert.equal((await plain.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0, ciphertext: blob("ct") })).plaintext,
    "hello");
});
