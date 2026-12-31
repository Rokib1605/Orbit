// B71-C: auth/MLS residual hardening beyond B70.
// - Tunnel/dynamic-DNS subdomains other than ngrok/
//   trycloudflare (*.loca.lt, *.serveo.net,
//   *.duckdns.org, *.no-ip.com, *.dyndns.org), numbered
//   template labels (sample123/demo123/...) and template
//   name labels (comingsoon/yourbusiness/...) passed as
//   real issuer/redirect/App-Link/DB hosts.
// - md5 / double-hash / algo-prefixed / truncated /
//   plain-encoded template or public credentials are as
//   publicly derivable as the sha256 hex form refused.
// - Client id / secret had no length cap and control
//   characters (NUL in client id, newline in secret)
//   passed non-lab in config/auth/provider.
// - Adapter library benign/inherited/symbol extra fields
//   minted a ready adapter (B70-C residual: identity
//   shape-bounded but not exact); remaining key stems
//   (rawKey/nonceKey/x25519/hkdf/salt/prk...) crossed.
// - Adapter per-room op queues were count-unbounded
//   (concurrent flood on one/distinct rooms grew pending
//   promises without limit; groups capped in B70-C).
// - Auth ceremony wiring values (non-function
//   loadEnrollment/clock, invalid retryCooldownMs,
//   non-string fixtureSample) were silently defaulted,
//   and an enrollment result with extra fields was
//   cached as usable.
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
  OIDC_ISSUER: "https://id.adda-b71-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b71-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b71-synthetic.com",
};
const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
    "db.adda-b71-synthetic.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-b71-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b71-synthetic.com/auth/callback",
  ADDA_IDP: "zitadel",
  ADDA_APP_LINK_HOST: "app.adda-b71-synthetic.com",
  ADDA_REGISTRATION: "closed",
};
const configRefused = (env) => {
  try { loadConfig(env); return false; }
  catch (e) { return e.code === "invalid_config"; }
};
const providerRefused = async (env) => {
  await assert.rejects(provider(false, env),
    { message: "missing_config" });
};

test("hosts: tunnel/dynamic subdomain + numbered template mirror",
  async () => {
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
    const hosts = ["id.loca.lt", "id.serveo.net",
      "id.duckdns.org", "id.no-ip.com", "id.dyndns.org",
      "id.sample123.com", "id.demo123.com", "id.test123.com",
      "id.fake123.com", "id.dummy123.com", "id.mock123.com",
      "id.stub123.com", "id.sandbox123.com", "id.temp123.com",
      "id.temporary123.com", "id.insert123.com",
      "id.todo123.com", "id.changeme123.com",
      "id.lorem123.com", "id.foo123.com", "id.xxx123.com",
      "id.company123.com", "id.appname123.com",
      "id.domainname123.com", "id.mysite123.com",
      "id.yoursite123.com", "id.comingsoon.com",
      "id.underconstruction.com", "id.yourbusiness.com",
      "id.businessname.com", "id.yourbrand.com",
      "id.brandname.com"];
    for (const host of hosts) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
      assert.equal(configRefused({ ...PROD,
        OIDC_ISSUER: `https://${host}` }), true, host);
    }
    // Redirect + App-Link pin, DB host (config), provider.
    for (const host of ["app.loca.lt", "app.sample123.com",
        "app.comingsoon.com"])
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_REDIRECT_URI: `https://${host}/auth/callback`,
        ADDA_APP_LINK_HOST: host }).ok, false, host);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "db.loca.lt:5432/adda?sslmode=verify-full" }), true);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "db.sample123.com:5432/adda?sslmode=verify-full" }),
      true);
    for (const host of ["id.loca.lt", "id.sample123.com",
        "id.comingsoon.com"])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: `https://${host}`,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // Longer label merely containing a template word and
    // lab synthetic stay allowed.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: "https://id.samples1234.com" }).ok, true);
    assert.equal(validateAuthContract({ ADDA_MODE: "lab",
      OIDC_ISSUER: "https://issuer.adda.test",
      OIDC_CLIENT_ID: "client-123",
      OIDC_CLIENT_SECRET: "lab-secret-123456",
      OIDC_REDIRECT_URI:
        "https://app.adda.test/auth/callback" }).ok, true);
  });

test("credentials: md5/double/prefixed/truncated/encoded mirror",
  async () => {
    const bad = [
      digest("md5", "password"),
      digest("md5", "secret"),
      digest("md5", "adda-android"),
      digest("sha256", digest("sha256", "password")),
      digest("sha256", digest("sha256", "adda-android")),
      "sha256:" + digest("sha256", "password"),
      "sha256=" + digest("sha256", "adda-android"),
      digest("sha256", "password").slice(0, 32),
      digest("sha256", "password", "base64url").slice(0, 32),
      Buffer.from("password12345678").toString("hex"),
      Buffer.from("password12345678").toString("base64"),
      Buffer.from("secret1234567890").toString("base64url"),
    ];
    for (const secret of bad) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    }
    // As client id and DB password (config inherits).
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_ID: digest("md5", "test") }).ok, false);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:" +
        digest("md5", "password") +
        "@db.adda-b71-synthetic.com:5432/adda" +
        "?sslmode=verify-full" }), true);
    for (const secret of [bad[0], bad[3], bad[5], bad[9]])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: secret });
    // Digest/encoding of an unrelated random value passes.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        digest("md5", "kX9$mQ2!vR8#zL5&pW7") }).ok, true);
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET: Buffer.from(
        "kX9$mQ2!vR8#zL5&pW7@nB4").toString("base64") })
      .ok, true);
  });

test("credentials: length caps + control chars mirror",
  async () => {
    const longSecret = Array.from({ length: 20 }, (_, i) =>
      digest("sha256", "b71-long-" + i, "base64url"))
      .join("").slice(0, 600);
    const longClient = Array.from({ length: 10 }, (_, i) =>
      digest("sha256", "b71-client-" + i, "hex"))
      .join("").slice(0, 300);
    for (const env of [
      { ...REAL, OIDC_CLIENT_SECRET: longSecret },
      { ...REAL, OIDC_CLIENT_ID: longClient },
      { ...REAL, OIDC_CLIENT_ID: "adda\u0000android123" },
      { ...REAL,
        OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5\npW7@nB4x" },
      { ...REAL,
        OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5\u007fpW7@nB4" },
    ]) {
      assert.equal(validateAuthContract(env).ok, false);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_ID: env.OIDC_CLIENT_ID,
        OIDC_CLIENT_SECRET: env.OIDC_CLIENT_SECRET }), true);
    }
    for (const env of [
      { ADDA_MODE: "production", OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: longClient,
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET },
      { ADDA_MODE: "production", OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: longSecret },
      { ADDA_MODE: "production", OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda\u0000android123",
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET },
    ]) await providerRefused(env);
    // At-cap generated-looking values still pass.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET: longSecret.slice(0, 512) }).ok, true);
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_ID: longClient.slice(0, 255) }).ok, true);
    assert.equal(configRefused(PROD), false);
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

test("adapter: library exact-shape + remaining key stems",
  async () => {
    // Benign-looking extra/inherited/symbol/non-enumerable
    // library fields: no ready adapter, no minted identity.
    const nonEnum = fakeLibrary();
    Object.defineProperty(nonEnum, "reviewed",
      { value: true, enumerable: false });
    for (const library of [
      { ...fakeLibrary(), admin: true },
      { ...fakeLibrary(), reviewed: true },
      Object.assign(Object.create({ admin: true }),
        fakeLibrary()),
      { ...fakeLibrary(), [Symbol("admin")]: true },
      nonEnum,
    ]) {
      const a = mlsGroupLifecycle({ enabled: true, library });
      assert.equal(a.status().enabled, false);
      assert.equal(a.status().library, null);
      await assert.rejects(a.createGroup({ roomId: uuid(1),
        creatorDeviceId: uuid(2) }), code("unavailable"));
    }
    // Remaining key-material stems on the library.
    for (const key of ["key", "keys", "keyBytes", "rawKey",
        "nonceKey", "ivKey", "x25519Key", "ed25519Key",
        "hkdfKey", "salt", "saltValue", "prk", "ikm", "okm",
        "keySchedule", "membershipTag", "confirmationTag"]) {
      const a = mlsGroupLifecycle({ enabled: true,
        library: { ...fakeLibrary(), [key]: "secret" } });
      assert.equal(a.status().enabled, false, key);
      assert.equal(a.status().library, null, key);
    }
    // Clean exact library still mints and works; flag-off
    // still disabled without touching the library.
    const ok = adapter();
    assert.equal(ok.status().enabled, true);
    await ok.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    assert.ok((await ok.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
    assert.equal(mlsGroupLifecycle(
      { enabled: false, library: fakeLibrary() })
      .status().enabled, false);
  });

test("adapter: per-room + total pending op queues capped",
  async () => {
    let release;
    const hang = new Promise((r) => { release = r; });
    const a = adapter({ encrypt: async ({ epoch }) => {
      await hang;
      return { epoch, ciphertext: blob("ct") };
    } });
    await a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await a.createGroup({ roomId: uuid(3),
      creatorDeviceId: uuid(2) });
    // 200 concurrent ops on one room: at most the cap is
    // accepted pending; the excess refuses promptly
    // (before the library), not queued without bound.
    const pending = [];
    let refused = 0;
    for (let i = 0; i < 200; i++)
      pending.push(a.encrypt({ roomId: uuid(1),
        deviceId: uuid(2), plaintext: "hi" })
        .then(() => "ok", (e) => { refused++; return e.code; }));
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(refused >= 100,
      `only ${refused}/200 refused while library hung`);
    // Another room is unaffected by the flooded room.
    const other = a.encrypt({ roomId: uuid(3),
      deviceId: uuid(2), plaintext: "hi" });
    release();
    const results = await Promise.all(pending);
    assert.ok(results.filter((x) => x === "ok").length <= 64);
    assert.ok((await other).ciphertext);
    // After drain, the flooded room works again.
    assert.ok((await a.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
  });

test("auth ceremony: wiring values + enrollment result exact",
  async () => {
    // Invalid wiring values fail closed, never silently
    // default to the real enrollment/clock/cooldown.
    for (const opts of [
      { env: {}, fixture: true, loadEnrollment: "evil" },
      { env: {}, fixture: true, clock: 123 },
      { env: {}, fixture: true, retryCooldownMs: -1 },
      { env: {}, fixture: true, retryCooldownMs: 1.5 },
      { env: {}, fixture: true,
        retryCooldownMs: 86_400_000 * 365 },
      { env: {}, fixture: true, fixtureSample: 123 },
      { env: {}, fixture: true,
        fixtureSample: "x".repeat(1000) },
      { env: {}, fixture: true,
        fixtureSample: "bad\u0000name" },
    ]) {
      const c = createAuthCeremony(null, opts);
      assert.equal(c.status().configured, false,
        JSON.stringify(Object.keys(opts)));
      await assert.rejects(
        c.begin("https://client.invalid/cb"),
        code("auth_unavailable"));
    }
    // Enrollment result with extra/inherited fields is a
    // provider failure (cooldown + retry), never cached;
    // a clean exact-shape result then recovers.
    let builds = 0;
    const cer = createAuthCeremony(null, {
      env: {}, fixture: true, fixtureSample: "Maya",
      retryCooldownMs: 0,
      loadEnrollment: async () => {
        builds++;
        return builds === 1
          ? { begin: async () => ({ url: "x" }), admin: true }
          : { begin: async () => ({ url: "clean" }) };
      },
    });
    assert.equal(cer.status().configured, true);
    await assert.rejects(
      cer.begin("https://client.invalid/cb"),
      code("auth_unavailable"));
    assert.equal(
      (await cer.begin("https://client.invalid/cb")).url,
      "clean");
    assert.equal(builds, 2);
    // Clean wiring still works.
    const good = createAuthCeremony(null,
      { env: {}, fixture: true, fixtureSample: "Maya",
        retryCooldownMs: 30_000, clock: () => Date.now() });
    assert.equal(good.status().configured, true);
  });
