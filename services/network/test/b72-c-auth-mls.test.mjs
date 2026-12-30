// B72-C: auth/MLS residual hardening beyond B71.
// - Object.prototype pollution supplied wiring values
//   the caller never set (adapter enabled, ceremony
//   fixture/enrollment op, env credentials, provider
//   mode/options, config mode): exact-shape checks stop
//   at Object.prototype and value reads inherited the
//   polluted fields. Inherited values from a caller's
//   own prototype still count (REV-13); only the
//   polluted root prototype is ignored.
// - More tunnel/dynamic-DNS suffixes (localtunnel,
//   bore, cfargotunnel, ts.net, dynu, noip, ...),
//   hyphenated/numbered template labels
//   (coming-soon, company-123, 123sample, sampleapp,
//   loremipsum) and numbered/corporate example-company
//   registrable labels passed as real hosts.
// - Algo-prefixed template/public hashes in sha3-256:/
//   sha-256:/{SHA256}/sha256$ form, 40/48-char truncated
//   digests, hash-of-base64-digest, reversed-template
//   hashes, wider generic secret heads (sso/identity/
//   oauth/signing/cookie/...) and generic client ids
//   (sso-client, client-app, oidc-client-id) passed.
// - Issuer/redirect (and DB) URLs were length-unbounded;
//   ceremony env:null silently defaulted to process.env,
//   validateAuthContract fixture non-boolean was silently
//   false, ceremony wiring getters were read twice
//   (validate-then-snapshot flip: huge cooldown /
//   oversize fixtureSample), and provider invalid
//   timeout/guard values threw raw TypeErrors instead
//   of missing_config before discovery.
// - Adapter encrypt accepted merely-encoded plaintext
//   (base64url/hex/reversed echo) as ciphertext, and
//   duplicate Welcomes/key packages across devices and
//   a Welcome equal to the commit were accepted.
// - Remaining key-material stems (privkey/keying/
//   entropy/nonce/binderkey/decryptkey/...) crossed on
//   list/function properties the boundary never judged,
//   and the plaintext cap counted UTF-16 code units,
//   so 65536 astral characters (256 KiB) passed a
//   64 KiB bound in both directions.
// Test doubles / local refusal only; no provider,
// credential or crypto claim, MLS coordination/adapter
// only, gates unchanged (0/56, flags OFF), lab and
// disposable-staging synthetic preserved.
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
const digest = (algo, s, enc = "hex") =>
  createHash(algo).update(s).digest(enc);
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b72-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b72-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b72-synthetic.com",
};
const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
    "db.adda-b72-synthetic.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: REAL.OIDC_ISSUER,
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET,
  OIDC_REDIRECT_URI: REAL.OIDC_REDIRECT_URI,
  ADDA_IDP: "zitadel",
  ADDA_APP_LINK_HOST: REAL.ADDA_APP_LINK_HOST,
  ADDA_REGISTRATION: "closed",
};
const configRefused = (env) => {
  try { loadConfig(env); return false; }
  catch (e) { return e.code === "invalid_config"; }
};
const providerRefused = async (env, opts) => {
  await assert.rejects(provider(false, env, opts),
    { message: "missing_config" });
};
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

test("prototype pollution supplies no wiring values",
  async () => {
    const polluted = ["enabled", "fixture", "begin",
      "ADDA_MODE", "OIDC_ISSUER", "OIDC_CLIENT_ID",
      "OIDC_CLIENT_SECRET", "OIDC_REDIRECT_URI",
      "ADDA_APP_LINK_HOST", "idpFetchTimeoutMs", "name"];
    try {
      // Adapter: polluted enabled / library identity.
      Object.prototype.enabled = true;
      assert.equal(mlsGroupLifecycle(
        { library: fakeLibrary() }).status().enabled, false);
      delete Object.prototype.enabled;
      Object.prototype.name = "polluted-lib";
      const noName = fakeLibrary(); delete noName.name;
      assert.equal(mlsGroupLifecycle(
        { enabled: true, library: noName })
        .status().enabled, false);
      delete Object.prototype.name;
      // Auth: polluted fixture and env credentials.
      Object.prototype.fixture = true;
      assert.equal(validateAuthContract(
        { ADDA_MODE: "lab" }).ok, false);
      assert.equal(createAuthCeremony(null,
        { env: { ADDA_MODE: "lab" } })
        .status().configured, false);
      delete Object.prototype.fixture;
      Object.assign(Object.prototype, {
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: REAL.OIDC_CLIENT_ID,
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET,
        OIDC_REDIRECT_URI: REAL.OIDC_REDIRECT_URI,
        ADDA_APP_LINK_HOST: REAL.ADDA_APP_LINK_HOST });
      assert.equal(validateAuthContract(
        { ADDA_MODE: "staging" }).ok, false);
      for (const k of polluted) delete Object.prototype[k];
      // Ceremony: polluted enrollment op is not cached.
      Object.prototype.begin = async () => ({ url: "polluted" });
      const cer = createAuthCeremony(null, {
        env: {}, fixture: true, fixtureSample: "Maya",
        retryCooldownMs: 0,
        loadEnrollment: async () => ({}) });
      await assert.rejects(
        cer.begin("https://client.invalid/cb"),
        code("auth_unavailable"));
      delete Object.prototype.begin;
      // Provider: polluted mode / timeout option ignored;
      // lab fixture still constructs.
      Object.prototype.ADDA_MODE = "production";
      Object.prototype.idpFetchTimeoutMs = 0;
      const p = await provider(true, {}, {});
      assert.ok((await p.begin(
        "https://client.invalid/cb", "Maya")).url);
      delete Object.prototype.ADDA_MODE;
      delete Object.prototype.idpFetchTimeoutMs;
      // Config: polluted mode does not select production.
      Object.prototype.ADDA_MODE = "production";
      assert.equal(loadConfig({}).mode, "lab");
      delete Object.prototype.ADDA_MODE;
    } finally {
      for (const k of polluted) delete Object.prototype[k];
    }
    // Inherited values from a caller's own prototype
    // still count (REV-13), clean wiring still works.
    assert.equal(validateAuthContract(
      Object.create(REAL)).ok, true);
    assert.equal(loadConfig(
      Object.create({ ADDA_MODE: "lab" })).mode, "lab");
    assert.equal(mlsGroupLifecycle(Object.assign(
      Object.create({ enabled: true }),
      { library: fakeLibrary() })).status().enabled, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
  });

test("hosts: more tunnel/dynamic + template labels mirror",
  async () => {
    const hosts = ["id.localtunnel.me", "id.tunnelto.dev",
      "id.bore.pub", "id.localhost.run",
      "id.cfargotunnel.com", "id.pinggy.link", "id.zrok.io",
      "id.expose.sh", "id.pagekite.me", "id.localxpose.io",
      "id.ts.net", "id.dynu.com", "id.ddns.net",
      "id.noip.com", "id.hopto.org", "id.zapto.org",
      "id.sytes.net", "id.myftp.org", "id.freemyip.com",
      "id.changeip.com", "id.coming-soon.com",
      "id.under-construction.com", "id.business-name.com",
      "id.brand-name.com", "id.company-123.com",
      "id.sandbox-123.com", "id.mock-123.com",
      "id.changeme-123.com", "id.123sample.com",
      "id.sampleapp.com", "id.demoapp.com",
      "id.loremipsum.com", "id.acme123.com",
      "id.acme-group.com", "id.contoso-tech.com",
      "id.yourcompanyname.com", "id.mybusiness.com"];
    for (const host of hosts) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
      assert.equal(configRefused({ ...PROD,
        OIDC_ISSUER: `https://${host}` }), true, host);
    }
    // Redirect/App-Link pin, DB host, provider subset.
    for (const host of ["app.localtunnel.me",
        "app.coming-soon.com", "app.acme123.com"])
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_REDIRECT_URI: `https://${host}/auth/callback`,
        ADDA_APP_LINK_HOST: host }).ok, false, host);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "db.localtunnel.me:5432/adda?sslmode=verify-full" }),
      true);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "db.coming-soon.com:5432/adda?sslmode=verify-full" }),
      true);
    for (const host of ["id.localtunnel.me", "id.ts.net",
        "id.coming-soon.com", "id.acme123.com"])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: `https://${host}`,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // Longer label merely containing a tunnel/template
    // word, clean and lab synthetic stay allowed.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: "https://id.localtunnels.com" }).ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
    assert.equal(validateAuthContract({ ADDA_MODE: "lab",
      OIDC_ISSUER: "https://issuer.adda.test",
      OIDC_CLIENT_ID: "client-123",
      OIDC_CLIENT_SECRET: "lab-secret-123456",
      OIDC_REDIRECT_URI:
        "https://app.adda.test/auth/callback" }).ok, true);
  });

test("credentials: prefixed/truncated/derived + generic mirror",
  async () => {
    const bad = [
      "sha3-256:" + digest("sha3-256", "password"),
      "sha-256:" + digest("sha256", "password"),
      "{SHA256}" + digest("sha256", "password", "base64"),
      "sha256$" + digest("sha256", "password"),
      digest("sha256", "password").slice(0, 40),
      digest("sha256", "password").slice(0, 48),
      digest("sha256", digest("sha256", "password", "base64")),
      digest("sha256", "drowssap"),
      "sha3-256:" + digest("sha3-256", "adda-android"),
      "sso-secret-123456", "identity-secret-123",
      "idp-secret-123456", "oauth-secret-1234",
      "openid-secret-123", "signing-secret-12",
      "encryption-secret-1", "cookie-secret-1234",
      "webhook-secret-12", "csrf-secret-12345",
      "refresh-secret-12",
    ];
    for (const secret of bad) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    }
    for (const id of ["sso-client", "auth-client",
        "login-client", "identity-client", "idp-client",
        "client-app", "oidc-client-id", "app-client-id"]) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_ID: id }).ok, false, id);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_ID: id }), true, id);
    }
    // DB password and provider subsets inherit.
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:" +
        "sha3-256:" + digest("sha3-256", "password") +
        "@db.adda-b72-synthetic.com:5432/adda" +
        "?sslmode=verify-full" }), true);
    for (const secret of [bad[0], bad[4], bad[9]])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: secret });
    await providerRefused({ ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "sso-client",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // Generated value merely containing "secret", and a
    // digest of an unrelated random value, still pass.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        "generated-secret-value-xk9m42" }).ok, true);
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        digest("sha256", "kX9$mQ2!vR8#zL5&pW7") }).ok, true);
    assert.equal(configRefused(PROD), false);
  });

test("wiring: URL caps, snapshot-once values, provider values",
  async () => {
    const longPath = "/" + "a".repeat(5000);
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: REAL.OIDC_ISSUER + longPath }).ok, false);
    assert.equal(configRefused({ ...PROD,
      OIDC_ISSUER: REAL.OIDC_ISSUER + longPath }), true);
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_REDIRECT_URI:
        "https://app.adda-b72-synthetic.com" + longPath })
      .ok, false);
    assert.equal(configRefused({ ...PROD,
      OIDC_REDIRECT_URI:
        "https://app.adda-b72-synthetic.com" + longPath }),
      true);
    const longDbPassword = Array.from({ length: 200 },
      (_, i) => digest("sha256", "b72-db-" + i, "base64url"))
      .join("").slice(0, 5000);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: `postgres://adda:${longDbPassword}@` +
        "db.adda-b72-synthetic.com:5432/adda" +
        "?sslmode=verify-full" }), true);
    await providerRefused({ ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER + longPath,
      OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // env:null is explicit shapeless wiring, never a
    // silent fall back to the process environment.
    const saved = {};
    for (const k of Object.keys(REAL)) {
      saved[k] = process.env[k]; process.env[k] = REAL[k];
    }
    try {
      assert.equal(createAuthCeremony(null, { env: null })
        .status().configured, false);
    } finally {
      for (const k of Object.keys(REAL)) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
    // Non-boolean fixture is misconfigured, not silently
    // treated as no-fixture.
    assert.equal(validateAuthContract({ ADDA_MODE: "lab" },
      { fixture: "true" }).reason, "provider_misconfigured");
    // Ceremony wiring getters are read exactly once:
    // a validate-then-snapshot flip cannot smuggle a
    // huge cooldown or an oversize fixtureSample.
    let cooldownReads = 0, sampleReads = 0;
    const flip = { env: {}, fixture: true,
      loadEnrollment: async () => ({
        begin: async () => ({ url: "clean" }) }) };
    Object.defineProperty(flip, "retryCooldownMs",
      { enumerable: true, get: () =>
        ++cooldownReads === 1 ? 0 : 86_400_000 * 365 });
    Object.defineProperty(flip, "fixtureSample",
      { enumerable: true, get: () =>
        ++sampleReads === 1 ? "Maya" : "x".repeat(1000) });
    const cer = createAuthCeremony(null, flip);
    assert.equal(cooldownReads, 1);
    assert.equal(sampleReads, 1);
    assert.equal(cer.status().configured, true);
    // Provider invalid timeout/guard values refuse as
    // missing_config before discovery/fixture use.
    for (const opts of [{ idpFetchTimeoutMs: 0 },
        { idpFetchTimeoutMs: "x" },
        { discoveryGuard: { timeoutMs: 0 } },
        { discoveryGuard: { now: 123 } },
        { discoveryGuard: { cooldownMs: 100,
            maxCooldownMs: 50 } }])
      await assert.rejects(
        provider(true, { ADDA_MODE: "lab" }, opts),
        { message: "missing_config" });
    // Clean wiring still works everywhere.
    const p = await provider(true, { ADDA_MODE: "lab" },
      { idpFetchTimeoutMs: 5000,
        discoveryGuard: { timeoutMs: 100 } });
    assert.ok((await p.begin(
      "https://client.invalid/cb", "Maya")).url);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
  });

test("adapter: encoded echo + duplicate blobs refused",
  async () => {
    // Merely-encoded plaintext is not ciphertext.
    for (const encode of [
        (s) => blob(s),
        (s) => Buffer.from(s).toString("base64")
          .replace(/=+$/, ""),
        (s) => Buffer.from(s).toString("hex"),
        (s) => [...s].reverse().join("")]) {
      const a = adapter({ encrypt: async ({ epoch,
          plaintext }) => ({ epoch,
            ciphertext: encode(plaintext) }) });
      await a.createGroup({ roomId: uuid(1),
        creatorDeviceId: uuid(2) });
      await assert.rejects(a.encrypt({ roomId: uuid(1),
        deviceId: uuid(2),
        plaintext: "hello secret world" }),
        code("unavailable"));
    }
    // Duplicate Welcome across devices: refused, no
    // group minted (clean retry then succeeds).
    let dup = true;
    const b = adapter({ createGroup: async (
        { memberDeviceIds }) => ({ epoch: 0,
          commit: blob("commit0"),
          welcomes: memberDeviceIds.map((d) => ({
            deviceId: d,
            welcome: dup ? blob("same-welcome")
              : blob("welcome-" + d) })) }) });
    await assert.rejects(b.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2),
      memberDeviceIds: [uuid(3), uuid(4)] }),
      code("unavailable"));
    dup = false;
    await b.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2),
      memberDeviceIds: [uuid(3), uuid(4)] });
    // Welcome equal to the commit blob is refused.
    const c = adapter({ createGroup: async (
        { memberDeviceIds }) => ({ epoch: 0,
          commit: blob("same-blob"),
          welcomes: memberDeviceIds.map((d) => ({
            deviceId: d, welcome: blob("same-blob") })) }) });
    await assert.rejects(c.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
      code("unavailable"));
    // Duplicate key package across devices: refused
    // before the library, epoch/roster unchanged.
    const d = adapter();
    await d.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(d.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3), uuid(4)],
      keyPackages: [
        { deviceId: uuid(3), package: blob("same-pkg") },
        { deviceId: uuid(4), package: blob("same-pkg") }] }),
      code("invalid_request"));
    assert.equal(d.state(uuid(1)).epoch, 0);
    // Duplicate Welcomes on an add commit: refused,
    // epoch/roster unchanged; distinct Welcomes then
    // succeed.
    let dupAdd = true;
    const e = adapter({ addMembers: async (
        { epoch, deviceIds }) => ({
          epoch: epoch + 1, commit: blob("commit-add"),
          welcomes: deviceIds.map((dev) => ({
            deviceId: dev,
            welcome: dupAdd ? blob("same-welcome")
              : blob("welcome-" + dev) })) }) });
    await e.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(e.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3), uuid(4)],
      keyPackages: [
        { deviceId: uuid(3), package: blob("pkg-3") },
        { deviceId: uuid(4), package: blob("pkg-4") }] }),
      code("unavailable"));
    assert.equal(e.state(uuid(1)).epoch, 0);
    dupAdd = false;
    assert.equal((await e.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3), uuid(4)],
      keyPackages: [
        { deviceId: uuid(3), package: blob("pkg-3") },
        { deviceId: uuid(4), package: blob("pkg-4") }] }))
      .epoch, 1);
    // Clean encrypt still works.
    assert.ok((await d.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
  });

test("adapter: remaining key stems + plaintext byte cap",
  async () => {
    // Key-material stems on list properties and on
    // library method functions cross the boundary.
    for (const key of ["privkey", "keyingMaterial",
        "entropy", "nonce", "binderKey", "decryptKey",
        "encryptKey", "signKey", "sealingKey", "wrapKey",
        "kdfKey", "ecdsaKey", "iv"]) {
      const a = adapter({ createGroup: async (
          { memberDeviceIds }) => {
          const welcomes = memberDeviceIds.map((dev) => ({
            deviceId: dev, welcome: blob("welcome-" + dev) }));
          welcomes[key] = "secret";
          return { epoch: 0, commit: blob("commit0"),
            welcomes };
        } });
      await assert.rejects(a.createGroup({ roomId: uuid(1),
        creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
        code("unavailable"), key);
      const method = async ({ epoch }) =>
        ({ epoch, ciphertext: blob("ct") });
      method[key] = "secret";
      const b = adapter({ encrypt: method });
      assert.equal(b.status().enabled, false, key);
    }
    // Plaintext bound is bytes, not UTF-16 code units:
    // 40000 astral chars = 160000 bytes > 65536.
    let librarySaw = false;
    const c = adapter({ encrypt: async ({ epoch }) => {
      librarySaw = true;
      return { epoch, ciphertext: blob("ct") };
    } });
    await c.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(c.encrypt({ roomId: uuid(1),
      deviceId: uuid(2),
      plaintext: "\u{1F600}".repeat(40000) }),
      code("invalid_request"));
    assert.equal(librarySaw, false);
    // Decrypt output over the byte bound is unavailable.
    const d = adapter({ decrypt: async () => ({
      plaintext: "\u{1F600}".repeat(40000) }) });
    await d.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(d.decrypt({ roomId: uuid(1),
      deviceId: uuid(2), epoch: 0,
      ciphertext: blob("ct") }), code("unavailable"));
    // At-bound ASCII and clean wiring still pass.
    assert.ok((await c.encrypt({ roomId: uuid(1),
      deviceId: uuid(2),
      plaintext: "a".repeat(65536) })).ciphertext);
    assert.equal(adapter().status().enabled, true);
  });
