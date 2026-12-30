// B71-A adversarial: residual gaps beyond B70-A/B/C.
// Promotion checker accepted sha3-256/sha224 and
// pass-/algorithm-prefixed hash-of-hash cross-kind
// copies, position-arithmetic transforms of another
// kind's hash, sha3 template hashes, golden-ratio/
// sqrt(3)/ln(2) constant hashes and wider manifest-
// derived combos; config/auth/provider accepted
// my-app/yourbusiness/company-name/acme-inc/numbered
// template hosts, tunnel/dynamic-DNS subdomains beyond
// ngrok/trycloudflare, wider generic secret compounds,
// step-2/block-repeat typed patterns, capitalized and
// sha3/md5 template-hash credentials, generic client
// ids, and sha3/password-form/reversed-encoding
// secrets derived from public values; the DB-password
// arm inherited the credential gaps. Fixtures
// synthetic; flags OFF, 0/56, production 48.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
const H = (algo, s) =>
  createHash(algo).update(s).digest("hex");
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

test("BA71-1 promotion: sha3/sha224, prefixed and position-arithmetic cross-kind copies poison both kinds", () => {
  assert.equal(eligible(HASH.provider), 56);
  const ci = HASH.ci;
  const cib = Buffer.from(ci, "hex");
  const copied = [
    H("sha3-256", ci),
    H("sha3-256", cib),
    H("sha224", ci) + H("sha224", ci).slice(0, 8),
    sha("pass:" + ci), sha(ci + "pass"),
    sha("sha256:" + ci), sha(ci + ci),
    sha(ci.match(/../g).join(" ")),
    sha(ci.match(/../g).join("_")),
    sha(cib.toString("base64url")),
    // Position arithmetic on the other kind's hash.
    cib.map((b, i) => (b + i) % 256).toString("hex"),
    cib.map((b, i) => (b - i + 256) % 256)
      .toString("hex"),
    cib.map((b, i) => b ^ i).toString("hex"),
    ci.split("").map((c, i) =>
      ((parseInt(c, 16) + i) % 16).toString(16)).join(""),
  ];
  for (const hash of copied)
    assert.equal(eligible(hash), 0, hash);
  // Distinct artifact (24 positions) stays allowed.
  const distinct24 = ci.split("").map((c, i) => i < 24
    ? ((parseInt(c, 16) + 8) % 16).toString(16) : c)
    .join("");
  assert.equal(eligible(distinct24), 56);
});

test("BA71-2 promotion: sha3 template hashes, famous constants and wider derived combos are not evidence", () => {
  assert.equal(eligible(HASH.provider), 56);
  for (const hash of [
      H("sha3-256", "pass"), H("sha3-256", "provider"),
      H("sha3-256", "evidence"), H("sha3-256", ""),
      // Digits of phi / sqrt(3) / ln(2) filled as a hash.
      "1618033988749894848204586834365638117720309179805762862135448622",
      "1732050807568877293527446341505872366942805257653815480638078800",
      "0693147180559945309417232121458176649455309417232121458176649455",
      // Manifest-derived combos beyond B70-A/B.
      sha(COMMIT + ":pass"), sha("pass:" + COMMIT),
      sha(ISO + ":provider"), sha("provider:" + ISO),
    ])
    assert.equal(eligible(hash), 0, hash);
  // Feature-specific wider combos poison only that
  // feature (B68-B/B69-B/B70-A precedent).
  for (const s of ["pass:F01:provider",
      "pass/provider/F01", "owner:F01", "F01:owner",
      "provider/F01/pass"]) {
    const m = fullManifest();
    for (const e of m.evidence)
      if (e.feature === "F01" && e.kind === "provider")
        e.artifactSha256 = sha(s);
    const r = evaluatePromotion(m, { now: NOW });
    assert.equal(r.eligibleCount, 55, s);
    assert.ok(!r.eligible.includes("F01"), s);
    assert.equal(r.promotedCount, 0, s);
  }
});

test("BA71-3 config/auth/provider: wider template hosts and tunnel/dynamic-DNS subdomains refused non-lab", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const host of [
      "id.my-app.com", "id.yourbusiness.com",
      "id.company-name.com", "id.businessname.com",
      "id.brandname.com", "id.acme-inc.com",
      "id.contoso-ltd.com", "id.company123.com",
      "id.demo123.com", "id.site123.com",
      "id.server123.com", "id.app123.com",
      "id.ourapp.com", "id.theapp.com",
      // Ephemeral tunnel / dynamic-DNS subdomains
      // beyond ngrok/trycloudflare (B70-C).
      "x.loca.lt", "x.serveo.net", "x.duckdns.org",
      "x.no-ip.com", "x.dyndns.org", "x.ngrok.app",
      // Bare public suffixes and non-DNS TLD.
      "org.in", "gov.in", "edu.pk", "id.adda.lib",
    ]) {
    const issuer = "https://" + host;
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  }
  // DB host arm mirrors (production / named IdP).
  for (const host of ["db.my-app.com", "db.acme-inc.com",
      "x.duckdns.org"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      PROD.DATABASE_URL.replace("db.adda-app.com", host) }),
      true, host);
  // Provider construction refuses before discovery.
  assert.equal(await providerRefused(
    { ...PROD, OIDC_ISSUER: "https://x.loca.lt" }), true);
  assert.equal(await providerRefused(
    { ...PROD, OIDC_ISSUER: "https://id.my-app.com" }),
    true);
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
});

test("BA71-4 config/auth/provider: wider generic secret compounds and typed patterns refused", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const secret of [
      "secret-password-123", "super-secret-password",
      "very-secret-password", "strong-secret-123",
      "secure-secret-123", "private-secret-123",
      "master-password-123", "hidden-secret-123",
      "magic-password-1", "aaa111bbb222ccc333",
      "acegikmoqsuwyaceg",
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  assert.equal(await providerRefused(
    { ...PROD, OIDC_CLIENT_SECRET: "strong-secret-123" }),
    true);
  // A generated-looking value merely containing the
  // word "secret" among others still passes.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "generated-secret-value-xk9mq2" }),
    false);
});

test("BA71-5 config/auth: capitalized/sha3/md5 template-hash credentials and generic client ids refused", () => {
  assert.equal(refused(PROD), false);
  for (const secret of [
      H("sha3-256", "secret"), H("sha3-256", "password"),
      sha("Secret"), sha("Password"), sha("Admin123"),
      H("md5", "secret"), H("md5", "password"),
      sha("secret1234"), sha("password1234"),
      sha("123456789"), sha("iloveyou"),
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  for (const id of ["client123", "app-client",
      "web-client", "mobile-client", "oidc-client",
      "oauth-client", "public-client", "frontend-client",
      "backend-client", "zitadel-client"]) {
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
      OIDC_CLIENT_SECRET: H("sha3-256", "secret") });
    assert.fail("template-hash secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes(H("sha3-256", "secret")));
  }
});

test("BA71-6 config/auth/provider: sha3/password-form/reversed-encoding derived secrets and DB mirror refused", async () => {
  assert.equal(refused(PROD), false);
  const derived = [
    H("sha3-256", "id.adda-app.com"),
    H("sha3-256", "adda-client-7f3"),
    sha("password:id.adda-app.com"),
    sha("id.adda-app.comsecret"),
    sha("secretid.adda-app.com"),
    H("md5", "id.adda-app.com"),
    Buffer.from("adda-client-7f3").reverse()
      .toString("hex"),
    Buffer.from("id.adda-app.com").reverse()
      .toString("base64"),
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
    OIDC_CLIENT_SECRET: H("sha3-256", "id.adda-app.com") }),
    true);
  // DB password mirrors the credential rules.
  for (const pw of ["strong-secret-123",
      H("sha3-256", "secret"), sha("Secret")]) {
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
