// B73-A adversarial: residual gaps beyond B72-A/B/C.
// Promotion checker accepted raw-byte/other-algorithm
// and HMAC hash-of-hash cross-kind copies, pair/triple
// derivations and more byte transforms, other-algorithm
// template hashes, common-password template words, more
// constant digit strings and manifest-derived combos;
// config/auth/provider accepted wildcard-DNS/dynamic-DNS
// and request-bin hosts, fictional-company and more
// template hosts, vault/kms/hmac/company/wifi/database
// credential compounds, alternating/keyboard/constant
// sequences, wider generic client ids, other-algorithm
// template-hash credentials, and other-algorithm /
// labelled / HMAC / Caesar-shift secrets derived from
// public values; the DB arm inherited the gaps.
// Fixtures synthetic; flags OFF, 0/56, production 48.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { evaluatePromotion, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS } from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";
import { validateAuthContract } from "../auth-ceremony.mjs";
import { provider } from "../../identity/provider.mjs";

const NOW = Date.UTC(2026, 11, 29, 0, 0);
const ISO = new Date(NOW).toISOString();
const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5";
const ENV = { real_postgres: "real_postgres", ci: "ci",
  device: "physical_device", provider: "provider",
  owner_approval: "owner", security_review: "review" };
const HASH = {
  real_postgres:
    "111966f3307173a69adf5faef29a843bcc866d71af13bb2a32bb0944100f3c9e",
  ci: "c858d3902a3fd4ca792b3afec6129b8e026cf31c774818ff3c5364c1ab4e69ae",
  device:
    "e5cf893445a188d8e0948a10819ee8541c44b309deb40ee99cc3c92397af4caf",
  provider:
    "c7c89c7e87a7e8818ed6d4aee6703f64321b41ac3bcc4ecf8608c07c8ceaaf7b",
  owner_approval:
    "a441776b5ed08fa9db12d43f6594120691375decfe685c8405ac5fa56198250d",
  security_review:
    "0fce54b7d231c0a68f01f9928b91d285b8f6c20820f1900129a91b5ab5c87197",
};
const fullManifest = () => ({
  version: 1, commit: COMMIT, generatedAt: ISO,
  evidence: PROMOTION_FEATURES.flatMap((feature) =>
    PROMOTION_EVIDENCE_KINDS.map((kind) => ({
      feature, kind, result: "pass", commit: COMMIT,
      artifactSha256: HASH[kind], capturedAt: ISO,
      environment: ENV[kind], synthetic: false }))) });
const withHash = (kind, hash) => {
  const m = fullManifest();
  for (const e of m.evidence)
    if (e.kind === kind) e.artifactSha256 = hash;
  return m;
};
const H = (algo, s, opts) =>
  createHash(algo, opts).update(s).digest("hex");
const sha = (s) => H("sha256", s);
const eligible = (hash) => evaluatePromotion(
  withHash("provider", hash), { now: NOW }).eligibleCount;

const PROD = {
  ADDA_MODE: "production", ADDA_IDP: "zitadel",
  DATABASE_URL: "postgres://adda:Xk9mQ2vR8tZp4wLn7sYd3f" +
    "@db.adda-app.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-app.com",
  OIDC_CLIENT_ID: "adda-client-7f3",
  OIDC_CLIENT_SECRET: "Qw7eR4tY9uI2oP5aS8dF3gH6jK1l",
  OIDC_REDIRECT_URI: "https://app.adda-app.com/callback",
  ADDA_APP_LINK_HOST: "app.adda-app.com",
};
const refused = (env) => {
  try { loadConfig(env); return false; }
  catch { return true; }
};
const LAB = {
  ADDA_MODE: "lab",
  OIDC_ISSUER: "https://issuer.adda.test",
  OIDC_CLIENT_ID: "client-123",
  OIDC_CLIENT_SECRET: "lab-secret-value-123456",
  OIDC_REDIRECT_URI: "https://app.adda.test/callback",
};
const providerRefused = async (env) => {
  try { await provider(false, env); return false; }
  catch (e) {
    return e?.code === "missing_config" ||
      e?.message === "missing_config";
  }
};

test("BA73-1 promotion: raw/other-algorithm/HMAC hash-of-hash, pair/triple derivations and byte transforms poison both kinds", () => {
  assert.equal(eligible(HASH.provider), 56);
  const ci = HASH.ci, dev = HASH.device;
  const cib = Buffer.from(ci, "hex");
  const xor3 = cib.map((b, i) => b ^
    Buffer.from(dev, "hex")[i] ^
    Buffer.from(HASH.owner_approval, "hex")[i])
      .toString("hex");
  const copied = [
    H("sha512-256", cib),
    H("sha3-512", ci).slice(64),
    H("blake2b512", ci).slice(64),
    H("shake256", cib, { outputLength: 32 }),
    H("blake2s256", cib),
    createHmac("sha512", ci).update("provider")
      .digest("hex").slice(0, 64),
    createHmac("sha1", ci).update("provider")
      .digest("hex") +
      createHmac("sha1", ci).update("provider2")
        .digest("hex").slice(0, 24),
    createHmac("sha256", COMMIT).update(ci)
      .digest("hex"),
    createHmac("sha256", ci).update("provider:provider")
      .digest("hex"),
    sha("provider:provider:" + ci),
    sha("ci:ci:" + ci),
    sha("f01:" + ci),
    sha(ci + ";provider"),
    sha(ci + "\tprovider"),
    sha(ci + "," + dev),
    H("sha512", ci + dev).slice(0, 64),
    H("md5", ci + dev) + H("md5", dev + ci),
    xor3,
    ci.slice(0, 16) + dev.slice(16, 32) +
      ci.slice(32, 48) + dev.slice(48),
    cib.map((b) => (b * 3) % 256).toString("hex"),
    cib.map((b) => (b * 5) % 256).toString("hex"),
    cib.map((b) => (256 - b) % 256).toString("hex"),
    cib.map((b) => b ^ (b >> 1)).toString("hex"),
    cib.map((b, i) => (b + 3 * i) % 256).toString("hex"),
    cib.map((b, i) => b ^ ((3 * i) & 255))
      .toString("hex"),
    ci.split("").map((c, i) =>
      ((((parseInt(c, 16) - i) % 16) + 16) % 16)
        .toString(16)).join(""),
    ci.split("").map((c, i) =>
      (parseInt(c, 16) ^ ((i + 1) % 16)).toString(16))
      .join(""),
    cib.map((b, i) => {
      const n = (i % 7) + 1;
      return ((b << n) | (b >> (8 - n))) & 255;
    }).toString("hex"),
    H("ripemd160", ci) +
      H("ripemd160", ci + "x").slice(0, 24),
  ];
  for (const hash of copied)
    assert.equal(eligible(hash), 0, hash);
  // Distinct artifact (24 positions) stays allowed.
  const distinct24 = ci.split("").map((c, i) => i < 24
    ? ((parseInt(c, 16) + 8) % 16).toString(16) : c)
    .join("");
  assert.equal(eligible(distinct24), 56);
});

test("BA73-2 promotion: other-algorithm template hashes, common words, constants and derived combos are not evidence", () => {
  assert.equal(eligible(HASH.provider), 56);
  for (const hash of [
      H("sha3-512", "pass").slice(0, 64),
      H("sha3-384", "pass").slice(0, 64),
      H("shake256", "pass", { outputLength: 32 }),
      H("blake2b512", "pass").slice(0, 64),
      H("sha512-224", "pass") +
        H("sha512-224", "pass").slice(0, 8),
      sha("letmein123"), sha("admin1234"),
      sha("secret1234"), sha("password1234"),
      sha("qwerty1234"), sha("monkey"), sha("dragon"),
      sha("football"), sha("sunshine"), sha("iloveyou"),
      sha("trustno1"), sha("foobar123"), sha("welcome1"),
      sha("test12345"), sha("adda2026"),
      // Digits of sqrt(6)/sqrt(7)/ln(10) as a hash.
      "2449489742783178098197284074452301283615904257102515662434252357",
      "2645751311064590590503612491527715202591832782403112160517905210",
      "2302585092994045684017991454684364207601101488628772976033327900",
      // Manifest-derived combos beyond B72-A/B.
      sha(String(NOW / 1000)), sha("2026/12/29"),
      sha(ISO.slice(0, -1)), sha("1:" + COMMIT),
      sha("v1:" + COMMIT), sha("PASS:provider"),
      sha("provider:false"),
    ])
    assert.equal(eligible(hash), 0, hash);
  // Feature-bound derivations poison only that
  // feature (B72-A precedent).
  for (const hash of [sha("f01:provider"),
      sha("provider:provider:F01"),
      sha("provider:F01:provider:pass"),
      sha("f01:" + COMMIT)])
    assert.equal(eligible(hash), 55, hash);
});

test("BA73-3 config/auth/provider: wildcard/dynamic-DNS, request-bin, fictional-company and template hosts refused non-lab", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract(LAB).ok, true);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://wayne.adda-app.com" }), false);
  for (const host of [
      "x.freeddns.org", "x.ddnsfree.com", "x.dynns.com",
      "x.myddns.me", "x.tunnel.dev", "x.localhost.direct",
      "x.lvh.me", "x.nip.io", "x.sslip.io", "x.xip.io",
      "x.traefik.me", "x.vcap.me", "x.webhook.site",
      "x.requestbin.com", "x.pipedream.net",
      "x.beeceptor.com", "x.mocky.io",
      "x.postman-echo.com", "x.httpbin.org",
      "id.wayne.com", "id.wayne-enterprises.com",
      "id.stark-industries.com", "id.cyberdyne.com",
      "id.tyrell.com", "id.weyland.com", "id.oscorp.com",
      "id.hooli.com", "id.piedpiper.com",
      "id.dundermifflin.com", "id.soylent.com",
      "id.acme-corp123.com",
      "id.name-goes-here.com", "id.yourbrandname.com",
      "id.brand-name-here.com", "id.company-website.com",
      "id.my-organisation.com",
      "org.pk",
    ]) {
    const issuer = "https://" + host;
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  }
  for (const host of ["x.nip.io", "db.wayne.com",
      "x.webhook.site"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      PROD.DATABASE_URL.replace("db.adda-app.com", host) }),
      true, host);
  assert.equal(await providerRefused(
    { ...PROD, OIDC_ISSUER: "https://x.nip.io" }), true);
  assert.equal(await providerRefused(
    { ...PROD, OIDC_ISSUER: "https://id.wayne.com" }),
    true);
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
});

test("BA73-4 config/auth/provider: vault/company/database compounds, sequences and wider generic client ids refused", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const secret of [
      "vault-secret-123", "kms-secret-12345",
      "hmac-secret-1234", "jwt-signing-key-1",
      "session-cookie-12", "public-key-123456",
      "team-passphrase-1", "company-password",
      "business-password", "wifi-password-12",
      "network-password", "postgres-credential",
      "mysql-password-1", "redis-password-1",
      "mongo-password-1",
      "a1b2c3d4e5f6g7h8", "1a2b3c4d5e6f7g8h",
      "qazxswedcvfrtgbn", "1357924680135792",
      "2718281828459045", "1618033988749894",
      "1414213562373095", "1732050807568877",
      "5772156649015328",
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  for (const id of ["adda-web-client",
      "adda-mobile-client", "adda-android-client",
      "adda-ios-client", "adda-desktop-client",
      "adda-spa-client", "adda-native-client",
      "mobile-app-client", "web-app-client",
      "android-client", "ios-client",
      "confidential-client", "openid-client",
      "logto-client", "client-id-1", "clientid1",
      "app123", "adda123", "orbit123"]) {
    assert.equal(refused({ ...PROD, OIDC_CLIENT_ID: id }),
      true, id);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_ID: id }).ok, false, id);
  }
  assert.equal(await providerRefused(
    { ...PROD, OIDC_CLIENT_SECRET: "vault-secret-123" }),
    true);
  // Generated-looking values merely containing a
  // compound head, and the named-IdP staging client
  // id, still pass.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "vault-secret-xk9mq2vR8tZp4" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client" }), false);
});

test("BA73-5 config/auth: other-algorithm template-hash credentials and common-word hashes refused", () => {
  assert.equal(refused(PROD), false);
  for (const secret of [
      H("shake256", "secret", { outputLength: 32 }),
      H("blake2b512", "secret").slice(0, 64),
      H("sha3-384", "secret").slice(0, 64),
      "shake256:" + H("shake256", "secret",
        { outputLength: 32 }),
      sha("letmein123"), sha("admin1234"),
      sha("adda2026"), sha("orbit2026"),
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("xk9mq2-generated-value") }),
    false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: H("shake256", "secret",
        { outputLength: 32 }) });
    assert.fail("template-hash secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes(
      H("shake256", "secret", { outputLength: 32 })));
  }
});

test("BA73-6 config/auth/provider: other-algorithm/labelled/HMAC/Caesar derived secrets and DB mirror refused", async () => {
  assert.equal(refused(PROD), false);
  const caesar = (s, n) => s.replace(/[a-z]/gi, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(
      b + (c.charCodeAt(0) - b + n) % 26);
  });
  const derived = [
    H("shake256", "id.adda-app.com",
      { outputLength: 32 }),
    H("blake2b512", "id.adda-app.com").slice(0, 64),
    H("sha3-384", "id.adda-app.com").slice(0, 64),
    sha("oidc:id.adda-app.com"),
    sha("zitadel:id.adda-app.com"),
    sha("adda:id.adda-app.com:adda-client-7f3"),
    sha("https://id.adda-app.com" +
      "/.well-known/openid-configuration"),
    sha("id.adda-app.com:443/callback"),
    sha("app.adda-app.com/callback"),
    sha("client_id=adda-client-7f3"),
    createHmac("sha256", "id.adda-app.com")
      .update("adda-client-7f3").digest("hex"),
    createHmac("sha256", "adda-client-7f3")
      .update("id.adda-app.com").digest("hex"),
    caesar("id.adda-app.com", 1) + "-xk9mq2",
    caesar("adda-client-7f3", 25) + "-xk9mq2",
  ];
  for (const secret of derived) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  assert.equal(await providerRefused({ ...PROD,
    OIDC_CLIENT_SECRET: H("shake256", "id.adda-app.com",
      { outputLength: 32 }) }), true);
  for (const pw of ["vault-secret-123",
      H("shake256", "secret", { outputLength: 32 }),
      H("shake256", "db.adda-app.com",
        { outputLength: 32 }),
      caesar("db.adda-app.com", 1) + "-xk9mq2"]) {
    assert.equal(refused({ ...PROD, DATABASE_URL:
      `postgres://adda:${pw}@db.adda-app.com:5432/adda` +
      "?sslmode=verify-full" }), true, pw);
  }
  // Disposable staging without a named IdP keeps its
  // synthetic fixtures (scope unchanged).
  assert.equal(refused({
    ADDA_MODE: "staging", ADDA_SYNTHETIC_DATA: "1",
    DATABASE_URL: "postgres://adda:secret@" +
      "db.adda-sec02-synthetic.com:5432/adda" +
      "?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "adda-client",
    OIDC_CLIENT_SECRET: "synthetic-secret-value-123",
    OIDC_REDIRECT_URI:
      "https://app.adda-sec02-synthetic.com/callback",
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
  }), false);
});
