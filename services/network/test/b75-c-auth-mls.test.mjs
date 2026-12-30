// B75-C: auth/MLS residual hardening beyond B74.
// - FreeDNS/dynamic-DNS suffixes (strangled.net,
//   ignorelist.com, casacam.net, twilightparadox.com,
//   dnsdynamic.com, homedns.org, servebeer/bbs/http/
//   pics/quake, dnsdojo.com, minidns.net), fictional
//   registrable labels (daily-planet, planet-express,
//   momcorp, buy-n-large, skynet, aperture-science,
//   shinra, parasol, blue-sun, yutani, encom, abstergo,
//   blume, dedsec, nerv, seele, section-9) and more
//   bare ccSLDs (com.th, net/org/edu.la, com/net.bn,
//   com.tl/mo/nz/za/ke/ae/om/jo/lb/cl, net/org.hk/tw/
//   cn/tr/ru/ua/pl/cz/gr/pt/es/it/fr/de/br/ar/co/pe/cl/
//   ve, or/ac.kr, com/or/ac/ne.jp, ac.il, org.mx)
//   passed as real hosts in every copy (config incl.
//   DB arm / auth / provider).
// - Decryption/superuser/service/default/initial/
//   license/product/serial/email/mail/sms/push/
//   notification/analytics/monitoring/logging/ci/cd/
//   common/general/secondary/external/open/actual/
//   true/official/development generic compounds (incl.
//   attached-digit forms) and our/the-client-id,
//   adda-<head>-client-id, adda-client-id-<n> generic
//   client ids passed.
// - Template/public derivations in 16/28-char and
//   tail-20/28 truncated digest form, algo prefixes
//   with ~ + % ( ) < > :: separators and sha_256 form,
//   hashes of password12345/password123456/default123/
//   qwerty123456, hashes of issuer=/host=/domain=/
//   app=adda labelled publics, host/client pair,
//   bare-host well-known/realms paths, //host, host/
//   and https://UPPER-HOST forms, and the hyphen-part-
//   reversed host squash passed.
// - Provider ignored a bogus ADDA_MODE, a bogus
//   ADDA_REGISTRATION, a malformed or config-refused
//   ADDA_FLAGS and a case-duplicate/empty-entry
//   allowlist pre-discovery (reached discovery instead
//   of missing_config); auth/config likewise accepted
//   a case-insensitive duplicate allowlist entry and
//   an empty allowlist entry; an enrollment op whose
//   prototype was replaced by a constructor-less empty
//   object was cached as usable.
// - Adapter encrypt/decrypt accepted base32hex (both
//   cases), any-Caesar-shift, hex-of-base64url,
//   base64url-of-hex, UTF-16LE hex/base64url and
//   single-byte-XOR base64url plaintext/ciphertext
//   echoes (decrypt also JSON-quoted, spaced and
//   labelled echoes).
// - A commit/Welcome that is merely an encoding of
//   the room/device id was accepted as a fresh
//   commit/Welcome, and a library method whose
//   prototype was replaced by a constructor-less
//   empty object minted a ready adapter.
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
const digest = (s) =>
  createHash("sha256").update(s).digest("hex");
const base32 = (x, alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") => {
  let bits = 0, val = 0, out = "";
  for (const b of Buffer.from(x)) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) {
      out += alphabet[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += alphabet[(val << (5 - bits)) & 31];
  return out;
};
const base32hex = (x) =>
  base32(x, "0123456789ABCDEFGHIJKLMNOPQRSTUV");
const caesar = (x, n) => x.replace(/[a-z]/gi, (c) => {
  const b = c <= "Z" ? 65 : 97;
  return String.fromCharCode(
    b + (c.charCodeAt(0) - b + n) % 26);
});
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b75-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "kX9$mQ2!vR8#zL5&pW7@nB4",
  OIDC_REDIRECT_URI:
    "https://app.adda-b75-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b75-synthetic.com",
};
const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
    "db.adda-b75-synthetic.com:5432/adda?sslmode=verify-full",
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

test("hosts: freedns/dynamic + fictional + ccSLD mirror",
  async () => {
    const hosts = ["id.strangled.net", "id.ignorelist.com",
      "id.casacam.net", "id.twilightparadox.com",
      "id.dnsdynamic.com", "id.homedns.org",
      "id.servebeer.com", "id.servebbs.com",
      "id.servehttp.com", "id.servepics.com",
      "id.servequake.com", "id.dnsdojo.com",
      "id.minidns.net", "id.daily-planet.com",
      "id.planet-express.com", "id.momcorp.com",
      "id.buy-n-large.com", "id.skynet.com",
      "id.aperture-science.com", "id.shinra.com",
      "id.parasol.com", "id.blue-sun.com",
      "id.yutani.com", "id.encom.com", "id.abstergo.com",
      "id.blume.com", "id.dedsec.com", "id.nerv.com",
      "id.seele.com", "id.section-9.com"];
    for (const host of hosts)
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
    for (const host of ["com.th", "net.la", "org.la",
        "edu.la", "com.bn", "net.bn", "com.tl", "com.mo",
        "net.hk", "org.hk", "net.tw", "org.tw", "net.cn",
        "org.cn", "ac.cn", "com.kr", "or.kr", "ac.kr",
        "com.jp", "or.jp", "ac.jp", "ne.jp", "com.nz",
        "com.za", "com.ke", "com.ae", "net.ae", "com.om",
        "com.jo", "com.lb", "ac.il", "net.tr", "org.tr",
        "net.ru", "org.ru", "net.ua", "org.ua", "net.pl",
        "org.pl", "net.cz", "org.cz", "com.gr", "net.gr",
        "org.gr", "com.pt", "net.pt", "org.pt", "com.es",
        "net.es", "org.es", "com.it", "net.it", "org.it",
        "com.fr", "net.fr", "org.fr", "com.de", "net.de",
        "org.de", "net.br", "org.br", "org.mx", "net.ar",
        "org.ar", "net.co", "org.co", "net.pe", "org.pe",
        "com.cl", "net.cl", "org.cl", "net.ve", "org.ve"])
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_ISSUER: `https://${host}` }).ok, false, host);
    // Config (incl. DB arm) and provider subsets inherit.
    for (const host of ["id.strangled.net",
        "id.dnsdynamic.com", "id.daily-planet.com",
        "id.skynet.com", "com.th", "net.la", "com.jp",
        "net.de"])
      assert.equal(configRefused({ ...PROD,
        OIDC_ISSUER: `https://${host}` }), true, host);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
        "db.strangled.net:5432/adda?sslmode=verify-full" }),
      true);
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:kX9-realistic-db-value-42@" +
        "com.th:5432/adda?sslmode=verify-full" }), true);
    for (const host of ["id.strangled.net",
        "id.daily-planet.com", "com.th"])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: `https://${host}`,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // A registrable domain under a bare ccSLD, clean and
    // lab synthetic stay allowed.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: "https://id.adda-b75-synthetic.com.th" })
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

test("credentials: service compounds + generic client ids",
  async () => {
    const bad = [
      "decryption-key-123", "superuser-password",
      "service-password1", "default-password1",
      "initial-password1", "license-key-12345",
      "product-key-12345", "serial-key-123456",
      "email-password-12", "mail-password-123",
      "sms-secret-123456", "push-secret-12345",
      "notification-secret", "analytics-secret1",
      "monitoring-secret", "logging-secret-12",
      "ci-secret-1234567", "cd-secret-1234567",
      "common-secret-123", "general-secret-12",
      "secondary-secret1", "external-secret-1",
      "open-secret-12345", "actual-secret-123",
      "true-secret-12345", "official-secret-1",
      "development-secret",
    ];
    for (const secret of bad)
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
    for (const secret of [bad[0], bad[5], bad[10],
        bad[16], bad[26]])
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    for (const id of ["our-client-id", "the-client-id",
        "adda-client-id-1", "adda-oidc-client-id",
        "adda-oauth-client-id", "adda-sso-client-id",
        "adda-auth-client-id", "adda-login-client-id",
        "adda-identity-client-id", "adda-idp-client-id",
        "adda-main-client-id", "adda-prod-client-id",
        "adda-production-client-id", "adda-live-client-id",
        "adda-official-client-id", "adda-real-client-id"])
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_ID: id }).ok, false, id);
    for (const id of ["our-client-id",
        "adda-oidc-client-id"])
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_ID: id }), true, id);
    // DB password and provider subsets inherit.
    assert.equal(configRefused({ ...PROD,
      DATABASE_URL: "postgres://adda:decryption-key-123@" +
        "db.adda-b75-synthetic.com:5432/adda" +
        "?sslmode=verify-full" }), true);
    for (const secret of [bad[0], bad[10]])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: secret });
    await providerRefused({ ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "adda-oidc-client-id",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET });
    // Generated value merely containing a compound head,
    // and the clean fixture, still pass.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        "decryption-key-value-xk9m42" }).ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
  });

test("credentials: truncated/prefixed/labelled derivations",
  async () => {
    const host = "id.adda-b75-synthetic.com";
    const bad = [
      digest("password").slice(0, 16),
      digest("password").slice(0, 28),
      digest("password").slice(-20),
      digest("password").slice(-28),
      digest(host).slice(0, 16),
      digest(host).slice(-20),
      "sha256~" + digest("password"),
      "sha256+" + digest("password"),
      "sha256%" + digest("password"),
      "(sha256)" + digest("password"),
      "<sha256>" + digest("password"),
      "sha256::" + digest("password"),
      "sha_256:" + digest("password"),
      digest("password12345"),
      digest("password123456"),
      digest("default123"),
      digest("qwerty123456"),
      digest(`issuer=${host}`),
      digest(`host=${host}`),
      digest(`domain=${host}`),
      digest("app=adda"),
      digest(`${host}/adda-android`),
      digest(`${host}/.well-known/openid-configuration`),
      digest(`https://${host}/realms/adda`),
      digest(`//${host}`),
      digest(`${host}/`),
      digest(`https://${host.toUpperCase()}`),
      "com_synthetic_b75_adda_id_xk9",
    ];
    for (const secret of bad)
      assert.equal(validateAuthContract({ ...REAL,
        OIDC_CLIENT_SECRET: secret }).ok, false, secret);
    for (const secret of [bad[0], bad[6], bad[13],
        bad[17], bad[27]])
      assert.equal(configRefused({ ...PROD,
        OIDC_CLIENT_SECRET: secret }), true, secret);
    for (const secret of [bad[0], bad[13], bad[17]])
      await providerRefused({ ADDA_MODE: "production",
        OIDC_ISSUER: REAL.OIDC_ISSUER,
        OIDC_CLIENT_ID: "adda-android",
        OIDC_CLIENT_SECRET: secret });
    // A digest of an unrelated random value and the
    // clean fixture still pass; error text never echoes
    // the credential.
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET:
        digest("kX9$mQ2!vR8#zL5&pW7") }).ok, true);
    assert.equal(configRefused(PROD), false);
    try {
      loadConfig({ ...PROD, OIDC_CLIENT_SECRET: bad[0] });
      assert.fail("expected refusal");
    } catch (e) {
      assert.ok(!e.message.includes(bad[0]));
    }
  });

test("wiring: provider mode/registration/flags/allowlist",
  async () => {
    // Provider reached discovery for env config/auth
    // refuse at build; it must refuse missing_config
    // pre-discovery like config/auth.
    const base = { ADDA_MODE: "production",
      OIDC_ISSUER: REAL.OIDC_ISSUER,
      OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: REAL.OIDC_CLIENT_SECRET };
    await providerRefused({ ...base, ADDA_MODE: "bogus" });
    await providerRefused({ ...base,
      ADDA_REGISTRATION: "bogus" });
    await providerRefused({ ...base, ADDA_FLAGS: "bogus:on" });
    await providerRefused({ ...base, ADDA_FLAGS: "a05:on" });
    await providerRefused({ ...base,
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST:
        "Maya@adda-b75-synthetic.com," +
        "maya@adda-b75-synthetic.com" });
    await providerRefused({ ...base,
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST:
        "maya@adda-b75-synthetic.com," });
    // Auth/config parity: case-insensitive duplicate and
    // empty allowlist entries are ambiguous wiring.
    for (const allowlist of [
        "Maya@adda-b75-synthetic.com," +
          "maya@adda-b75-synthetic.com",
        "maya@adda-b75-synthetic.com,",
        ",maya@adda-b75-synthetic.com",
        "maya@adda-b75-synthetic.com,," +
          "rafi@adda-b75-synthetic.com"]) {
      assert.equal(validateAuthContract({ ...REAL,
        ADDA_REGISTRATION: "allowlist",
        ADDA_REGISTRATION_ALLOWLIST: allowlist }).ok, false,
        allowlist);
      assert.equal(configRefused({ ...PROD,
        ADDA_REGISTRATION: "allowlist",
        ADDA_REGISTRATION_ALLOWLIST: allowlist }), true,
        allowlist);
    }
    // An enrollment op whose prototype was replaced by
    // a constructor-less empty object is not the
    // exact-shape op enrollment returns.
    let dirty = true;
    const cer = createAuthCeremony(null, {
      env: {}, fixture: true, fixtureSample: "Maya",
      retryCooldownMs: 0,
      loadEnrollment: async () => {
        function begin() { return { url: "clean" }; }
        if (dirty) begin.prototype = {};
        return { begin };
      } });
    await assert.rejects(
      cer.begin("https://client.invalid/cb"),
      code("auth_unavailable"));
    dirty = false;
    assert.equal((await cer.begin(
      "https://client.invalid/cb")).url, "clean");
    // Clean wiring still works everywhere, incl. a
    // distinct allowlist and flags off.
    assert.equal(validateAuthContract({ ...REAL,
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST:
        "maya@adda-b75-synthetic.com," +
        "rafi@adda-b75-synthetic.com" }).ok, true);
    assert.equal(validateAuthContract(REAL).ok, true);
    assert.equal(configRefused(PROD), false);
    const p = await provider(true, { ADDA_MODE: "lab" }, {});
    assert.ok((await p.begin(
      "https://client.invalid/cb", "Maya")).url);
  });

test("adapter: encrypt/decrypt encoded echoes", async () => {
  const xor = (s) => Buffer.from(
    [...Buffer.from(s)].map((b) => b ^ 1))
    .toString("base64url");
  const encoders = [
    (s) => base32hex(s),
    (s) => base32hex(s).toLowerCase(),
    (s) => caesar(s, 1),
    (s) => caesar(s, 25),
    (s) => Buffer.from(blob(s)).toString("hex"),
    (s) => Buffer.from(
      Buffer.from(s).toString("hex")).toString("base64url"),
    (s) => Buffer.from(s, "utf16le").toString("hex"),
    (s) => Buffer.from(s, "utf16le").toString("base64url"),
    xor,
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
      (s) => JSON.stringify(s),
      (s) => [...s].join(" "),
      (s) => "plaintext:" + s]) {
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

test("adapter: commit/welcome id echoes + method prototype",
  async () => {
    // A commit/Welcome that is merely an encoding of
    // the room/device id is not a fresh commit/Welcome.
    const echoCreate = adapter({
      createGroup: async ({ roomId, memberDeviceIds }) =>
        ({ epoch: 0, commit: blob(roomId),
          welcomes: memberDeviceIds.map((d) =>
            ({ deviceId: d, welcome: blob(d) })) }) });
    await assert.rejects(echoCreate.createGroup({
      roomId: uuid(1), creatorDeviceId: uuid(2),
      memberDeviceIds: [uuid(3)] }), code("unavailable"));
    const echoWelcome = adapter({
      createGroup: async ({ memberDeviceIds }) =>
        ({ epoch: 0, commit: blob("commit0"),
          welcomes: memberDeviceIds.map((d) =>
            ({ deviceId: d, welcome: base32(d) })) }) });
    await assert.rejects(echoWelcome.createGroup({
      roomId: uuid(1), creatorDeviceId: uuid(2),
      memberDeviceIds: [uuid(3)] }), code("unavailable"));
    const a = adapter({
      addMembers: async ({ roomId, epoch, deviceIds }) =>
        ({ epoch: epoch + 1,
          commit: Buffer.from(roomId).toString("hex"),
          welcomes: deviceIds.map((d) =>
            ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
      update: async ({ epoch, deviceId }) =>
        ({ epoch: epoch + 1, commit: blob(deviceId),
          welcomes: [] }) });
    await a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) });
    await assert.rejects(a.addMembers({ roomId: uuid(1),
      deviceIds: [uuid(3)],
      keyPackages: [{ deviceId: uuid(3),
        package: blob("package-3") }] }),
      code("unavailable"));
    await assert.rejects(a.update({ roomId: uuid(1),
      deviceId: uuid(2) }), code("unavailable"));
    // A method whose prototype was replaced by a
    // constructor-less empty object is not exact shape.
    function method({ epoch }) {
      return { epoch, ciphertext: blob("ct") };
    }
    method.prototype = {};
    assert.equal(adapter({ encrypt: method })
      .status().enabled, false);
    function other({ epoch }) {
      return { epoch, ciphertext: blob("ct") };
    }
    other.prototype = { constructor: method };
    assert.equal(adapter({ encrypt: other })
      .status().enabled, false);
    // The clean library still passes and operates.
    assert.equal(adapter().status().enabled, true);
    const d = adapter();
    const created = await d.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] });
    assert.ok(created.commit);
    assert.equal(created.welcomes.length, 1);
    assert.ok((await d.encrypt({ roomId: uuid(1),
      deviceId: uuid(2), plaintext: "hi" })).ciphertext);
  });
