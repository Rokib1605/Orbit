// B71-B promotion/provider residual: B70 refused
// prefixed/transformed hash-of-hash cross-kind copies,
// wider derived/template hashes, registrable template
// hosts and tunnel bare suffixes, $-leet/template-
// compound credentials and full-URL/encoded public-
// derived secrets, but feature-bound, 0x-prefixed,
// doubled, rotated-input and md5-pair hash-of-hash
// copies, kind/feature/commit order and md5-pair
// derivations, hyphenated kind/environment and verdict
// template hashes, md5 template commit pins, tunnel/
// dynamic-DNS subdomains, numbered template labels and
// more bare suffixes, admin/master/db-password compounds
// and weak-word template-hash credentials, and secrets
// hashed from password-prefixed/newline/reversed/
// squashed/encoded public values (plus hash/rotated
// DB-secret reuse) still passed. Fixtures synthetic;
// flags OFF, 0/56, production 48.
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
const md5 = (s) =>
  createHash("md5").update(s).digest("hex");
const tweak = (hash, n) => hash.split("")
  .map((c, i) => i < n
    ? (c === "0" ? "1" : "0") : c).join("");

test("B71B-1 feature-bound/0x/doubled/rotated-input/md5-pair hash-of-hash cross-kind copies poison both kinds", () => {
  clean56();
  const ci = HASH.ci;
  const bytes = Buffer.from(ci, "hex");
  const copied = [
    // Anyone can derive these from the CI hash (and
    // the public feature/kind names) alone.
    sha(`${ci}:F01`), sha(`F01:${ci}`), sha(ci + "F01"),
    sha(`provider:${ci}:F01`),
    sha("0x" + ci), sha(ci + ci), sha(`${ci}:${ci}`),
    sha(ci.slice(13) + ci.slice(0, 13)),
    sha(ci.match(/../g).reverse().join("")),
    sha(bytes.toString("base64url")),
    md5(ci) + md5(ci + "2"),
    md5(ci) + md5(ci + ":2"),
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
  // Distinct artifact (24 positions) stays allowed;
  // gate wrapper inherits the refusal.
  assert.equal(evaluatePromotion(
    withHash("provider", tweak(ci, 24)),
    { now: NOW }).eligibleCount, 56);
  const gate = evaluatePromotionGate(
    withHash("provider", sha(`${ci}:F01`)),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B71B-2 kind/feature/commit-order, md5-pair derived and hyphenated/verdict template hashes are not evidence", () => {
  clean56();
  for (const [hash, eligible] of [
      [sha(`provider:F01:${COMMIT}`), 55],
      [sha(`${COMMIT}:provider:F01`), 55],
      [sha("pass:F01:provider"), 55],
      [sha("F01:pass:provider"), 55],
      [md5(COMMIT) + md5(COMMIT + "x"), 0],
      [md5("test") + md5("testx"), 0],
      [sha("eligible_for_owner_promotion"), 0],
      [sha("owner-approval"), 0],
      [sha("physical-device"), 0],
      [sha("real-postgres"), 0],
      [sha("security-review"), 0],
      [sha("promotion-ready"), 0],
      [sha("P08"), 0],
    ]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, eligible, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  // An md5 template hash padded to 40 is not a
  // commit pin either (CLI mirror below).
  assert.equal(emptyPromotionManifest(
    md5("gate") + md5("gate").slice(0, 8)).commit, null);
  assert.equal(emptyPromotionManifest(
    md5("test") + md5("test").slice(0, 8)).commit, null);
});

test("B71B-3 CLI mirrors checker: complete exits 0, feature-bound copy/md5 pin fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b71-"));
  const cli = new URL(
    "../../../scripts/promotion-evidence-check.mjs",
    import.meta.url).pathname;
  const run = (manifest, commit = COMMIT) => {
    const file = join(dir, "manifest.json");
    writeFileSync(file, JSON.stringify(manifest));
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
      e.artifactSha256 = sha(`${HASH.ci}:F01`);
  assert.equal(run(copied).status, 1);
  assert.equal(run(fresh,
    md5("gate") + md5("gate").slice(0, 8)).status, 2);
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

test("B71B-4 config: tunnel/dynamic-DNS subdomains, numbered template labels, more bare suffixes, compound/weak-hash credentials", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const issuer of [
      // Ephemeral tunnel / dynamic-DNS subdomains:
      // the bare suffix was refused, a subdomain of it
      // is the same unregistrable endpoint.
      "https://adda-id.loca.lt",
      "https://adda-id.serveo.net",
      "https://adda-id.duckdns.org",
      "https://adda-id.no-ip.com",
      "https://adda-id.dyndns.org",
      "https://adda-id.glitch.me",
      "https://adda-id.replit.app",
      "https://adda-id.hf.space",
      // Numbered template labels.
      "https://id.sample123.com",
      "https://id.demo1.com",
      "https://id.test123.com",
      "https://id.fake123.com",
      "https://id.dummy123.com",
      "https://id.todo123.com",
      "https://id.changeme123.com",
      "https://id.company123.com",
      "https://id.site123.com",
      "https://id.host123.com",
      "https://id.server123.com",
      // More bare public suffixes.
      "https://org.in", "https://net.in",
      "https://org.il", "https://asn.au",
      "https://org.nz", "https://net.nz",
      "https://org.sg", "https://net.za",
    ])
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.loca.lt") }), true);
  // A registrable subdomain under a platform suffix
  // and an example-company word as a subdomain of a
  // real domain stay allowed.
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda-id.run.app" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://acme.adda-app.com" }), false);
  for (const secret of [
      "admin-password-1", "master-password-123",
      "auth-token-123456", "db-password-123456",
      "database-password-1", "root-password-123",
      "user-password-123", "login-password-123",
      "private-key-123456", "shared-secret-123",
      sha("adda-secret"), sha("super-secret"),
      sha("top-secret"), sha("jwt-secret"),
      sha("football"), sha("iloveyou"),
      sha("qwerty123"), sha("123456789"),
      sha("monkey"),
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  // A generated value merely containing "secret"
  // among other words still passes, and error text
  // never echoes the credential.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET:
      "generated-secret-value-xk9m42" }), false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "admin-password-1" });
    assert.fail("compound secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("admin-password"));
  }
});

test("B71B-5 config: secret/DB password hashed from password-prefixed/newline/reversed/squashed/encoded public, hash/rotated DB reuse", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const secret of [
      sha("password:adda-client-7f3"),
      sha("adda-client-7f3:password"),
      sha("adda-client-7f3\n"),
      sha("moc.ppa-adda.di"),
      sha("idaddaappcom"),
      sha(Buffer.from("adda-client-7f3")
        .toString("hex")),
      [...Buffer.from("adda-client-7f3").toString("hex")]
        .reverse().join("") + "-42",
      [...Buffer.from("id.adda-app.com")
        .toString("base64")].reverse().join("") +
        "-123456",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const pw of [
      sha("password:db.adda-app.com"),
      sha("db.adda-app.com\n"),
      [...Buffer.from("db.adda-app.com").toString("hex")]
        .reverse().join("") + "-42",
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  // One credential hashed or rotated across DB and
  // OIDC compromises both, like the verbatim form.
  const shared = "kX9-realistic-shared-value-42";
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: sha(shared) }), true);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(sha(shared)),
    OIDC_CLIENT_SECRET: shared }), true);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET:
      shared.slice(5) + shared.slice(0, 5) }), true);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: "unrelated-random-value-987" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("kX9-unrelated-random-42") }),
    false);
});

test("B71B-6 auth contract and provider construction mirror B71-B config rules", async () => {
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract({
    ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/callback",
  }).ok, true);
  for (const issuer of [
      "https://adda-id.loca.lt",
      "https://adda-id.duckdns.org",
      "https://id.sample123.com",
      "https://id.company123.com",
      "https://org.in",
    ])
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  for (const secret of [
      "admin-password-1", "master-password-123",
      sha("adda-secret"), sha("football"),
      sha("password:adda-client-7f3"),
      sha("adda-client-7f3\n"),
      sha("moc.ppa-adda.di"),
      [...Buffer.from("adda-client-7f3").toString("hex")]
        .reverse().join("") + "-42",
    ])
    assert.equal(validateAuthContract({ ...PROD,
      OIDC_CLIENT_SECRET: secret }).ok, false, secret);
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
  const base = {
    ADDA_MODE: "staging",
    OIDC_ISSUER: "https://id.adda-app.com",
    OIDC_CLIENT_ID: "adda-client-7f3",
    OIDC_CLIENT_SECRET: "kX9-realistic-secret-value-42",
    OIDC_REDIRECT_URI: "https://app.adda-app.com/callback",
    ADDA_APP_LINK_HOST: "app.adda-app.com",
  };
  const missing = (e) => e?.code === "missing_config" ||
    e?.message === "missing_config";
  for (const bad of [
      { OIDC_ISSUER: "https://adda-id.loca.lt" },
      { OIDC_ISSUER: "https://id.sample123.com" },
      { OIDC_ISSUER: "https://org.in" },
      { OIDC_CLIENT_SECRET: "admin-password-1" },
      { OIDC_CLIENT_SECRET: sha("football") },
      { OIDC_CLIENT_SECRET:
          sha("password:adda-client-7f3") },
      { OIDC_CLIENT_SECRET: sha("moc.ppa-adda.di") },
    ])
    await assert.rejects(provider(false, { ...base, ...bad }),
      missing, JSON.stringify(Object.keys(bad)));
});
