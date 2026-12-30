// B66-B promotion/provider residual: longer-period and
// commit-embedded sentinel evidence, reserved/non-public
// provider TLDs + DNS label limits, sequence/phrase
// placeholder credentials + secret==client-id, named IdP
// in lab mode, x-gate owner-approval blocker. Fixtures
// synthetic; flags OFF, 0/56, production 48 unchanged.
import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePromotion, evaluatePromotionGate,
  emptyPromotionManifest, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";
import { xGateService } from "../x-gates.mjs";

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
const withProviderHash = (hash) => {
  const m = fullManifest();
  for (const e of m.evidence)
    if (e.kind === "provider") e.artifactSha256 = hash;
  return m;
};

test("B66B-1 longer-period sentinel hex is not evidence", () => {
  const clean = evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: COMMIT });
  assert.equal(clean.verdict,
    "eligible_for_owner_promotion");
  assert.equal(clean.eligibleCount, 56);
  assert.equal(clean.promotedCount, 0);
  // Period 17/20/32 repeats (B65-B capped period at 16):
  // a hash that is one short block repeated is filled in.
  for (const sentinel of [
      "0123456789abcdef0".repeat(4).slice(0, 64),
      "4672c18a88586bc74d45".repeat(4).slice(0, 64),
      HASH.provider.slice(0, 32).repeat(2),
    ]) {
    const r = evaluatePromotion(
      withProviderHash(sentinel), { now: NOW });
    assert.equal(r.verdict, "blocked", sentinel);
    assert.equal(r.eligibleCount, 0, sentinel);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), sentinel);
  }
  // Period-20 commit (block repeated twice) likewise.
  const c = "4672c18a88586bc74d45".repeat(2);
  const m = fullManifest();
  m.commit = c;
  for (const e of m.evidence) e.commit = c;
  assert.equal(evaluatePromotion(m, { now: NOW })
    .eligibleCount, 0);
  assert.equal(emptyPromotionManifest(c).commit, null);
  assert.equal(evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: c }).eligibleCount, 0);
});

test("B66B-2 commit-embedded artifact hash is not evidence", () => {
  // B65-B refused commit-prefixed hashes; suffix-padded,
  // embedded and reversed-commit variants are the same
  // filled placeholder.
  for (const derived of [
      "0".repeat(24) + COMMIT,
      "abcd1234" + COMMIT + "ef56abcd1234ef56",
      [...COMMIT].reverse().join("") + "1".repeat(24),
      "9".repeat(24) +
        [...COMMIT].reverse().join(""),
    ]) {
    const r = evaluatePromotion(
      withProviderHash(derived), { now: NOW });
    assert.equal(r.eligibleCount, 0, derived);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), derived);
  }
  const gate = evaluatePromotionGate(
    withProviderHash("0".repeat(24) + COMMIT),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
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

test("B66B-3 reserved/non-public provider TLDs and DNS limits refused", () => {
  assert.equal(refused(PROD), false);
  for (const tld of ["local", "internal", "onion",
      "home", "lan", "corp", "intranet", "alt", "arpa",
      "localdomain"]) {
    assert.equal(refused({ ...PROD,
      OIDC_ISSUER: `https://id.adda.${tld}` }),
      true, tld);
  }
  // App Links host on a reserved TLD can never verify.
  for (const host of ["app.adda.local",
      "app.adda.internal", "app.adda.onion"]) {
    assert.equal(refused({ ...PROD,
      ADDA_APP_LINK_HOST: host,
      OIDC_REDIRECT_URI: `https://${host}/callback` }),
      true, host);
  }
  // Named-IdP staging issuer gets the same rule.
  assert.equal(refused({ ...PROD, ADDA_MODE: "staging",
    OIDC_ISSUER: "https://id.adda.local" }), true);
  // DNS shape: 1-char TLD, >63-char label, bogus xn--.
  for (const issuer of ["https://id.adda.x",
      `https://id.${"a".repeat(64)}.com`,
      "https://id.adda.xn--a"]) {
    assert.equal(refused({ ...PROD,
      OIDC_ISSUER: issuer }), true, issuer);
  }
  assert.equal(refused({ ...PROD,
    ADDA_APP_LINK_HOST: `app.${"a".repeat(64)}.com`,
    OIDC_REDIRECT_URI:
      `https://app.${"a".repeat(64)}.com/callback` }),
    true);
  // Disposable staging without a named IdP keeps
  // synthetic fixtures (incl. db.internal DATABASE_URL,
  // which is not a provider host).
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

test("B66B-4 sequence/phrase placeholder credentials refused", () => {
  assert.equal(refused(PROD), false);
  for (const secret of [
      "12345678901234567890",
      "abcdefghijklmnop1234",
      "qwertyuiopasdfghjkl",
      "password12345678!!",
      "admin123456789012345",
      "letmein-letmein-123456",
      "please-change-me-123456",
      "replace_with_real_secret_1",
      "your_secret_here_123456",
      "insert-secret-here-123",
      "todo-fill-this-in-1234",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  }
  for (const id of ["1234567890",
      "your-client-id-here", "insert-client-id",
      "todo-client-id-1"]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_ID: id }), true, id);
  }
  // Secret equal to the (public) client id is not a
  // secret, however long.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client-7f3-padding-99",
    OIDC_CLIENT_SECRET: "adda-client-7f3-padding-99" }),
    true);
  // Error text never echoes the credential value.
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "password12345678!!" });
    assert.fail("placeholder secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("password12345678"));
  }
});

test("B66B-5 named IdP in lab mode refused (forgotten ADDA_MODE)", () => {
  // Naming a real IdP while mode defaults to lab would
  // silently run lab/prototype defaults against it.
  assert.equal(refused({ ADDA_IDP: "zitadel",
    OIDC_ISSUER: "https://id.adda-app.com",
    OIDC_CLIENT_ID: "adda-client-7f3",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123",
  }), true);
  assert.equal(refused({ ADDA_MODE: "lab",
    ADDA_IDP: "logto" }), true);
  // Plain lab without a named IdP still works.
  assert.equal(loadConfig({}).mode, "lab");
  assert.equal(refused(PROD), false);
});

test("B66B-6 x-gate blockers name owner-approval evidence too", async () => {
  const accountId =
    "11111111-1111-4111-8111-111111111111";
  const deviceId =
    "22222222-2222-4222-8222-222222222222";
  const room = "33333333-3333-4333-8333-333333333333";
  const db = {
    query: async (sql) => {
      if (sql.includes("orbit_rooms"))
        return { rows: [{ id: room }] };
      if (sql.includes("orbit_members"))
        return { rows: [{ account_id: accountId }] };
      return { rows: [] };
    },
  };
  const svc = xGateService(
    { transaction: async (fn) => fn(db) },
    async () => ({ accountId, deviceId }));
  const state = await svc.x01State("access", { room });
  assert.equal(state.promotionReady, false);
  for (const blocker of [
      "evidence_real_postgres_missing",
      "evidence_ci_missing",
      "evidence_device_missing",
      "evidence_provider_missing",
      "evidence_owner_approval_missing",
      "evidence_security_review_missing",
      "owner_promotion_not_granted",
    ]) {
    assert.ok(state.blockers.includes(blocker),
      `${blocker} in ${JSON.stringify(state.blockers)}`);
  }
});
