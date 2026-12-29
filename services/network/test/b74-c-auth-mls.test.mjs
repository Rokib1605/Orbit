// B74-C: auth/MLS residual hardening beyond B73.
// - Wildcard-localhost/request-bin/dynamic-DNS suffixes
//   (local.gd, requestcatcher, webhook.cool, no-ip.net,
//   dynalias, freedns-style names), default/generic/
//   this/some/any template labels, coming-soon-page /
//   under-construction-site, unnamed/untitled/no-name,
//   fictional-company corporation/holdings/systems
//   forms (acme-corporation, vandelay, lexcorp,
//   dunder-mifflin, massive-dynamic, weyland-yutani)
//   and more bare ccSLDs (mil.bd, firm.in, edu.my,
//   ac.th, net.vn, edu.ph, net.id, gov.np, net.lk,
//   gob.pk, com.bt, org.af) passed as real hosts in
//   every copy (config incl. DB arm / auth / provider).
// - Platform/tenant/payment/cache generic compounds,
//   passphrase doubles, <head>-api-key compounds,
//   2fa/verification/invite/registration compounds,
//   and generic client ids in -client-id / numbered
//   platform forms (server-client-id, android-client-1,
//   adda-android-client-id) passed.
// - Template/public derivations in 20/24-char, tail-24
//   and offset-window truncated digest form, algo
//   prefixes with | / . # [ ] -- separators, lowercase
//   and =-padded base32 template encodings, hashes of
//   pass123/abc123/password-123/secret1/welcome1 and
//   CRLF forms, hashes of http://host, host:8443,
//   host/auth/callback, clientId=/secret=/auth:/orbit:
//   labelled publics, and the reversed-label host
//   squash passed.
// - validateAuthContract/ceremony ignored a bogus or
//   lab ADDA_IDP, a malformed ADDA_FLAGS, a05/core/
//   prototype/oidc_ceremony flag opt-ins config
//   refuses, a non-"1" loopback-flag value and a
//   duplicate allowlist entry, so ceremony status()
//   reported configured for env config refuses at
//   build; provider likewise ignored ADDA_IDP and the
//   loopback-flag value pre-discovery; config likewise
//   accepted the loopback value and duplicates; an
//   enrollment op carrying properties on its prototype
//   was cached as usable.
// - Adapter encrypt/decrypt accepted lowercase-base32,
//   rot13, atbash, hex-of-reversed, double-base64,
//   base32-of-base32 and base64-of-rot13 echoes (and
//   decrypt base64-of-reversed / reversed-hex /
//   uppercase-hex echoes).
// - A library method carrying benign or key-material
//   properties on its prototype minted a ready
//   adapter (exact-shape/intrinsic-keys checked only
//   the function itself, and the forbidden-key walk
//   skipped the prototype), and a library identity
//   name that is itself a key-material field name
//   (privateKey) was reported in status().
// Test doubles / local refusal only; no provider,
// credential or crypto claim, MLS coordination/adapter
// only, gates unchanged (0/56, flags OFF), lab and
// disposable-staging synthetic preserved. Commit-blob
// replay across epochs remains the pinned-fixture
// residual (not touched here).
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
const digest = (algo, s) =>
  createHash(algo).update(s).digest("hex");
const base32 = (x) => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0, out = "";
  for (const b of Buffer.from(x)) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) {
      out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
    }
  }
  if (bits) out += A[(val << (5 - bits)) & 31];
  return out;
};
const rot13 = (x) => x.replace(/[a-z]/gi, (c) => {
  const b = c <= "Z" ? 65 : 97;
  return String.fromCharCode(
    b + (c.charCodeAt(0) - b + 13) % 26);
});
const atbash = (x) => x.replace(/[a-z]/gi, (c) =>
  String.fromCharCode(
    (c <= "Z" ? 155 : 219) - c.charCodeAt(0)));
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b74-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b74-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b74-synthetic.com",
};
const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
    "db.adda-b74-synthetic.com:5432/adda?sslmode=verify-full",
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

test("hosts: request-bin/dynamic + template + ccSLD mirror",
  async () => {
    const hosts = ["id.local.gd", "id.requestcatcher.com",
      "id.webhook.cool", "id.putsreq.com", "id.postb.in",
      "id.hookbin.com", "id.mockbin.org", "id.httpbun.com",
      "id.no-ip.net", "id.noip.me", "id.ddns.me",
      "id.dynalias.com", "id.dnsalias.net", "id.myvnc.com",
      "id.serveftp.com", "id.bounceme.net", "id.mine.nu",
      "id.chickenkiller.com", "id.crabdance.com",
      "id.kozow.com", "id.loseyourip.com", "id.ooguy.com",
      "id.theworkpc.com", "id.default-domain.com",
      "id.default-website.com", "id.generic-company.com",
      "id.generic-domain.com", "id.this-company.com",
      "id.this-site.com", "id.some-company.com",
      "id.any-domain.com", "id.my-own-domain.com",
      "id.coming-soon-page.com",
      "id.under-construction-site.com",
      "id.site-under-construction.com",
      "id.work-in-progress.com", "id.unnamed.com",
      "id.untitled.com", "id.no-name.com", "id.noname.com",
      "id.acme-corporation.com", "id.acme-holdings.com",
      "id.acme-international.com",
      "id.wayne-corporation.com",
      "id.umbrella-corporation.com", "id.lexcorp.com",
      "id.lex-corp.com", "id.vandelay.com",
      "id.vandelay-industries.com", "id.dunder-mifflin.com",
      "id.massive-dynamic.com", "id.cyberdyne-systems.com",
      "id.tyrell-corporation.com", "id.weyland-yutani.com",
      "id.fill-name.com", "id.lorem-ipsum.com"];
    for (const host of hosts)
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
    for (const host of ["mil.bd", "firm.in", "ind.in",
        "gen.in", "res.in", "mil.in", "edu.my", "gov.my",
        "mil.my", "name.my", "ac.th", "go.th", "net.th",
        "or.th", "net.vn", "edu.vn", "gov.vn", "info.vn",
        "biz.vn", "edu.ph", "gov.ph", "mil.ph", "net.id",
        "gov.np", "edu.np", "mil.np", "info.np", "net.lk",
        "edu.lk", "gov.lk", "sch.lk", "gob.pk", "com.bt",
        "org.af"])
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
    // Config (incl. DB arm) and provider subsets inherit.
    for (const host of ["id.local.gd", "id.requestcatcher.com",
        "id.no-ip.net", "id.default-domain.com",
        "id.acme-corporation.com", "id.vandelay.com",
        "mil.bd", "edu.my", "net.vn"])
      assert.equal(configRefused({ ...PROD,
        OIDC_ISSUER: `https://${host}` }), true, host);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "db.local.gd:5432/adda?sslmode=verify-full" }), true);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "mil.bd:5432/adda?sslmode=verify-full" }), true);
    for (const host of ["id.local.gd", "id.default-domain.com",
        "id.vandelay.com", "mil.bd"])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: `https://${host}`,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // A registrable domain under a bare ccSLD, clean and
    // lab synthetic stay allowed.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: "https://id.adda-b74-synthetic.mil.bd" })
      .ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
    assert.equal(validateAuthContract({ ADDA_MODE: "lab",
      OIDC_ISSUER: "https://issuer.adda.test",
      OIDC_CLIENT_ID: "client-123",
      OIDC_CLIENT_SECRET: "lab-secret-123456",
      OIDC_REDIRECT_URI:
        "https://app.adda.test/auth/callback" }).ok, true);
  });

test("credentials: platform compounds + generic client ids",
  async () => {
    const bad = [
      "backend-secret-123", "frontend-secret-1",
      "mobile-secret-123", "web-secret-123456",
      "android-secret-12", "ios-secret-123456",
      "desktop-secret-12", "server-secret-123",
      "platform-secret-1", "portal-secret-123",
      "tenant-secret-123", "customer-secret-1",
      "vendor-secret-123", "partner-secret-12",
      "merchant-secret-1", "payment-secret-12",
      "billing-secret-12", "cache-secret-1234",
      "queue-secret-1234", "storage-secret-12",
      "bucket-secret-123", "passphrase-secret",
      "secret-passphrase", "credential-token1",
      "token-credential1", "private-api-key-1",
      "public-api-key-12", "shared-api-key-12",
      "master-api-key-12", "service-api-key-1",
      "client-api-key-12", "app-api-key-12345",
      "web-api-key-12345", "mobile-api-key-12",
      "server-api-key-12", "platform-api-key1",
      "tenant-api-key-12", "2fa-secret-123456",
      "two-factor-secret", "verification-secret",
      "invite-secret-123", "registration-secret",
      "password-reset-secret", "forgot-password-1",
    ];
    for (const secret of bad)
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
    for (const secret of [bad[0], bad[15], bad[21],
        bad[25], bad[37]])
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    for (const id of ["server-client-id", "service-client-id",
        "api-client-id", "native-client-id",
        "desktop-client-id", "spa-client-id",
        "frontend-client-id", "backend-client-id",
        "zitadel-client-id", "logto-client-id",
        "openid-client-id", "main-client-id",
        "adda-web-client-id", "adda-android-client-id",
        "android-client-1", "ios-client-1",
        "flutter-client-1", "react-client-1",
        "oauth2-client-1", "confidential-client-1",
        "logto-client-1", "openid-client-1"]) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_ID: id }).ok, false, id);
    }
    for (const id of ["server-client-id", "android-client-1"])
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_ID: id }), true, id);
    // DB password and provider subsets inherit.
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:backend-secret-123@" +
        "db.adda-b74-synthetic.com:5432/adda" +
        "?sslmode=verify-full" }), true);
    for (const secret of [bad[0], bad[25]])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: secret });
    await providerRefused({ ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "server-client-id",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // Generated value merely containing a compound head,
    // and the clean fixture, still pass.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        "backend-secret-value-xk9m42" }).ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
  });

test("credentials: truncated/prefixed/encoded/public derivations",
  async () => {
    const bad = [
      digest("sha256", "password").slice(0, 24),
      digest("sha256", "password").slice(0, 20),
      digest("sha256", "password").slice(-24),
      digest("sha256", "password").slice(8, 40),
      digest("sha256", "password").slice(24, 56),
      "sha256|" + digest("sha256", "password"),
      "sha256/" + digest("sha256", "password"),
      "sha256." + digest("sha256", "password"),
      "sha256#" + digest("sha256", "password"),
      "[sha256]" + digest("sha256", "password"),
      "sha256--" + digest("sha256", "password"),
      base32("password123456").toLowerCase(),
      base32("password123456") + "===",
      digest("sha256", "pass123"),
      digest("sha256", "abc123"),
      digest("sha256", "abcd1234"),
      digest("sha256", "password-123"),
      digest("sha256", "password_123"),
      digest("sha256", "secret1"),
      digest("sha256", "admin1"),
      digest("sha256", "welcome1"),
      digest("sha256", "password\r\n"),
      digest("sha256", "http://id.adda-b74-synthetic.com"),
      digest("sha256",
        "http://id.adda-b74-synthetic.com/callback"),
      digest("sha256", "id.adda-b74-synthetic.com:8443"),
      digest("sha256",
        "id.adda-b74-synthetic.com/auth/callback"),
      digest("sha256",
        "https://app.adda-b74-synthetic.com/auth/callback"),
      digest("sha256", "clientId=adda-android"),
      digest("sha256", "secret=adda-android"),
      digest("sha256", "auth:adda-android"),
      digest("sha256", "orbit:adda-android"),
      digest("sha256", "prod:adda-android"),
      "comaddab74syntheticapp12345678",
      digest("sha256", "id.adda-b74-synthetic.com")
        .slice(0, 24),
    ];
    for (const secret of bad)
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
    for (const secret of [bad[0], bad[5], bad[11], bad[13],
        bad[22], bad[32]])
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    for (const secret of [bad[0], bad[11], bad[22]])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: secret });
    // A digest of an unrelated random value and the
    // clean fixture still pass; error text never echoes
    // the credential.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        digest("sha256", "kX9$mQ2!vR8#zL5&pW7") }).ok, true);
    assert.equal(configRefused(PROD), false);
    try {
      loadConfig({ ...PROD, OIDC_CLIENT_SECRET: bad[0] });
      assert.fail("expected refusal");
    } catch (e) {
      assert.ok(!e.message.includes(bad[0]));
    }
  });

test("wiring: IdP/flags/loopback-value/allowlist + op prototype",
  async () => {
    // Bogus/lab ADDA_IDP, malformed or config-refused
    // ADDA_FLAGS opt-ins, a non-"1" loopback-flag value
    // and a duplicate allowlist entry: config refuses
    // these at build; the contract (and the ceremony
    // status built on it) must not report configured.
    for (const env of [
        { ...REAL, ADDA_IDP: "bogus" },
        { ...REAL, ADDA_FLAGS: "bogus:on" },
        { ...REAL, ADDA_FLAGS: "a05:on" },
        { ...REAL, ADDA_MODE: "production",
          ADDA_FLAGS: "oidc_ceremony:on" },
        { ...REAL, ADDA_FLAGS: "core:on" },
        { ...REAL, ADDA_FLAGS: "b01:on" },
        { ...REAL, ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "true" },
        { ...REAL, ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "yes" },
        { ...REAL, ADDA_REGISTRATION: "allowlist",
          ADDA_REGISTRATION_ALLOWLIST:
            "maya@adda-b74-synthetic.com," +
            "maya@adda-b74-synthetic.com" }]) {
      assert.equal(validateAuthContract(env).ok, false);
      assert.equal(createAuthCeremony(null, { env })
        .status().configured, false);
    }
    assert.equal(validateAuthContract({ ADDA_MODE: "lab",
      ADDA_IDP: "zitadel",
      OIDC_ISSUER: "https://issuer.adda.test",
      OIDC_CLIENT_ID: "client-123",
      OIDC_CLIENT_SECRET: "lab-secret-123456",
      OIDC_REDIRECT_URI:
        "https://app.adda.test/auth/callback" }).ok, false);
    // Config parity for the loopback value / duplicates
    // (IdP/flags already refused there).
    assert.equal(configRefused({ ...PROD,
      ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "true" }), true);
    assert.equal(configRefused({ ...PROD,
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST:
        "a@adda-b74-synthetic.com,a@adda-b74-synthetic.com" }),
      true);
    // Provider refuses bogus/lab IdP and the loopback
    // value pre-discovery, like config/auth.
    await providerRefused({ ADDA_MODE: "production",
      ADDA_IDP: "bogus",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    await providerRefused({ ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET,
      ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "true" });
    // An enrollment op carrying properties on its
    // prototype is not the exact-shape op enrollment
    // returns; provider failure, clean retry works.
    let dirty = true;
    const cer = createAuthCeremony(null, {
      env: {}, fixture: true, fixtureSample: "Maya",
      retryCooldownMs: 0,
      loadEnrollment: async () => {
        function begin() { return { url: "clean" }; }
        if (dirty) begin.prototype.admin = true;
        return { begin };
      } });
    await assert.rejects(
      cer.begin("https://client.invalid/cb"),
      code("auth_unavailable"));
    dirty = false;
    assert.equal((await cer.begin(
      "https://client.invalid/cb")).url, "clean");
    // Clean wiring still works everywhere, incl. a
    // named IdP, flags off and a distinct allowlist.
    assert.equal(validateAuthContract({ ...REAL,
      ADDA_IDP: "zitadel", ADDA_FLAGS: "oidc_ceremony:off",
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST:
        "maya@adda-b74-synthetic.com," +
        "rafi@adda-b74-synthetic.com" }).ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
    const p = await provider(true, { ADDA_MODE: "lab" }, {});
    assert.ok((await p.begin(
      "https://client.invalid/cb", "Maya")).url);
  });

test("adapter: encrypt/decrypt encoded echoes", async () => {
  const encoders = [
    (s) => base32(s).toLowerCase(),
    (s) => rot13(s),
    (s) => atbash(s),
    (s) => Buffer.from([...s].reverse().join(""))
      .toString("hex"),
    (s) => Buffer.from(Buffer.from(s).toString("base64url"))
      .toString("base64url"),
    (s) => base32(base32(s)),
    (s) => Buffer.from(rot13(s)).toString("base64url"),
  ];
  for (const encode of encoders) {
    const a = adapter({ encrypt: async ({ epoch,
        plaintext }) => ({ epoch,
          ciphertext: encode(plaintext) }) });
    await a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(a.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hellosecretworld" }),
      code("unavailable"));
  }
  // Merely-encoded ciphertext is not plaintext either.
  for (const encode of [...encoders,
      (s) => Buffer.from([...s].reverse().join(""))
        .toString("base64url"),
      (s) => [...Buffer.from(s).toString("hex")]
        .reverse().join(""),
      (s) => Buffer.from(s).toString("hex").toUpperCase()]) {
    const a = adapter({ decrypt: async ({ ciphertext }) =>
      ({ plaintext: encode(ciphertext) }) });
    await a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(a.decrypt({ roomId: uuid(1),
      deviceId: uuid(2), epoch: 0,
      ciphertext: blob("ciphertext-bytes") }),
      code("unavailable"));
  }
  // Clean encrypt/decrypt still work.
  const d = adapter();
  await d.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) });
  assert.ok((await d.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi" })).ciphertext);
  assert.equal((await d.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0,
    ciphertext: blob("ct") })).plaintext, "hello");
});

test("adapter: method prototype + identity exact shape",
  async () => {
    // Benign or key-material properties on a method's
    // prototype are exact-shape refusals, not silently
    // ignored; the adapter stays disabled.
    for (const key of ["admin", "privateKey", "secretKey",
        "keyShare", "epochSecret"]) {
      function method({ epoch }) {
        return { epoch, ciphertext: blob("ct") };
      }
      method.prototype[key] = "secret";
      assert.equal(adapter({ encrypt: method })
        .status().enabled, false, key);
    }
    // A library identity name that is itself a
    // key-material field name is not a reviewed-library
    // identity to report in status().
    for (const name of ["privateKey", "secret-key",
        "keyMaterial", "exporterSecret", "plaintext"])
      assert.equal(mlsGroupLifecycle({ enabled: true,
        library: { ...fakeLibrary(), name } })
        .status().enabled, false, name);
    // A plain function method (empty prototype beyond
    // its constructor) and the clean library still pass.
    function cleanMethod({ epoch }) {
      return { epoch, ciphertext: blob("ct") };
    }
    assert.equal(adapter({ encrypt: cleanMethod })
      .status().enabled, true);
    assert.equal(adapter().status().enabled, true);
    const d = adapter();
    await d.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    assert.ok((await d.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
  });
