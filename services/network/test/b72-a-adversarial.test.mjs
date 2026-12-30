// B72-A adversarial: residual gaps beyond B71-A/B/C.
// Promotion checker accepted sha512/256, sha3-512/384,
// shake, blake2 and HMAC hash-of-hash cross-kind
// copies, byte-rotate/multiply/xor-constant and
// nibble-xor-index transforms, lowercase-feature and
// digit-extended template hashes, sqrt(5)/Fibonacci
// constant hashes and feature/timestamp derived
// combos; config/auth/provider accepted more tunnel/
// dynamic-DNS subdomains (pinggy/bore/localtunnel/
// zrok/tunnelmole/No-IP names/Tailscale ts.net/dev-
// environment hosts), globex/initech/umbrella-corp
// template hosts, more bare public suffixes and
// non-DNS TLDs, passphrase/credential/passwd compound
// credentials, step-3 sequences and constant-digit
// credentials, other-algorithm template-hash
// credentials, wider generic client ids, and
// other-algorithm / rot13 / base32 secrets derived
// from public values; the DB arm inherited the gaps.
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

test("BA72-1 promotion: other-algorithm/HMAC hash-of-hash and byte transforms poison both kinds", () => {
  assert.equal(eligible(HASH.provider), 56);
  const ci = HASH.ci;
  const cib = Buffer.from(ci, "hex");
  const rol = (b, n) => ((b << n) | (b >> (8 - n))) & 255;
  const copied = [
    H("sha512-256", ci),
    H("sha512-224", ci) + H("sha512-224", ci).slice(0, 8),
    H("sha3-512", ci).slice(0, 64),
    H("sha3-384", ci).slice(0, 64),
    H("sha3-224", ci) + H("sha3-224", ci).slice(0, 8),
    H("shake128", ci, { outputLength: 32 }),
    H("shake256", ci, { outputLength: 32 }),
    H("blake2b512", ci).slice(0, 64),
    H("blake2s256", ci),
    createHmac("sha256", ci).update("provider")
      .digest("hex"),
    createHmac("sha256", "provider").update(ci)
      .digest("hex"),
    sha("F01:provider:" + ci),
    cib.map((b) => rol(b, 1)).toString("hex"),
    cib.map((b) => rol(b, 2)).toString("hex"),
    cib.map((b) => (b * 2) % 256).toString("hex"),
    cib.map((b) => b ^ 0x5a).toString("hex"),
    ci.split("").map((c, i) =>
      (parseInt(c, 16) ^ (i % 16)).toString(16)).join(""),
    cib.map((b, i) => (b + 2 * i) % 256).toString("hex"),
  ];
  for (const hash of copied)
    assert.equal(eligible(hash), 0, hash);
  // Distinct artifact (24 positions) stays allowed.
  const distinct24 = ci.split("").map((c, i) => i < 24
    ? ((parseInt(c, 16) + 8) % 16).toString(16) : c)
    .join("");
  assert.equal(eligible(distinct24), 56);
});

test("BA72-2 promotion: lowercase-feature/digit template hashes, constants and timestamp combos are not evidence", () => {
  assert.equal(eligible(HASH.provider), 56);
  for (const hash of [
      sha("f01"), sha("qwerty123"), sha("hello123"),
      sha("welcome123"), sha("password1"),
      sha("loremipsum"), sha("test1234"), sha("adda123"),
      H("sha512-256", "pass"),
      H("shake128", "pass", { outputLength: 32 }),
      H("blake2s256", "pass"),
      // Digits of sqrt(5) / Fibonacci filled as a hash.
      "2236067977499789696409173668731276235440618359611525724270897259",
      "1123581321345589144233377610987159725844181676510946177112865746",
      // Manifest-derived combos beyond B71-A/B.
      sha(ISO + ":" + ISO), sha(COMMIT + ":" + ISO),
      sha("provider:provider:pass"),
    ])
    assert.equal(eligible(hash), 0, hash);
  // Feature-specific timestamp combo poisons only
  // that feature (B71-A precedent).
  const m = fullManifest();
  for (const e of m.evidence)
    if (e.feature === "F01" && e.kind === "provider")
      e.artifactSha256 = sha("F01:" + ISO);
  const r = evaluatePromotion(m, { now: NOW });
  assert.equal(r.eligibleCount, 55);
  assert.ok(!r.eligible.includes("F01"));
  assert.equal(r.promotedCount, 0);
});

test("BA72-3 config/auth/provider: more tunnel/dynamic-DNS and template hosts refused non-lab", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract(LAB).ok, true);
  // Example-company word as a subdomain of a real
  // domain stays allowed (registrable position only).
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://globex.adda-app.com" }), false);
  for (const host of [
      "x.ts.net", "x.pinggy.link", "x.pinggy.io",
      "x.bore.pub", "x.localtunnel.me", "x.zrok.io",
      "x.tunnelmole.net", "x.ddns.net", "x.hopto.org",
      "x.zapto.org", "x.sytes.net", "x.noip.com",
      "x.dynu.com", "x.dynv6.net", "x.afraid.org",
      "x.serveousercontent.com", "x.instatunnel.my",
      "x.ngrok-free.dev", "x.devtunnels.ms",
      "x.github.dev", "x.gitpod.io", "x.codespaces.dev",
      "id.globex.com", "id.initech.com",
      "id.umbrella-corp.com", "id.acme123.com",
      "id.our-website.com", "id.the-website.com",
      "id.my-business.com",
      // Bare public suffixes and non-DNS TLDs.
      "com.kh", "com.mm", "co.ke", "com.ng", "co.tz",
      "com.gh", "id.adda.dns", "id.adda.mesh",
      "id.adda.overlay", "id.adda.zt",
    ]) {
    const issuer = "https://" + host;
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  }
  // DB host arm mirrors (production / named IdP).
  for (const host of ["x.pinggy.link", "db.globex.com",
      "com.kh"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      PROD.DATABASE_URL.replace("db.adda-app.com", host) }),
      true, host);
  // Provider construction refuses before discovery.
  assert.equal(await providerRefused(
    { ...PROD, OIDC_ISSUER: "https://x.pinggy.link" }),
    true);
  assert.equal(await providerRefused(
    { ...PROD, OIDC_ISSUER: "https://id.globex.com" }),
    true);
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
});

test("BA72-4 config/auth/provider: passphrase/credential compounds, step-3 and constant-digit secrets refused", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const secret of [
      "genuine-secret-1", "primary-secret-1",
      "initial-password-1", "one-time-password-1",
      "otp-secret-12345", "totp-secret-1234",
      "mfa-secret-12345", "encryption-key-1",
      "signing-key-1234", "backup-password-1",
      "recovery-password", "reset-password-1",
      "admin-passphrase", "master-passphrase",
      "db-credential-12", "api-credential-1",
      "service-credential", "root-passwd-1234",
      "admin-pwd-123456", "adgjmpsvyadgjmps",
      "3141592653589793", "1123581321345589",
      "2357111317192329",
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  assert.equal(await providerRefused(
    { ...PROD, OIDC_CLIENT_SECRET: "admin-passphrase" }),
    true);
  // A generated-looking value merely containing a
  // compound head among others still passes.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "signing-key-xk9mq2vR8tZp4w" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "generated-secret-value-xk9mq2" }),
    false);
});

test("BA72-5 config/auth: other-algorithm template-hash credentials and wider generic client ids refused", () => {
  assert.equal(refused(PROD), false);
  for (const secret of [
      H("sha512-256", "secret"),
      H("sha3-512", "secret").slice(0, 64),
      H("shake128", "secret", { outputLength: 32 }),
      H("blake2s256", "secret"),
      sha("welcome123"), sha("hello123"),
      sha("password1"), sha("passw0rd"), sha("adda123"),
      sha("orbit123"), sha("secret12345"),
      sha("changeme1"), sha("qwerty1234"),
      sha("letmein123"),
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  for (const id of ["client1", "client-1", "client-01",
      "adda-app-client", "orbit-client", "main-client",
      "primary-client", "default-client", "prod-client",
      "production-client", "staging-client", "dev-client",
      "service-client", "api-client", "server-client",
      "native-client", "desktop-client", "spa-client",
      "webapp-client", "client-app", "client-web"]) {
    assert.equal(refused({ ...PROD, OIDC_CLIENT_ID: id }),
      true, id);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_ID: id }).ok, false, id);
  }
  // Ordinary generated-looking values still pass and
  // error text never echoes the credential.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("xk9mq2-generated-value") }),
    false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: H("sha512-256", "secret") });
    assert.fail("template-hash secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes(H("sha512-256", "secret")));
  }
});

test("BA72-6 config/auth/provider: other-algorithm/rot13/base32 derived secrets and DB mirror refused", async () => {
  assert.equal(refused(PROD), false);
  const rot13 = (s) => s.replace(/[a-z]/gi, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(
      b + (c.charCodeAt(0) - b + 13) % 26);
  });
  const b32 = (s) => {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, val = 0, out = "";
    for (const byte of Buffer.from(s)) {
      val = (val << 8) | byte; bits += 8;
      while (bits >= 5) {
        out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
      }
    }
    if (bits) out += A[(val << (5 - bits)) & 31];
    return out;
  };
  const derived = [
    H("sha512-256", "id.adda-app.com"),
    H("shake128", "id.adda-app.com",
      { outputLength: 32 }),
    H("blake2s256", "id.adda-app.com"),
    sha("client-secret:id.adda-app.com"),
    sha("token:id.adda-app.com"),
    sha("https://id.adda-app.com/callback"),
    sha("id.adda-app.comadda-client-7f3"),
    sha("adda-client-7f3id.adda-app.com"),
    rot13("id.adda-app.com") + "-xk9",
    rot13("adda-client-7f3") + "-xk9mq2",
    b32("adda-client-7f3"),
    b32("id.adda-app.com"),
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
    OIDC_CLIENT_SECRET: H("sha512-256", "id.adda-app.com") }),
    true);
  // DB password mirrors the credential rules.
  for (const pw of ["admin-passphrase",
      H("sha512-256", "secret"),
      H("sha512-256", "db.adda-app.com")]) {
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
