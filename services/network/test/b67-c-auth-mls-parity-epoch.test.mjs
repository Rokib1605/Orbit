// B67-C: B66-A/B hardened config.mjs only (reserved/
// special-use TLDs, DNS label/host length + alpha TLD,
// placeholder-credential suffix/phrase/sequence variants,
// secret == client id); the auth-ceremony contract
// validator and direct provider() copies (B66-C, from
// B65-B) still accepted those shapes non-lab, reaching
// discovery / minting a contract config refuses. MLS:
// commit at epoch 2147483647 (the integer bound) advanced
// to 2147483648 in both mls.mjs (integer column overflow)
// and the adapter (group no coordination commit could
// match), and adapter forbidden-key plurals/variants
// (privateKeys, apiKey, encryptionKey, ...) crossed the
// boundary. Test doubles / local refusal only; no
// provider/credential/crypto claim, gates unchanged
// (0/56, flags OFF), lab synthetic preserved.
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
  OIDC_ISSUER: "https://id.adda-b67-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123",
  OIDC_REDIRECT_URI: "https://app.adda-b67-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b67-synthetic.com",
};
const longLabel = "a".repeat(64) + ".adda-b67-synthetic.com";
const longHost = ["a".repeat(63), "b".repeat(63),
  "c".repeat(63), "d".repeat(58), "com"].join("."); // 254

test("auth contract: reserved TLD / DNS length / TLD shape", () => {
  assert.equal(validateAuthContract(REAL).ok, true);
  for (const host of ["id.corp", "id.internal", "id.onion",
      "id.local", "id.home", "id.lan", "id.intranet",
      "id.alt", "id.arpa", "id.localdomain",
      "id.adda-b67-synthetic.c0m", "id.adda-b67-synthetic.c-m",
      "id.adda-b67-synthetic.c", "id.adda-b67-synthetic.xn--a",
      longLabel, longHost])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: `https://${host}` }).ok, false, host);
  // Redirect + App-Link pin carry the same rules.
  for (const host of ["app.corp", "app.adda-b67-synthetic.c0m",
      longLabel])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_REDIRECT_URI: `https://${host}/auth/callback`,
      ADDA_APP_LINK_HOST: host }).ok, false, host);
  // Lab synthetic shapes preserved.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "s".repeat(32),
    OIDC_REDIRECT_URI: "https://app.adda.test/auth/callback" }).ok, true);
});

test("auth contract: placeholder variants + secret==client id", () => {
  for (const bad of [
    { OIDC_CLIENT_SECRET: "placeholder123456" },
    { OIDC_CLIENT_SECRET: "password12345678" },
    { OIDC_CLIENT_SECRET: "password123password123" },
    { OIDC_CLIENT_SECRET: "please-change-me-now-1" },
    { OIDC_CLIENT_SECRET: "replace_with_your_secret" },
    { OIDC_CLIENT_SECRET: "your_secret_here_1234" },
    { OIDC_CLIENT_SECRET: "admin1234567890123" },
    { OIDC_CLIENT_SECRET: "12345678901234567890" },
    { OIDC_CLIENT_SECRET: "abcdefghijklmnopqr" },
    { OIDC_CLIENT_SECRET: "qwertyuiopasdfghjk" },
    { OIDC_CLIENT_ID: "test-123456" },
    { OIDC_CLIENT_ID: "adda-android-client",
      OIDC_CLIENT_SECRET: "adda-android-client" },
  ])
    assert.equal(validateAuthContract({ ...REAL, ...bad }).ok,
      false, JSON.stringify(Object.keys(bad)));
  assert.equal(validateAuthContract(REAL).ok, true);
});

test("provider: reserved/placeholder config refused pre-discovery", async () => {
  const base = { ADDA_MODE: "production",
    OIDC_ISSUER: "https://id.adda-b67-synthetic.com",
    OIDC_CLIENT_ID: "adda-android",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" };
  await assert.rejects(provider(false, { ...base,
    OIDC_ISSUER: "https://id.internal" }),
    { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_ISSUER: `https://${longLabel}` }),
    { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_CLIENT_SECRET: "12345678901234567890" }),
    { message: "missing_config" });
  await assert.rejects(provider(false, { ...base,
    OIDC_CLIENT_ID: "adda-android-client",
    OIDC_CLIENT_SECRET: "adda-android-client" }),
    { message: "missing_config" });
  // Fixture lab path unchanged.
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok((await fx.begin(
    "https://client.invalid/orbit/callback", "Maya")).url);
});

test("mls commit: epoch at integer bound cannot advance", async () => {
  let txns = 0;
  const db = { transaction: async () => { txns++; throw Object.assign(
    new Error("unavailable"), { code: "unavailable" }); } };
  const svc = mlsService(db,
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }));
  const commit = { room: uuid(3), commitId: uuid(4),
    epoch: 2147483646, commit: blob("commit") };
  // Advancing TO the bound reaches the transaction.
  await assert.rejects(svc.commit("access", commit),
    code("unavailable"));
  assert.equal(txns, 1);
  // Advancing PAST it (next = 2147483648) refuses locally.
  await assert.rejects(svc.commit("access",
    { ...commit, epoch: 2147483647 }), code("invalid_request"));
  assert.equal(txns, 1, "over-bound commit reached transaction");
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
    ({ epoch: 2147483647, roster: [deviceId, uuid(9)] }),
  encrypt: async ({ epoch }) =>
    ({ epoch, ciphertext: blob("ciphertext-bytes") }),
  decrypt: async () => ({ plaintext: "hello" }),
  ...overrides,
});
const adapter = (overrides) => mlsGroupLifecycle(
  { enabled: true, library: fakeLibrary(overrides) });

test("adapter: commit at epoch bound refused before library", async () => {
  let calls = 0;
  const counting = {};
  for (const m of ["addMembers", "removeMembers", "update"]) {
    const inner = fakeLibrary()[m];
    counting[m] = async (arg) => { calls++; return inner(arg); };
  }
  const a = adapter(counting);
  await a.processWelcome({ roomId: uuid(1), deviceId: uuid(2),
    welcome: blob("welcome") });
  assert.equal(a.state(uuid(1)).epoch, 2147483647);
  await assert.rejects(a.update({ roomId: uuid(1),
    deviceId: uuid(2) }), code("unavailable"));
  await assert.rejects(a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] }),
    code("unavailable"));
  assert.equal(calls, 0, "library called at epoch bound");
  assert.equal(a.state(uuid(1)).epoch, 2147483647);
  assert.equal(a.state(uuid(1)).suspended, false);
  // Plain commit path below the bound still works.
  const plain = adapter({ processWelcome: async ({ deviceId }) =>
    ({ epoch: 2147483646, roster: [deviceId] }) });
  await plain.processWelcome({ roomId: uuid(1), deviceId: uuid(2),
    welcome: blob("welcome") });
  assert.equal((await plain.update({ roomId: uuid(1),
    deviceId: uuid(2) })).epoch, 2147483647);
});

test("adapter: forbidden plural/variant keys refused", async () => {
  let calls = 0;
  const counting = {};
  for (const m of ["createGroup", "addMembers"]) {
    const inner = fakeLibrary()[m];
    counting[m] = async (arg) => { calls++; return inner(arg); };
  }
  const a = adapter(counting);
  for (const key of ["privateKeys", "secretKeys", "apiKey",
      "encryptionKey", "decryptionKey", "masterKey", "keyPair",
      "credentials", "seedPhrase", "plaintexts", "passwords",
      "tokens"])
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), [key]: "secret" }),
      code("invalid_request"), key);
  assert.equal(calls, 0, "library called with forbidden args");
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp"),
      encryptionKey: "secret" }] }), code("invalid_request"));
  // Library result variant: unavailable, no half-created group.
  let creates = 0;
  const b = adapter({ createGroup: async ({ memberDeviceIds }) => {
    creates++;
    const out = { epoch: 0, commit: blob("c0"),
      welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w-" + d) })) };
    return creates === 1 ? { ...out, privateKeys: ["secret"] } : out;
  } });
  await assert.rejects(b.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
    code("unavailable"));
  assert.throws(() => b.state(uuid(1)), code("unavailable"));
  await b.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: [uuid(3)] });
});
