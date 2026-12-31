// B69-B promotion/provider mirror residual: config
// (B68-B) refused hyphenated-template/bare-suffix/
// non-DNS hosts, template-prefix and leet/common
// credentials and host-derived secrets, but direct
// provider() construction and the auth-ceremony
// contract validator still accepted them non-lab;
// the promotion checker accepted hash-of-hash /
// substitution / rotated-transform cross-kind copies
// and more manifest-derived/template/low-entropy
// hashes; template-hash/example-UUID credentials and
// DB-password public-derivation passed config.
// Fixtures synthetic; flags OFF, 0/56, production 48.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluatePromotion, evaluatePromotionGate,
  emptyPromotionManifest, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";
import { validateAuthContract }
  from "../auth-ceremony.mjs";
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
const fullManifest = (iso = ISO) => ({
  version: 1, commit: COMMIT, generatedAt: iso,
  evidence: PROMOTION_FEATURES.flatMap((feature) =>
    PROMOTION_EVIDENCE_KINDS.map((kind) => ({
      feature, kind, result: "pass", commit: COMMIT,
      artifactSha256: HASH[kind], capturedAt: iso,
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

test("B69B-1 hash-of-hash, substitution and rotated-transform cross-kind copies poison both kinds", () => {
  clean56();
  const ci = HASH.ci;
  const tweak = (hash, n) => hash.split("")
    .map((c, i) => i < n
      ? (c === "0" ? "1" : "0") : c).join("");
  const rot = (h, n) => h.slice(n) + h.slice(0, n);
  const copied = [
    // Anyone can derive these from the CI hash alone;
    // they are not independent provider evidence.
    sha(ci), sha(ci.toUpperCase()),
    createHash("sha256").update(Buffer.from(ci, "hex"))
      .digest("hex"),
    createHash("sha512").update(ci).digest("hex")
      .slice(0, 64),
    // Nibble substitution (complement / +1 shift).
    ci.split("").map((c) =>
      (15 - parseInt(c, 16)).toString(16)).join(""),
    ci.split("").map((c) =>
      ((parseInt(c, 16) + 1) % 16).toString(16)).join(""),
    tweak(ci.split("").map((c) =>
      (15 - parseInt(c, 16)).toString(16)).join(""), 4),
    // Rotated transforms, tweaked (B68-B rotated only
    // the original; B68-A exact rotated transforms).
    tweak(rot([...ci].reverse().join(""), 7), 3),
    tweak(rot(ci.match(/../g).reverse().join(""), 5), 3),
    tweak(rot(ci.replace(/(.)(.)/g, "$2$1"), 9), 3),
    [...ci].sort().join(""),
  ];
  for (const hash of copied) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.verdict, "blocked", hash);
    assert.equal(r.eligibleCount, 0, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_reuse_provider") ||
      r.blockers.F01.includes("artifact_hash_provider"),
      hash);
  }
  // Distinct artifact (24 positions, entropy kept)
  // and same-kind reuse stay allowed; gate inherits.
  const distinct24 = ci.split("").map((c, i) => i < 24
    ? ((parseInt(c, 16) + 8) % 16).toString(16) : c)
    .join("");
  assert.equal(evaluatePromotion(
    withHash("provider", distinct24),
    { now: NOW }).eligibleCount, 56);
  const gate = evaluatePromotionGate(
    withHash("provider", sha(ci)), "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B69B-2 wider manifest-derived, template and low-entropy hashes are not evidence", () => {
  clean56();
  // Feature-specific derivations poison only F01
  // (eligible 55); the rest poison every provider slot.
  for (const [hash, eligible] of [
      [sha(JSON.stringify(
        { feature: "F01", kind: "provider",
          commit: COMMIT })), 55],
      [createHash("sha256")
        .update(Buffer.from(COMMIT, "hex")).digest("hex"), 0],
      [createHash("sha512").update(COMMIT).digest("hex")
        .slice(0, 64), 0],
      [sha("PROVIDER"), 0], [sha("ci"), 0], [sha("F02"), 0],
      [sha(`F01:provider:${COMMIT}:${ISO}`), 55],
      [sha(`${COMMIT}-provider`), 0],
      [sha("F01_provider"), 55],
      [sha("F01|provider|pass"), 55], [sha("true"), 0],
      [sha("success"), 0], [sha("approved"), 0],
      [sha("TEST"), 0], [sha("test\n"), 0],
      [sha("real_postgres"), 0],
      [createHash("sha512").update("test").digest("hex")
        .slice(0, 64), 0],
    ]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, eligible, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  // Six-symbol and one-symbol-dominated hashes: a
  // genuine 64-hex hash uses ~15 symbols, max count ~9.
  const six = HASH.provider.split("")
    .map((c) => "abcdef"[parseInt(c, 16) % 6]).join("");
  const dominated = "a".repeat(28) + HASH.provider.slice(28);
  for (const hash of [six, dominated]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, 0, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  const lowCommit = COMMIT.split("")
    .map((c) => "abcdef"[parseInt(c, 16) % 6]).join("");
  assert.equal(emptyPromotionManifest(lowCommit).commit,
    null);
  assert.equal(evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: lowCommit })
    .eligibleCount, 0);
});

test("B69B-3 CLI mirrors checker: complete exits 0, copied/derived/pin/duplicate fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b69-"));
  const cli = new URL(
    "../../../scripts/promotion-evidence-check.mjs",
    import.meta.url).pathname;
  const run = (manifest, commit = COMMIT, raw) => {
    const file = join(dir, "manifest.json");
    writeFileSync(file, raw ?? JSON.stringify(manifest));
    return spawnSync(process.execPath,
      [cli, file, "--commit", commit],
      { encoding: "utf8", timeout: 30_000 });
  };
  const fresh = fullManifest(new Date().toISOString());
  const ok = run(fresh);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(JSON.parse(ok.stdout).promotedCount, 0);
  const copied = fullManifest(new Date().toISOString());
  for (const e of copied.evidence)
    if (e.kind === "provider")
      e.artifactSha256 = sha(HASH.ci);
  assert.equal(run(copied).status, 1);
  const lowCommit = COMMIT.split("")
    .map((c) => "abcdef"[parseInt(c, 16) % 6]).join("");
  assert.equal(run(fresh, lowCommit).status, 2);
  const dup = JSON.stringify(fresh).replace(
    '"evidence":', '"evidence":[],"evidence":');
  assert.equal(run(fresh, COMMIT, dup).status, 2);
});

const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL:
    "postgres://adda:kX9-realistic-db-value-42@" +
    "db.adda-app.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-app.com",
  OIDC_CLIENT_ID: "adda-client-7f3",
  OIDC_CLIENT_SECRET: "kX9-realistic-secret-value-42",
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
const STAGING_SYNTHETIC = {
  ADDA_MODE: "staging",
  DATABASE_URL:
    "postgres://adda:synthetic@db.example.invalid" +
    ":5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.example.invalid",
  OIDC_CLIENT_ID: "fixture",
  OIDC_CLIENT_SECRET: "synthetic-secret-123456",
  OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
};

test("B69B-4 config: template-hash/example-UUID credentials, wider template hosts, public-derived DB/secret", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const issuer of [
      "https://id.example1.com",
      "https://id.placeholder123.com",
      "https://id.test-domain.com",
      "https://id.demo-domain.com",
      "https://id.fake-domain.com",
      "https://id.domain-here.com",
      "https://id.insert-domain.com",
      "https://id.yourwebsite.com",
      "https://id.mywebsite.com",
    ])
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.test-domain.com") }), true);
  // A hash of a template word / public value is a
  // publicly derivable credential, however long.
  for (const secret of [
      sha("password"), sha("test"),
      sha("adda-client-7f3"), sha("id.adda-app.com"),
      sha("app.adda-app.com"), sha("db.adda-app.com"),
      "db.adda-app.com-123456",
      "550e8400-e29b-41d4-a716-446655440000",
      "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      "1q2w3e4r5t6y7u8i",
      "client-secret-test-123",
      "adda-secret-example-99",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const id of [sha("test"),
      "550e8400-e29b-41d4-a716-446655440000"])
    assert.equal(refused({ ...PROD, OIDC_CLIENT_ID: id }),
      true, id);
  // DB password derived from public config mirrors
  // the OIDC-secret host/client derivation rule.
  for (const pw of [
      "db.adda-app.com-123456",
      "id.adda-app.com-123456",
      "app.adda-app.com-123456",
      "adda-client-7f3-123456",
      sha("password"), sha("db.adda-app.com"),
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  // Ordinary generated-looking values still pass and
  // error text never echoes the credential.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("kX9-unrelated-random-42") }),
    false);
  try {
    loadConfig({ ...PROD, OIDC_CLIENT_SECRET: sha("test") });
    assert.fail("template-hash secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes(sha("test")));
  }
});

test("B69B-5 auth contract mirrors config B68-B + B69-B provider rules", () => {
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract({
    ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/callback",
  }).ok, true);
  for (const issuer of [
      "https://id.my-domain.com",
      "https://auth.your-own-domain.com",
      "https://id.domain.com",
      "https://id.hostname.com",
      "https://co.za", "https://run.app",
      "https://id.adda.crypto",
      "https://id.example1.com",
      "https://id.test-domain.com",
    ])
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  for (const secret of [
      "test-secret-value-123456", "p@ssw0rd!2026#42",
      "iloveyou!2026#42", "id.adda-app.com-123456",
      "app.adda-app.com-123456", sha("password"),
      sha("adda-client-7f3"), sha("id.adda-app.com"),
      "550e8400-e29b-41d4-a716-446655440000",
      "client-secret-test-123",
    ])
    assert.equal(validateAuthContract({ ...PROD,
      OIDC_CLIENT_SECRET: secret }).ok, false, secret);
  for (const id of ["test-client-id", "your-client",
      sha("test")])
    assert.equal(validateAuthContract({ ...PROD,
      OIDC_CLIENT_ID: id }).ok, false, id);
  assert.equal(validateAuthContract({ ...PROD,
    OIDC_REDIRECT_URI:
      "https://app.my-domain.com/callback",
    ADDA_APP_LINK_HOST: "app.my-domain.com" }).ok, false);
});

test("B69B-6 provider construction mirrors config B68-B + B69-B rules before discovery", async () => {
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
  const base = {
    ADDA_MODE: "staging",
    OIDC_ISSUER: "https://id.adda-app.com",
    OIDC_CLIENT_ID: "adda-client-7f3",
    OIDC_CLIENT_SECRET: "kX9-realistic-secret-value-42",
  };
  const missing = (e) => e?.code === "missing_config" ||
    e?.message === "missing_config";
  for (const bad of [
      { OIDC_ISSUER: "https://id.your-own-domain.com" },
      { OIDC_ISSUER: "https://id.adda.crypto" },
      { OIDC_ISSUER: "https://id.test-domain.com" },
      { OIDC_CLIENT_ID: "test-client-id" },
      { OIDC_CLIENT_SECRET: "p@ssw0rd!2026#42" },
      { OIDC_CLIENT_SECRET: "id.adda-app.com-123456" },
      { OIDC_CLIENT_SECRET: sha("password") },
    ])
    await assert.rejects(provider(false, { ...base, ...bad }),
      missing, JSON.stringify(Object.keys(bad)));
});
