// B68-B promotion/provider residual: transformed and
// wider near-duplicate cross-kind artifact hashes,
// manifest-derived/template/low-entropy hashes, long
// placeholder DATABASE_URL passwords and credential
// reuse across DB/provider/host, hyphenated template
// and bare-suffix/non-DNS provider hosts, template-
// prefix credentials, and leet/common-password
// secrets. Fixtures synthetic; flags OFF, 0/56,
// production 48.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
const sha = (s) =>
  createHash("sha256").update(s).digest("hex");

test("B68B-1 transformed/wider near-duplicate cross-kind artifact hashes poison both kinds", () => {
  clean56();
  // B67-B refused a cross-kind copy tweaked in <=8
  // positions; the same copied hash reversed, byte-
  // reversed, nibble-swapped, half-swapped or rotated
  // differs in most positions and was eligible 56, as
  // was a copy tweaked in 9-16 positions (genuine
  // distinct artifacts differ in ~60 of 64).
  const ci = HASH.ci;
  const tweak = (hash, n) => hash.split("")
    .map((c, i) => i < n
      ? (c === "0" ? "1" : "0") : c).join("");
  const copied = [
    [...ci].reverse().join(""),
    ci.match(/../g).reverse().join(""),
    ci.replace(/(.)(.)/g, "$2$1"),
    ci.slice(32) + ci.slice(0, 32),
    ci.slice(1) + ci[0],
    ci.slice(17) + ci.slice(0, 17),
    tweak([...ci].reverse().join(""), 3),
    tweak(ci, 12),
    tweak(ci, 16),
  ];
  for (const hash of copied) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.verdict, "blocked", hash);
    assert.equal(r.eligibleCount, 0, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_reuse_provider"), hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_reuse_ci"), hash);
  }
  // A hash differing in 24 positions is a distinct
  // artifact (B67-B boundary preserved), and same-kind
  // reuse stays allowed.
  assert.equal(evaluatePromotion(
    withHash("provider", tweak(ci, 24)),
    { now: NOW }).eligibleCount, 56);
  const gate = evaluatePromotionGate(
    withHash("provider", [...ci].reverse().join("")),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B68B-2 manifest-derived, template-word and low-entropy hashes are not evidence", () => {
  clean56();
  // B67-A/B refused sha256(commit/kind/feature:kind)
  // and a short template-word list; the same derivation
  // with separators/order/case/newline variants, more
  // template words, and a hash built from only four
  // hex symbols (a genuine hash uses ~15) were
  // eligible 56.
  for (const derived of [
      `${COMMIT}:provider`, `provider:${COMMIT}`,
      COMMIT.toUpperCase(), COMMIT + "\n",
      "provider:pass", "F01-provider", "provider-F01",
      "hello", "foo", "adda", "password123", "123456",
      "evidence", "synthetic",
    ]) {
    const r = evaluatePromotion(
      withHash("provider", sha(derived)), { now: NOW });
    // A feature-specific derivation poisons only that
    // feature; the rest poison every provider slot.
    assert.equal(r.eligibleCount,
      derived.includes("F01") ? 55 : 0, derived);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), derived);
  }
  const lowEnt = (hex) => hex.split("")
    .map((c) => "abcd"[parseInt(c, 16) % 4]).join("");
  const r = evaluatePromotion(
    withHash("provider", lowEnt(HASH.provider)),
    { now: NOW });
  assert.equal(r.eligibleCount, 0);
  assert.ok(r.blockers.F01.includes(
    "artifact_hash_provider"));
  const lowCommit = lowEnt(COMMIT);
  const m = fullManifest();
  m.commit = lowCommit;
  for (const e of m.evidence) e.commit = lowCommit;
  assert.equal(evaluatePromotion(m, { now: NOW })
    .eligibleCount, 0);
  assert.equal(emptyPromotionManifest(lowCommit).commit,
    null);
  assert.equal(evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: lowCommit })
    .eligibleCount, 0);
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
const dbUrl = (pw, host = "db.adda-app.com") =>
  `postgres://adda:${encodeURIComponent(pw)}@${host}` +
  ":5432/adda?sslmode=verify-full";

test("B68B-3 long placeholder DB passwords and DB/provider/host credential reuse refused", () => {
  assert.equal(refused(PROD), false);
  // B67-B's DB-password rule was narrower than the
  // OIDC placeholder rule: a long placeholder-shaped
  // DB password (weak word + digits, sequence,
  // keyboard walk, repeat, example UUID, my-*, leet)
  // validated in production. Short DB passwords stay
  // unjudged (existing residual); disposable staging
  // without a named IdP keeps synthetic fixtures.
  for (const pw of [
      "secret123456", "default123456", "12345678901234",
      "qwertyuiopasdfgh", "aaaaaaaaaaaaaaaa",
      "password123password123",
      "123e4567-e89b-12d3-a456-426614174000",
      "my-database-password", "let-me-in-123456",
      "p@ssw0rd123456", "example1234567",
      "test1234567890",
    ]) {
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  }
  assert.equal(refused({ ...PROD, ADDA_MODE: "staging",
    DATABASE_URL: dbUrl("secret123456") }), true);
  assert.equal(refused({
    ADDA_MODE: "staging",
    DATABASE_URL: dbUrl("secret123456", "db.invalid"),
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "x".repeat(32),
    OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
  }), false);
  // One credential reused as both the database
  // password and the OIDC client secret (either
  // containment direction) compromises both systems
  // with one leak; a secret built from the public
  // issuer/App-Link host is likewise derived, not
  // secret. Distinct credentials still pass.
  const shared = "kX9-realistic-shared-value-42";
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: shared }), true);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: shared + "-extra99" }), true);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: "unrelated-random-value-987" }),
    false);
  for (const secret of ["id.adda-app.com-123456",
      "adda-app-com-secret-99",
      "app.adda-app.com-123456"]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  }
  // Error text never echoes the reused credential.
  try {
    loadConfig({ ...PROD, DATABASE_URL: dbUrl(shared),
      OIDC_CLIENT_SECRET: shared });
    assert.fail("reused credential accepted");
  } catch (e) {
    assert.ok(!e.message.includes(shared));
  }
});

test("B68B-4 hyphenated-template, bare-suffix and non-DNS provider hosts refused", () => {
  assert.equal(refused(PROD), false);
  // B67-B refused whole template labels
  // (yourdomain/placeholder/example) and a short
  // bare-public-suffix list; hyphenated template
  // labels, generic template names, more bare
  // suffixes and non-DNS naming TLDs passed as real
  // issuer hosts in production/named-IdP staging.
  for (const issuer of [
      "https://auth.your-own-domain.com",
      "https://id.my-domain.com",
      "https://id.mydomain.com",
      "https://id.mysite.com",
      "https://id.placeholder-domain.com",
      "https://id.example-domain.com",
      "https://auth.domain.com",
      "https://id.hostname.com",
      "https://id.your-host.com",
      "https://id.your-server.com",
      "https://id.yourcompany.com",
      "https://id.my-company.com",
      "https://co.za", "https://com.sg",
      "https://gov.au", "https://edu.bd",
      "https://run.app", "https://fly.dev",
      "https://onrender.com", "https://railway.app",
      "https://id.adda.crypto", "https://id.adda.exit",
      "https://id.adda.bbs", "https://id.adda.libre",
      "https://id.adda.neo", "https://id.adda.oz",
      "https://id.adda.pirate", "https://id.adda.root",
      "https://id.adda.null",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_ISSUER: issuer }), true, issuer);
  }
  for (const host of ["db.placeholder-host.com",
      "db.example-host.com", "db.my-domain.com",
      "db.your-host.com"]) {
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl("p", host) }), true, host);
  }
  assert.equal(refused({ ...PROD,
    ADDA_APP_LINK_HOST: "app.my-domain.com",
    OIDC_REDIRECT_URI:
      "https://app.my-domain.com/callback" }), true);
  assert.equal(refused({ ...PROD, ADDA_MODE: "staging",
    OIDC_ISSUER: "https://id.my-domain.com" }), true);
  // A registrable subdomain under a platform suffix is
  // a real deployment host, and disposable staging
  // without a named IdP keeps synthetic fixtures.
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda-id.run.app" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda.github.io" }), false);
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

test("B68B-5 template-prefix credentials refused", () => {
  assert.equal(refused(PROD), false);
  // A placeholder word as the first token of a
  // compound credential (test-client-id,
  // example-secret-…) is the same copied template
  // shape B67-B caught for my-*/demo-*; only the
  // word alone or word+digits was refused before.
  for (const id of [
      "test-client-id", "example-client-id",
      "sample-client-123", "dummy-client",
      "fixture-client-id", "your-client",
      "client-id-here", "testclientid123",
      "sample-secret-id",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_ID: id }), true, id);
  }
  for (const secret of [
      "test-secret-value-123456",
      "example-secret-123456789",
      "sample-secret-value-123",
      "dummy-secret-123456789",
      "fixture-secret-123456",
      "secret-value-here-1234",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  }
  // A generated secret merely containing such a word
  // among others still passes.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET:
      "kX9-testament-random-value-42" }), false);
});

test("B68B-6 leet and common-password secrets refused", () => {
  assert.equal(refused(PROD), false);
  // Leetspeak spellings of the weak words and
  // common-password-list words with only a
  // digit/separator suffix are the typed-placeholder
  // class; the plain spellings were already refused.
  for (const secret of [
      "p@ssw0rd!2026#42", "passw0rd-2026-42-99",
      "P@55w0rd!2026#42", "chang3me-2026-42-99",
      "s3cret-2026-42-99-17", "adm1n-2026-42-99-17",
      "letme1n-2026-42-99", "w3lcome-2026-42-99",
      "iloveyou!2026#42", "football!2026#42",
      "monkey-2026-42-99-17", "dragon-2026-42-99-17",
      "sunshine!2026#42", "princess!2026#42",
      "superman!2026#42", "trustno1!2026#42",
      "zxcvbnm-2026-42-99", "charlie-2026-42-99",
      "computer!2026#42", "starwars!2026#42",
      "pokemon-2026-42-99", "batman-2026-42-99-17",
      "shadow-2026-42-99-17", "master-2026-42-99-17",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  }
  // A common word as part of a longer passphrase, and
  // an ordinary passphrase, still pass.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "football-club-secret-99" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "correct-horse-battery-42" }),
    false);
  // Error text never echoes the credential value.
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "iloveyou!2026#42" });
    assert.fail("common-password secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("iloveyou"));
  }
});
