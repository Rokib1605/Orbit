// B70-C: auth/MLS residual hardening.
// - Bare public suffixes (gov.uk/nhs.uk/edu.sg/ac.nz...),
//   ephemeral tunnel hosts (*.ngrok-free.app,
//   *.trycloudflare.com) and template labels
//   (domainname/websitename/...) passed as real
//   issuer/redirect/App-Link hosts in config, the
//   auth-ceremony contract and direct provider().
// - A credential that is the base64/base64url digest of
//   a template word or a public value (client id / host,
//   incl. the https://host form) is as publicly
//   derivable as the hex form B69-B refused; only hex
//   was judged. administrator+digits likewise passed.
// - Adapter library top-level results were extra-field
//   tolerant (B69-C residual): admin/ciphersuite/room
//   overrides a caller believed applied were silently
//   ignored, unlike args/entries. Wiring options extra
//   fields and a library carrying key-material fields
//   minted a ready adapter; auth/provider options extra
//   fields were silently ignored. Remaining MLS key
//   stems (kem/dh/aead/mac/cipher/commit/welcome/
//   application/handshake/traffic/wrapping/transport
//   key compounds) crossed.
// - Adapter groups were count-unbounded across rooms
//   (B65-C/B68-C/B69-C residual): in-memory group state
//   grew without limit. Cap 1024 groups (existing
//   groups keep working; new create/processWelcome
//   refuse before the library).
// Test doubles / local refusal only; no provider,
// credential or crypto claim, gates unchanged
// (0/56, flags OFF), lab synthetic preserved.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { validateAuthContract, createAuthCeremony }
  from "../auth-ceremony.mjs";
import { loadConfig } from "../config.mjs";
import { provider } from "../../identity/provider.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";

const code = (c) => (e) => e?.code === c;
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const digest = (algo, s, enc) =>
  createHash(algo).update(s).digest(enc);
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b70-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b70-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b70-synthetic.com",
};
const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
    "db.adda-b70-synthetic.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-b70-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b70-synthetic.com/auth/callback",
  ADDA_IDP: "zitadel",
  ADDA_APP_LINK_HOST: "app.adda-b70-synthetic.com",
  ADDA_REGISTRATION: "closed",
};
const configRefused = (env) => {
  try { loadConfig(env); return false; }
  catch (e) { return e.code === "invalid_config"; }
};

test("hosts: bare suffix / tunnel / template label mirror",
  async () => {
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
    const hosts = ["gov.uk", "nhs.uk", "me.uk", "sch.uk",
      "edu.sg", "gov.sg", "ac.nz", "school.nz",
      "glitch.me", "replit.app", "hf.space",
      "streamlit.app", "ngrok.io", "ngrok-free.app",
      "trycloudflare.com", "id.ngrok-free.app",
      "id.trycloudflare.com", "id.ngrok.io",
      "domainname.com", "id.websitename.com",
      "id.companyname.com", "id.sitename.com",
      "id.yourname.com"];
    for (const host of hosts) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
      assert.equal(configRefused({ ...PROD,
        OIDC_ISSUER: `https://${host}` }), true, host);
    }
    // Redirect + App-Link pin carry the same rules.
    for (const host of ["app.ngrok-free.app", "gov.uk",
        "app.domainname.com"])
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_REDIRECT_URI: `https://${host}/auth/callback`,
        ADDA_APP_LINK_HOST: host }).ok, false, host);
    // Direct provider() refuses before discovery.
    for (const host of ["gov.uk", "id.ngrok-free.app",
        "id.domainname.com"])
      await assert.rejects(provider(false,
        { ADDA_MODE: "production",
          OIDC_ISSUER: `https://${host}`,
          OIDC_CLIENT_ID: "adda-android",
          OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4" }),
        { message: "missing_config" }, host);
    // A template word inside a longer label, and a real
    // subdomain of a hosted platform suffix, stay allowed;
    // lab synthetic preserved.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: "https://id.domainnames.com" }).ok, true);
    assert.equal(validateAuthContract({ ADDA_MODE: "lab",
      OIDC_ISSUER: "https://issuer.adda.test",
      OIDC_CLIENT_ID: "client-123",
      OIDC_CLIENT_SECRET: "lab-secret-123456",
      OIDC_REDIRECT_URI:
        "https://app.adda.test/auth/callback" }).ok, true);
  });

test("credentials: base64 digest / scheme-form derived mirror",
  async () => {
    const badSecrets = [
      digest("sha256", "password", "base64url"),
      digest("sha256", "password", "base64"),
      digest("sha256", "password", "base64")
        .replace(/=+$/, ""),
      digest("sha512", "test", "base64url"),
      digest("sha1", "secret", "base64url"),
      // Hash of a public value, non-hex encodings and
      // the https://host form of the public host.
      digest("sha256", "adda-android", "base64url"),
      digest("sha256", "id.adda-b70-synthetic.com",
        "base64"),
      digest("sha256",
        "https://id.adda-b70-synthetic.com", "hex"),
      digest("sha256",
        "https://id.adda-b70-synthetic.com/", "hex"),
      digest("sha256",
        "https://app.adda-b70-synthetic.com", "base64url"),
      "administrator123456",
    ];
    for (const secret of badSecrets) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    }
    // Template digest as client id, and as DB password
    // (config inherits the same helpers).
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_ID: digest("sha256", "test", "base64url") })
      .ok, false);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:" +
        encodeURIComponent(
          digest("sha256", "password", "base64url")) +
        "@db.adda-b70-synthetic.com:5432/adda" +
        "?sslmode=verify-full" }), true);
    // Direct provider() refuses before discovery.
    for (const secret of [badSecrets[0], badSecrets[5],
        badSecrets[7], "administrator123456"])
      await assert.rejects(provider(false,
        { ADDA_MODE: "production",
          OIDC_ISSUER: "https://id.adda-b70-synthetic.com",
          OIDC_CLIENT_ID: "adda-android",
          OIDC_CLIENT_SECRET: secret }),
        { message: "missing_config" }, secret);
    // A base64 digest of an unrelated random value, and
    // the clean fixture/lab paths, still pass.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        digest("sha256", "kX9$mQ2!vR8#zL5", "base64url") })
      .ok, true);
    const fx = await provider(true, { ADDA_MODE: "lab" });
    assert.ok((await fx.begin(
      "https://client.invalid/orbit/callback", "Maya")).url);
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

test("adapter: library top-level results exact-shape",
  async () => {
    // Extra field on create: unavailable, no half group.
    const a = adapter({ createGroup: async () =>
      ({ epoch: 0, commit: blob("c"), welcomes: [],
        admin: true }) });
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) }), code("unavailable"));
    assert.throws(() => a.state(uuid(1)), code("unavailable"));
    // Non-enumerable / symbol / inherited extras likewise.
    for (const make of [
      () => { const o = { epoch: 0, commit: blob("c"),
          welcomes: [] };
        Object.defineProperty(o, "admin",
          { value: true, enumerable: false }); return o; },
      () => ({ epoch: 0, commit: blob("c"), welcomes: [],
        [Symbol("admin")]: true }),
      () => Object.assign(Object.create({ admin: true }),
        { epoch: 0, commit: blob("c"), welcomes: [] }),
    ]) {
      const b = adapter({ createGroup: async () => make() });
      await assert.rejects(b.createGroup({ roomId: uuid(1),
        creatorDeviceId: uuid(2) }), code("unavailable"));
    }
    // Commit-path extra (ciphersuite override believed
    // applied): state unchanged.
    const c = adapter({ update: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("c"), welcomes: [],
        ciphersuite: 2 }) });
    await c.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(c.update({ roomId: uuid(1),
      deviceId: uuid(2) }), code("unavailable"));
    assert.equal(c.state(uuid(1)).epoch, 0);
    // processWelcome / encrypt / decrypt extras.
    const d = adapter({ processWelcome: async ({ deviceId }) =>
      ({ epoch: 3, roster: [deviceId], admin: true }) });
    await assert.rejects(d.processWelcome({ roomId: uuid(1),
      deviceId: uuid(2), welcome: blob("w") }),
      code("unavailable"));
    const e = adapter({
      encrypt: async ({ epoch }) =>
        ({ epoch, ciphertext: blob("ct"), room: uuid(7) }),
      decrypt: async () => ({ plaintext: "hi", epoch: 99 }),
    });
    await e.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(e.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" }),
      code("unavailable"));
    await assert.rejects(e.decrypt({ roomId: uuid(1),
      deviceId: uuid(2), epoch: 0, ciphertext: blob("ct") }),
      code("unavailable"));
    // Clean results for every op still work, including a
    // commit result omitting welcomes (remove/update).
    const ok = adapter({ update: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("c") }) });
    await ok.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] });
    assert.equal((await ok.update({ roomId: uuid(1),
      deviceId: uuid(2) })).epoch, 1);
    assert.ok((await ok.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
    assert.equal((await ok.decrypt({ roomId: uuid(1),
      deviceId: uuid(2), epoch: 1,
      ciphertext: blob("ct") })).plaintext, "hello");
    assert.equal((await ok.processWelcome({ roomId: uuid(5),
      deviceId: uuid(2), welcome: blob("w") })).epoch, 3);
  });

test("adapter: wiring exact-shape / library key fields",
  async () => {
    // Extra / inherited options fields: disabled adapter,
    // never a ready one silently ignoring wiring.
    for (const opts of [
      { enabled: true, library: fakeLibrary(), admin: true },
      Object.assign(Object.create({ admin: true }),
        { enabled: true, library: fakeLibrary() }),
    ]) {
      const a = mlsGroupLifecycle(opts);
      assert.equal(a.status().enabled, false);
      await assert.rejects(a.createGroup({ roomId: uuid(1),
        creatorDeviceId: uuid(2) }), code("unavailable"));
    }
    // A library carrying key-material fields (incl. the
    // remaining MLS key stems) is not a reviewed library
    // shape: disabled, identity not minted.
    for (const key of ["privateKey", "kemKey", "dhKeyBytes",
        "aeadKey", "macKeyHex", "cipherKey",
        "symmetricKey", "commitKey", "welcomeKey",
        "applicationKey", "handshakeKey", "trafficKey",
        "wrappingKey", "transportKey", "hpkeKey"]) {
      const a = mlsGroupLifecycle({ enabled: true,
        library: { ...fakeLibrary(), [key]: "secret" } });
      assert.equal(a.status().enabled, false, key);
      assert.equal(a.status().library, null, key);
    }
    // Clean wiring still mints; flag-off still disabled
    // without touching the library.
    assert.equal(adapter().status().enabled, true);
    assert.equal(mlsGroupLifecycle(
      { enabled: false, library: fakeLibrary() })
      .status().enabled, false);
  });

test("auth/provider: options exact-shape", async () => {
  // validateAuthContract options: fixture + extra field
  // must not bypass provider presence in lab.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab" },
    { fixture: true }).ok, true);
  assert.equal(validateAuthContract({ ADDA_MODE: "lab" },
    { fixture: true, admin: true }).ok, false);
  assert.equal(validateAuthContract({ ADDA_MODE: "lab" },
    Object.assign(Object.create({ admin: true }),
      { fixture: true })).ok, false);
  // createAuthCeremony options extra: fail-closed facade.
  const good = createAuthCeremony(null,
    { env: {}, fixture: true });
  assert.equal(good.status().configured, true);
  const bad = createAuthCeremony(null,
    { env: {}, fixture: true, admin: true });
  assert.equal(bad.status().configured, false);
  await assert.rejects(bad.begin("https://client.invalid/cb"),
    code("auth_unavailable"));
  // provider options / discoveryGuard extra fields refuse
  // as missing_config before any discovery/fixture mint.
  await assert.rejects(provider(true, { ADDA_MODE: "lab" },
    { admin: true }), { message: "missing_config" });
  await assert.rejects(provider(true, { ADDA_MODE: "lab" },
    { discoveryGuard: { timeoutMs: 100, admin: true } }),
    { message: "missing_config" });
  await assert.rejects(provider(true, { ADDA_MODE: "lab" },
    Object.assign(Object.create({ admin: true }), {})),
    { message: "missing_config" });
  // Clean options still work (fixture lab path).
  const fx = await provider(true, { ADDA_MODE: "lab" },
    { discoveryGuard: { timeoutMs: 100 } });
  assert.ok((await fx.begin(
    "https://client.invalid/orbit/callback", "Maya")).url);
});

test("adapter: groups capped at 1024, existing keep working",
  async () => {
    let creates = 0;
    const a = adapter({ createGroup: async (arg) => {
      creates++; return fakeLibrary().createGroup(arg); } });
    for (let i = 1; i <= 1024; i++)
      await a.createGroup({ roomId: uuid(i),
        creatorDeviceId: uuid(9000) });
    assert.equal(creates, 1024);
    // 1025th group refuses before the library is called.
    await assert.rejects(a.createGroup({ roomId: uuid(2000),
      creatorDeviceId: uuid(9000) }), code("unavailable"));
    await assert.rejects(a.processWelcome(
      { roomId: uuid(2001), deviceId: uuid(9000),
        welcome: blob("w") }), code("unavailable"));
    assert.equal(creates, 1024, "library called past cap");
    // Existing groups are unaffected.
    assert.equal(a.state(uuid(1)).epoch, 0);
    assert.ok((await a.encrypt({ roomId: uuid(1),
      deviceId: uuid(9000), plaintext: "hi" })).ciphertext);
    assert.equal((await a.update({ roomId: uuid(1),
      deviceId: uuid(9000) })).epoch, 1);
  });
