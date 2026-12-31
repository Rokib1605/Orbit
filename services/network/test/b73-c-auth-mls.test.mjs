// B73-C: auth/MLS residual hardening beyond B72.
// - Wildcard-DNS/dynamic-DNS suffixes (nip/sslip/xip,
//   lvh/localtest/traefik, dyn/dnsdynamic/now-dns,
//   router DDNS), bare ccSLDs (co.bd, org.np, or.id,
//   ...), squashed/hyphenated template labels
//   (yourdomainname, companywebsite, namehere,
//   photo-here, staging-site, company-site) and more
//   example-company registrable labels passed as real
//   hosts in every copy (config incl. DB arm / auth /
//   provider).
// - Generic credential compounds with gateway/proxy/
//   oauth2/public heads, credential tails on the B72-C
//   heads, secret/token/password/credential/key
//   doubles, service-account/internal-api keys, and
//   generic client ids (android/ios/flutter/react/
//   confidential/oauth2-client, numbered generic
//   clients, pure-digit ids) passed.
// - Template/public derivations in 56-char, tail and
//   middle truncated digest form, hashes of
//   password!/space-padded/pass-word forms,
//   sha256-/sha256_ prefixed digests, plain base32/
//   rot13 template encodings, and Caesar-shifted
//   host/client squashes passed.
// - validateAuthContract/ceremony ignored a bogus
//   ADDA_REGISTRATION, an empty allowlist, an
//   unbounded allowlist and the lab-only loopback-HTTP
//   flag in deployed mode (config/enrollment parity);
//   provider likewise accepted the loopback flag
//   deployed; an enrollment op carrying extra
//   properties was cached as usable.
// - Adapter decrypt accepted merely-encoded ciphertext
//   as plaintext (the B72-C encrypt echo, reverse
//   direction), encrypt accepted base32/base64-of-
//   reversed/reversed-hex/uppercase-hex plaintext
//   echoes, and a commit/Welcome equal to an added
//   device's key package was accepted.
// - Remaining key-material stems (keyShare, preshared,
//   initializationVector, binder, finished, kek/dek/
//   cek, randomness/drbg/csprng, treeKem/ratchetTree,
//   authTag/macTag, keyExchange/dhShare/kemShare)
//   crossed on list/function properties; benign extra
//   properties on caller/library lists (welcomes.admin,
//   roster.admin, keyPackages.admin) and on library
//   methods were silently ignored instead of exact-
//   shape refused.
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
const digest = (algo, s, enc = "hex") =>
  createHash(algo).update(s).digest(enc);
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
const caesar = (x, n) => x.replace(/[a-z]/g, (c) =>
  String.fromCharCode(97 + (c.charCodeAt(0) - 97 + n) % 26));
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b73-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b73-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b73-synthetic.com",
};
const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
    "db.adda-b73-synthetic.com:5432/adda?sslmode=verify-full",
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

test("hosts: wildcard/dynamic + bare ccSLD + template mirror",
  async () => {
    const hosts = ["id.nip.io", "id.sslip.io", "id.xip.io",
      "id.lvh.me", "id.localtest.me", "id.traefik.me",
      "id.localhost.direct", "id.telebit.cloud",
      "id.dyn.com", "id.dnsdynamic.org", "id.now-dns.com",
      "id.ddns.org", "id.dlinkddns.com",
      "id.tplinkdns.com", "id.asuscomm.com",
      "id.synology.me", "id.myqnapcloud.com",
      "id.fritz.net", "id.localcan.dev", "id.cpolar.io",
      "id.cpolar.top", "id.natappfree.cc",
      "id.name-goes-here.com", "id.tbd.com",
      "id.none.com", "id.undefined.com",
      "id.yourdomainname.com", "id.yourwebsitename.com",
      "id.insertname.com", "id.companywebsite.com",
      "id.businesswebsite.com", "id.samplewebsite.com",
      "id.demowebsite.com", "id.testwebsite.com",
      "id.placeholdertext.com", "id.wayne-enterprises.com",
      "id.stark-industries.com", "id.cyberdyne.com",
      "id.hooli.com", "id.pied-piper.com",
      "id.umbrella.com", "id.northwind-traders.com",
      "id.a-company.com", "id.company-site.com",
      "id.business-site.com", "id.website-name.com",
      "id.site-name.com", "id.domain-name-here.com",
      "id.put-name-here.com", "id.type-domain.com",
      "id.add-domain.com", "id.new-domain.com",
      "id.temporary-domain.com", "id.staging-site.com",
      "id.dev-site.com", "id.mock-site.com",
      "id.stub-site.com", "id.sandbox-site.com",
      "id.changeme-site.com", "id.lorem-site.com",
      "id.foo-site.com", "id.xxx-site.com",
      "id.yournamehere.com", "id.namehere.com",
      "id.companyhere.com", "id.brandhere.com",
      "id.websitehere.com", "id.domainhere.com",
      "id.apphere.com", "id.logohere.com",
      "id.photo-here.com", "id.logo-here.com",
      "id.text-here.com", "id.content-here.com",
      "id.image-here.com"];
    for (const host of hosts) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
      assert.equal(configRefused({ ...PROD,
        OIDC_ISSUER: `https://${host}` }), true, host);
    }
    // Bare ccSLDs: no registrable domain to own as
    // written (a subdomain of one stays a real domain).
    for (const host of ["co.bd", "org.np", "net.np",
        "org.lk", "org.my", "net.my", "org.th", "org.vn",
        "org.ph", "net.ph", "or.id", "web.id", "my.id",
        "biz.id", "sch.id", "ac.id", "go.id", "mil.id",
        "desa.id", "ponpes.id"]) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
      assert.equal(configRefused({ ...PROD,
        OIDC_ISSUER: `https://${host}` }), true, host);
    }
    // Redirect/App-Link pin, DB host, provider subset.
    for (const host of ["app.nip.io", "app.company-site.com",
        "app.umbrella.com"])
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_REDIRECT_URI: `https://${host}/auth/callback`,
        ADDA_APP_LINK_HOST: host }).ok, false, host);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "db.nip.io:5432/adda?sslmode=verify-full" }), true);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-42@" +
        "co.bd:5432/adda?sslmode=verify-full" }), true);
    for (const host of ["id.nip.io", "id.dyn.com",
        "id.company-site.com", "id.umbrella.com", "co.bd"])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: `https://${host}`,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // Longer label merely containing a tunnel word, a
    // registrable domain under a bare ccSLD, clean and
    // lab synthetic stay allowed.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: "https://id.nipio.com" }).ok, true);
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: "https://id.adda-b73-synthetic.co.bd" })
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

test("credentials: wider compounds + generic client ids mirror",
  async () => {
    const bad = [
      "gateway-secret-123", "proxy-secret-1234",
      "internal-api-key-1", "service-account-key",
      "oauth2-secret-123", "refresh-credential",
      "sso-credential-123", "identity-credential",
      "idp-credential-123", "oauth-credential-1",
      "openid-credential", "cookie-credential-1",
      "webhook-credential", "csrf-credential-12",
      "secret-token-12345", "token-secret-12345",
      "password-token-123", "credential-secret-1",
      "secret-credential-1", "key-secret-1234567",
      "secret-key-1234567", "public-key-1234567",
      "gateway-key-123456",
    ];
    for (const secret of bad) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    }
    for (const id of ["android-client", "ios-client",
        "flutter-client", "react-client",
        "confidential-client", "oauth2-client",
        "client-id-123", "app1", "clienta",
        "adda-web-client", "adda-mobile-client",
        "adda-android-client", "android-client-id",
        "ios-client-id", "public-client-id",
        "confidential-client-id", "oauth2-client-id",
        "1234567", "00000001", "app-client-1",
        "web-client-1", "mobile-client-1",
        "oidc-client-1", "oauth-client-1", "sso-client-1",
        "auth-client-1", "login-client-1",
        "identity-client-1", "idp-client-1",
        "client-app-1", "client-web-1", "adda-client-1",
        "main-client-1", "primary-client-1",
        "default-client-1", "prod-client-1",
        "production-client-1", "staging-client-1",
        "dev-client-1", "service-client-1", "api-client-1",
        "server-client-1", "native-client-1",
        "desktop-client-1", "spa-client-1",
        "webapp-client-1", "frontend-client-1",
        "backend-client-1", "zitadel-client-1",
        "public-client-1"]) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_ID: id }).ok, false, id);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_ID: id }), true, id);
    }
    // DB password and provider subsets inherit.
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:gateway-secret-123@" +
        "db.adda-b73-synthetic.com:5432/adda" +
        "?sslmode=verify-full" }), true);
    for (const secret of [bad[0], bad[5], bad[14]])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: secret });
    await providerRefused({ ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "android-client",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // Generated value merely containing a compound head,
    // and the clean/lab fixtures, still pass.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        "gateway-secret-value-xk9m42" }).ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
  });

test("credentials: truncated/prefixed/encoded/caesar derivations",
  async () => {
    const bad = [
      digest("sha256", "password").slice(0, 56),
      digest("sha256", "password").slice(-32),
      digest("sha256", "password").slice(16, 48),
      digest("sha256", "password!"),
      digest("sha256", " password"),
      digest("sha256", "pass-word"),
      digest("sha256", "password123!"),
      "sha256-" + digest("sha256", "password"),
      "sha256_" + digest("sha256", "password"),
      base32("password123456"),
      rot13("password123456"),
      base32("secret12345678"),
      rot13("secret12345678"),
      caesar("idaddab73syntheticcom", 1),
      caesar("addaandroid", 1) + "12345678",
      caesar("appaddab73syntheticcom", 25),
    ];
    for (const secret of bad) {
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    }
    for (const secret of [bad[0], bad[7], bad[9], bad[13]])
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

test("wiring: registration/allowlist/loopback + op shape",
  async () => {
    // Bogus registration / empty or unbounded allowlist
    // / deployed loopback-HTTP flag: config and
    // enrollment refuse these; the contract (and the
    // ceremony status built on it) must not report
    // configured.
    const hugeAllowlist = Array.from({ length: 300 },
      (_, i) => `user${i}@adda-b73-synthetic.com`).join(",");
    for (const env of [
        { ...REAL, ADDA_REGISTRATION: "bogus" },
        { ...REAL, ADDA_REGISTRATION: "allowlist" },
        { ...REAL, ADDA_REGISTRATION: "allowlist",
          ADDA_REGISTRATION_ALLOWLIST: " , ," },
        { ...REAL, ADDA_REGISTRATION: "allowlist",
          ADDA_REGISTRATION_ALLOWLIST: hugeAllowlist },
        { ...REAL, ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1" }]) {
      assert.equal(validateAuthContract(env).ok, false);
      assert.equal(createAuthCeremony(null, { env })
        .status().configured, false);
    }
    assert.equal(configRefused({ ...PROD,
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST: hugeAllowlist }), true);
    assert.equal(configRefused({ ...PROD,
      ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1" }), true);
    // Provider refuses the deployed loopback flag
    // pre-discovery, like config/auth.
    await providerRefused({ ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET,
      ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1" });
    // An enrollment op carrying extra properties is not
    // the exact-shape op enrollment returns; it is a
    // provider failure (cooldown 0, clean retry works).
    let dirty = true;
    const cer = createAuthCeremony(null, {
      env: {}, fixture: true, fixtureSample: "Maya",
      retryCooldownMs: 0,
      loadEnrollment: async () => {
        const begin = async () => ({ url: "clean" });
        if (dirty) begin.admin = true;
        return { begin };
      } });
    await assert.rejects(
      cer.begin("https://client.invalid/cb"),
      code("auth_unavailable"));
    dirty = false;
    assert.equal((await cer.begin(
      "https://client.invalid/cb")).url, "clean");
    // Clean wiring still works everywhere, incl. a
    // bounded allowlist and the lab loopback seam shape
    // (contract only; no discovery here).
    assert.equal(validateAuthContract({ ...REAL,
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST:
        "maya@adda-b73-synthetic.com" }).ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
    const p = await provider(true, { ADDA_MODE: "lab" }, {});
    assert.ok((await p.begin(
      "https://client.invalid/cb", "Maya")).url);
  });

test("adapter: decrypt echo + encrypt echo + package duplicates",
  async () => {
    // Merely-encoded ciphertext is not plaintext.
    for (const encode of [
        (s) => s,
        (s) => Buffer.from(s).toString("base64url"),
        (s) => Buffer.from(s).toString("hex"),
        (s) => [...s].reverse().join(""),
        (s) => base32(s)]) {
      const a = adapter({ decrypt: async (
          { ciphertext }) => ({
            plaintext: encode(ciphertext) }) });
      await a.createGroup({ roomId: uuid(1),
        creatorDeviceId: uuid(2) });
      await assert.rejects(a.decrypt({ roomId: uuid(1),
        deviceId: uuid(2), epoch: 0,
        ciphertext: blob("ciphertext-bytes") }),
        code("unavailable"));
    }
    // More merely-encoded plaintext is not ciphertext.
    for (const encode of [
        (s) => base32(s),
        (s) => Buffer.from([...s].reverse().join(""))
          .toString("base64url"),
        (s) => [...Buffer.from(s).toString("hex")]
          .reverse().join(""),
        (s) => Buffer.from(s).toString("hex")
          .toUpperCase()]) {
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
    // A commit or Welcome equal to an added device's
    // key package is not a fresh commit/Welcome:
    // refused, epoch/roster unchanged, clean retry then
    // succeeds.
    let dupCommit = true;
    const b = adapter({ addMembers: async (
        { epoch, deviceIds }) => ({
          epoch: epoch + 1,
          commit: dupCommit ? blob("pkg-3")
            : blob("commit-add"),
          welcomes: deviceIds.map((d) => ({
            deviceId: d, welcome: blob("welcome-" + d) })) }) });
    await b.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(b.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3)],
      keyPackages: [{ deviceId: uuid(3),
        package: blob("pkg-3") }] }),
      code("unavailable"));
    assert.equal(b.state(uuid(1)).epoch, 0);
    dupCommit = false;
    assert.equal((await b.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3)],
      keyPackages: [{ deviceId: uuid(3),
        package: blob("pkg-3") }] })).epoch, 1);
    const c = adapter({ addMembers: async (
        { epoch, deviceIds }) => ({
          epoch: epoch + 1, commit: blob("commit-add"),
          welcomes: deviceIds.map((d) => ({
            deviceId: d, welcome: blob("pkg-3") })) }) });
    await c.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(c.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3)],
      keyPackages: [{ deviceId: uuid(3),
        package: blob("pkg-3") }] }),
      code("unavailable"));
    assert.equal(c.state(uuid(1)).epoch, 0);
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

test("adapter: remaining key stems + list/method exact shape",
  async () => {
    for (const key of ["keyShare", "keyShares",
        "shareKey", "preshared", "initializationVector",
        "binder", "finished", "kek", "dek", "cek",
        "randomness", "drbg", "csprng", "treeKem",
        "ratchetTree", "authTag", "macTag",
        "keyExchange", "dhShare", "kemShare"]) {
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
      assert.equal(adapter({ encrypt: method })
        .status().enabled, false, key);
    }
    // Benign extra properties on lists/methods are
    // exact-shape refusals, not silently ignored.
    const a = adapter({ createGroup: async (
        { memberDeviceIds }) => {
        const welcomes = memberDeviceIds.map((d) => ({
          deviceId: d, welcome: blob("welcome-" + d) }));
        welcomes.admin = true;
        return { epoch: 0, commit: blob("commit0"),
          welcomes };
      } });
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
      code("unavailable"));
    const members = [uuid(3)]; members.admin = true;
    await assert.rejects(adapter().createGroup({
      roomId: uuid(1), creatorDeviceId: uuid(2),
      memberDeviceIds: members }), code("invalid_request"));
    const c = adapter({ processWelcome: async (
        { deviceId }) => {
        const roster = [deviceId, uuid(9)];
        roster.admin = true;
        return { epoch: 3, roster };
      } });
    await assert.rejects(c.processWelcome({
      roomId: uuid(1), deviceId: uuid(2),
      welcome: blob("welcome") }), code("unavailable"));
    const d = adapter();
    await d.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    const pkgs = [{ deviceId: uuid(3),
      package: blob("pkg-3") }];
    pkgs.admin = true;
    await assert.rejects(d.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3)], keyPackages: pkgs }),
      code("invalid_request"));
    assert.equal(d.state(uuid(1)).epoch, 0);
    const method = async ({ epoch }) =>
      ({ epoch, ciphertext: blob("ct") });
    method.admin = true;
    assert.equal(adapter({ encrypt: method })
      .status().enabled, false);
    // Clean wiring still passes.
    assert.equal(adapter().status().enabled, true);
    assert.ok((await d.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
  });
