// B67-B promotion/provider residual: known template
// hashes (git empty tree/blob, sha1/sha256 of abc/hello
// world/test/password), near-duplicate cross-kind
// artifact hashes, byte/nibble-transformed commit
// embedded in an artifact hash, placeholder DATABASE_URL
// host/credentials in production/named-IdP staging,
// template/public-suffix provider hosts, and credential
// containment/example-UUID/descending-sequence shapes.
// Fixtures synthetic; flags OFF, 0/56, production 48.
import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePromotion, evaluatePromotionGate,
  emptyPromotionManifest, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";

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
const clean56 = () => {
  const r = evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: COMMIT });
  assert.equal(r.verdict, "eligible_for_owner_promotion");
  assert.equal(r.eligibleCount, 56);
  assert.equal(r.promotedCount, 0);
};

test("B67B-1 known template hashes are not evidence", () => {
  clean56();
  // Git empty tree/blob and sha1("abc"/"hello world"/
  // "test"/"password") are the canonical copied-from-
  // docs 40-hex values; B66-B refused only empty-string.
  for (const sentinel of [
      "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
      "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
      "a9993e364706816aba3e25717850c26c9cd0d89d",
      "2aae6c35c94fcfb415dbe95f408b9ce91ee846ed",
      "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3",
      "5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8",
    ]) {
    const m = fullManifest();
    m.commit = sentinel;
    for (const e of m.evidence) e.commit = sentinel;
    assert.equal(evaluatePromotion(m, { now: NOW })
      .eligibleCount, 0, sentinel);
    assert.equal(emptyPromotionManifest(sentinel).commit,
      null, sentinel);
    assert.equal(evaluatePromotion(fullManifest(),
      { now: NOW, expectedCommit: sentinel })
      .eligibleCount, 0, sentinel);
  }
  // sha256("abc"/"hello world"/"test"/"password") as
  // the provider artifact hash likewise.
  for (const sentinel of [
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
      "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8",
    ]) {
    const r = evaluatePromotion(
      withHash("provider", sentinel), { now: NOW });
    assert.equal(r.eligibleCount, 0, sentinel);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), sentinel);
  }
});

test("B67B-2 near-duplicate cross-kind artifact hashes poison both kinds", () => {
  clean56();
  // B64-C refused the exact same hash across kinds; the
  // same copied hash with a few hex digits tweaked is
  // the same filled placeholder (genuine distinct
  // artifacts differ in ~60 of 64 positions).
  const tweak = (hash, n) => hash.split("")
    .map((c, i) => i < n
      ? (c === "0" ? "1" : "0") : c).join("");
  for (const n of [1, 4, 8]) {
    const r = evaluatePromotion(
      withHash("provider", tweak(HASH.ci, n)),
      { now: NOW });
    assert.equal(r.verdict, "blocked", `n=${n}`);
    assert.equal(r.eligibleCount, 0, `n=${n}`);
    assert.ok(r.blockers.F01.includes(
      "artifact_reuse_provider"), `n=${n}`);
    assert.ok(r.blockers.F01.includes(
      "artifact_reuse_ci"), `n=${n}`);
  }
  // Same-kind reuse (one CI run covering all features)
  // stays allowed, and a hash differing in many
  // positions is a distinct artifact.
  assert.equal(evaluatePromotion(
    withHash("provider", tweak(HASH.ci, 24)),
    { now: NOW }).eligibleCount, 56);
  const gate = evaluatePromotionGate(
    withHash("provider", tweak(HASH.ci, 2)),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B67B-3 byte/nibble-transformed commit in artifact hash is not evidence", () => {
  clean56();
  // B66-B refused the commit (or its character reverse)
  // embedded verbatim; byte-reversed and nibble-swapped
  // forms are the same derived placeholder.
  const byteRev = COMMIT.match(/../g).reverse().join("");
  const nibSwap = COMMIT.replace(/(.)(.)/g, "$2$1");
  for (const derived of [
      byteRev + "1".repeat(24),
      "9".repeat(24) + byteRev,
      nibSwap + "2".repeat(24),
      "8".repeat(24) + nibSwap,
    ]) {
    const r = evaluatePromotion(
      withHash("provider", derived), { now: NOW });
    assert.equal(r.eligibleCount, 0, derived);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), derived);
  }
});

const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://u:p@db.adda-app.com:5432/adda" +
    "?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-app.com",
  OIDC_CLIENT_ID: "adda-client-7f3",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123",
  OIDC_REDIRECT_URI: "https://app.adda-app.com/callback",
  ADDA_IDP: "zitadel",
  ADDA_APP_LINK_HOST: "app.adda-app.com",
  ADDA_REGISTRATION: "closed",
};
const refused = (env) => {
  try { loadConfig(env); return false; }
  catch (e) { return e.code === "invalid_config"; }
};

test("B67B-4 placeholder DATABASE_URL host/credentials refused in production/named-IdP staging", () => {
  assert.equal(refused(PROD), false);
  // The issuer/redirect placeholder rules never covered
  // the database host: an unedited template DATABASE_URL
  // validated in production.
  for (const host of ["db.example.com", "db.invalid",
      "db.example.co.uk", "db.example", "db.test"]) {
    assert.equal(refused({ ...PROD,
      DATABASE_URL: `postgres://u:p@${host}:5432/adda` +
        "?sslmode=verify-full" }), true, host);
  }
  // Named-IdP staging is a real deployment too.
  assert.equal(refused({ ...PROD, ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.example.com:5432/adda" +
      "?sslmode=verify-full" }), true);
  // Template database passwords: same as the user,
  // replace-*, weak-word-plus-digits.
  for (const url of [
      "postgres://postgres:postgres@db.adda-app.com:5432/adda?sslmode=verify-full",
      "postgres://adda:replace-with-real-password@db.adda-app.com:5432/adda?sslmode=verify-full",
      "postgres://adda:password123456@db.adda-app.com:5432/adda?sslmode=verify-full",
      "postgres://adda:changeme-please-123@db.adda-app.com:5432/adda?sslmode=verify-full",
    ]) {
    assert.equal(refused({ ...PROD, DATABASE_URL: url }),
      true, url.split("@")[0].split(":").at(-1));
  }
  // A private database host is legitimate (B66-B note):
  // db.internal in production stays accepted, and
  // disposable staging without a named IdP keeps its
  // synthetic fixtures.
  assert.equal(refused({ ...PROD,
    DATABASE_URL: "postgres://u:p@db.internal:5432/adda" +
      "?sslmode=verify-full" }), false);
  assert.equal(refused({
    ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda" +
      "?sslmode=verify-full",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "x".repeat(32),
    OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
  }), false);
  // Error text never echoes the database password.
  try {
    loadConfig({ ...PROD, DATABASE_URL:
      "postgres://adda:password123456@db.adda-app.com:5432/adda?sslmode=verify-full" });
    assert.fail("placeholder db password accepted");
  } catch (e) {
    assert.ok(!e.message.includes("password123456"));
  }
});

test("B67B-5 template/public-suffix provider hosts refused", () => {
  assert.equal(refused(PROD), false);
  // Template second-level names and bare public
  // suffixes (no registrable domain to own) passed as
  // real issuer hosts; no public CA/App-Link/IdP
  // registration can exist there as written.
  for (const issuer of [
      "https://auth.yourdomain.com",
      "https://id.your-domain.com",
      "https://id.placeholder.com",
      "https://id.example.co.uk",
      "https://example.adda-app.com",
      "https://co.uk",
      "https://github.io",
      "https://appspot.com",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_ISSUER: issuer }), true, issuer);
  }
  for (const host of ["github.io", "app.yourdomain.com",
      "app.example.co.uk"]) {
    assert.equal(refused({ ...PROD,
      ADDA_APP_LINK_HOST: host,
      OIDC_REDIRECT_URI: `https://${host}/callback` }),
      true, host);
  }
  // Named-IdP staging issuer gets the same rule;
  // disposable staging without a named IdP keeps
  // synthetic fixtures.
  assert.equal(refused({ ...PROD, ADDA_MODE: "staging",
    OIDC_ISSUER: "https://auth.yourdomain.com" }), true);
  assert.equal(refused({
    ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.internal:5432/adda" +
      "?sslmode=verify-full",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "x".repeat(32),
    OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
  }), false);
});

test("B67B-6 credential containment/example-UUID/descending-sequence refused", () => {
  assert.equal(refused(PROD), false);
  // Secret built from the public client id (either
  // containment direction) is not a secret; B66-B
  // refused only exact equality.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "adda-client-7f3-padding-99" }),
    true);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client-7f3-padding-99-extra",
    OIDC_CLIENT_SECRET: "adda-client-7f3-padding-99" }),
    true);
  // RFC example UUID / nil-ish UUID as client id or
  // secret is a copied template value.
  for (const id of [
      "123e4567-e89b-12d3-a456-426614174000",
      "00000000-0000-4000-8000-000000000001",
      "11111111-1111-4111-8111-111111111111",
      "my-client-id", "demo-client-123",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_ID: id }), true, id);
  }
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET:
      "123e4567-e89b-12d3-a456-426614174000" }), true);
  // Descending sequences and keyboard-column walks are
  // the typed-placeholder class B66-B caught ascending.
  for (const secret of [
      "zyxwvutsrqponmlk1234",
      "1qaz2wsx3edc4rfv5tgb",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  }
  // Error text never echoes the credential value.
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "zyxwvutsrqponmlk1234" });
    assert.fail("descending-sequence secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("zyxwvutsrqponmlk"));
  }
});
