// B70-A adversarial: residual gaps beyond B68-A/B69-B/
// B69-C. Promotion checker accepted cross-kind copies
// derivable by interleave/bit-reverse/byte-shift and
// md5/sha1/base64/separator hash-of-hash forms, plus
// pass-first template combos and famous-constant
// hashes; config/auth/provider accepted bare template
// host labels (yourapp/company/sample/demo/...),
// generic "<word>-secret" credential compounds, wider
// template-hash words and repeated-UUID client ids;
// the DB-password arm inherited the credential gaps.
// Fixtures synthetic; flags OFF, 0/56, production 48.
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
const sha = (s) =>
  createHash("sha256").update(s).digest("hex");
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

test("BA70-1 promotion: interleave/bit-reverse/byte-shift and wider hash-of-hash cross-kind copies poison both kinds", () => {
  assert.equal(eligible(HASH.provider), 56);
  const ci = HASH.ci;
  const ev = ci.split("").filter((_, i) => i % 2 === 0)
    .join("");
  const od = ci.split("").filter((_, i) => i % 2 === 1)
    .join("");
  const copied = [
    ev + od, od + ev,
    // Nibble bit-reversal and byte increment.
    ci.split("").map((c) => parseInt(
      parseInt(c, 16).toString(2).padStart(4, "0")
        .split("").reverse().join(""), 2)
      .toString(16)).join(""),
    Buffer.from(ci, "hex").map((b) => (b + 1) % 256)
      .toString("hex"),
    Buffer.from(ci, "hex").map((b) => (b + 255) % 256)
      .toString("hex"),
    // Hash-of-hash beyond sha256/sha512 forms.
    createHash("md5").update(ci).digest("hex").repeat(2),
    createHash("md5").update(Buffer.from(ci, "hex"))
      .digest("hex").repeat(2),
    createHash("md5").update(ci).digest("hex") +
      createHash("md5").update(ci + "x").digest("hex"),
    createHash("sha1").update(ci).digest("hex") +
      createHash("sha1").update(ci + "1").digest("hex")
        .slice(0, 24),
    sha(Buffer.from(ci, "hex").toString("base64")),
    sha(Buffer.from(ci).toString("base64")),
    sha(ci.match(/../g).join(":")),
    sha(ci.match(/../g).join("-")),
    sha("provider" + ci), sha(ci + "provider"),
    sha("ci" + ci),
  ];
  for (const hash of copied)
    assert.equal(eligible(hash), 0, hash);
  // Distinct artifact (24 positions) stays allowed.
  const distinct24 = ci.split("").map((c, i) => i < 24
    ? ((parseInt(c, 16) + 8) % 16).toString(16) : c)
    .join("");
  assert.equal(eligible(distinct24), 56);
});

test("BA70-2 promotion: pass-first template combos and famous-constant hashes are not evidence", () => {
  assert.equal(eligible(HASH.provider), 56);
  for (const hash of [
      sha("passprovider"), sha("pass:provider"),
      sha("pass-provider"), sha("providerprovider"),
      // Digits of pi / e / sqrt(2) filled as a hash.
      "3141592653589793238462643383279502884197169399375105820974944592",
      "2718281828459045235360287471352662497757247093699959574966967627",
      "1414213562373095048801688724209698078569671875376948073176679737",
    ])
    assert.equal(eligible(hash), 0, hash);
  // Feature-specific pass-first combo poisons only
  // that feature (B68-B/B69-B precedent).
  const m = fullManifest();
  for (const e of m.evidence)
    if (e.feature === "F01" && e.kind === "provider")
      e.artifactSha256 = sha("passF01");
  const r = evaluatePromotion(m, { now: NOW });
  assert.equal(r.eligibleCount, 55);
  assert.ok(!r.eligible.includes("F01"));
  assert.equal(r.promotedCount, 0);
});

test("BA70-3 config/auth/provider: bare template host labels refused non-lab", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const label of ["yourapp", "myapp", "appname",
      "company", "organization", "website", "sample",
      "demo", "fake", "dummy", "mock", "stub",
      "sandbox", "changeme", "todo", "lorem",
      "temporary", "insert", "xxx", "foo", "test"]) {
    const issuer = `https://id.${label}.com`;
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  }
  // DB host arm mirrors (production / named IdP).
  assert.equal(refused({ ...PROD, DATABASE_URL:
    PROD.DATABASE_URL.replace("db.adda-app.com",
      "db.demo.com") }), true);
  // Provider construction refuses before discovery.
  await assert.rejects(provider(false,
    { ...PROD, OIDC_ISSUER: "https://id.yourapp.com" }),
    (e) => e?.code === "missing_config" ||
      e?.message === "missing_config");
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
});

test("BA70-4 config/auth/provider: generic secret compounds and typed patterns refused", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const secret of [
      "default-secret-1", "temporary-secret",
      "temp-password-12", "dev-secret-12345",
      "staging-secret-1", "prod-secret-1234",
      "adda-secret-1234", "client-secret-12",
      "oidc-secret-1234", "zitadel-secret-1",
      "xxx-secret-xxxxx", "lorem-ipsum-1234",
      "foo-bar-baz-1234", "administrator123",
      "aaaa1111bbbb2222",
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  await assert.rejects(provider(false,
    { ...PROD, OIDC_CLIENT_SECRET: "default-secret-1" }),
    (e) => e?.code === "missing_config" ||
      e?.message === "missing_config");
  // A generated-looking value merely containing the
  // word "secret" among others still passes.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "generated-secret-value-xk9mq2" }),
    false);
});

test("BA70-5 config/auth: wider template-hash credentials and repeated-UUID client ids refused", () => {
  assert.equal(refused(PROD), false);
  for (const word of ["zitadel", "oidc", "client",
      "12345678", "production", "staging", "temporary",
      "lorem", "client-secret", "your-secret",
      "secret-key", "api-key", "adda-app", "insert",
      "replace", "foobar"]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: sha(word) }),
      true, word);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: sha(word) }).ok,
      false, word);
  }
  for (const id of ["demo", "client-id",
      "11111111-1111-1111-1111-111111111111",
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "22222222-2222-2222-2222-222222222222"]) {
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
      OIDC_CLIENT_SECRET: sha("zitadel") });
    assert.fail("template-hash secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes(sha("zitadel")));
  }
});

test("BA70-6 config: DB password mirrors credential rules; disposable staging synthetic kept", () => {
  assert.equal(refused(PROD), false);
  for (const pw of ["default-secret-1",
      "administrator123", sha("zitadel"),
      "temporary-secret"]) {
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
