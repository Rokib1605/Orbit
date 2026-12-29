// B65-B promotion/provider residual: sentinel-hex
// evidence (repeated/periodic/deadbeef placeholders
// beyond B64-C's all-zero), bounded regular-file CLI
// manifest read, canonical real provider hosts and
// placeholder credentials in config, and x-gate
// blocker completeness. No real PG/CI/device/provider
// claim: fixtures are synthetic; flags OFF, 0/56
// promoted, production 48 unchanged.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePromotion, evaluatePromotionGate,
  emptyPromotionManifest, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";
import { xGateService } from "../x-gates.mjs";

const NOW = Date.UTC(2026, 11, 29, 0, 0);
const ISO = new Date(NOW).toISOString();
// Realistic-shaped fixture hex (varied, non-periodic):
// a real commit/artifact hash is never a repeated or
// short-period pattern.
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
const fullManifest = (commit = COMMIT, hash = HASH) => ({
  version: 1, commit, generatedAt: ISO,
  evidence: PROMOTION_FEATURES.flatMap((feature) =>
    PROMOTION_EVIDENCE_KINDS.map((kind) => ({
      feature, kind, result: "pass", commit,
      artifactSha256: hash[kind], capturedAt: ISO,
      environment: ENV[kind], synthetic: false }))) });
const CLI = fileURLToPath(new URL(
  "../../../scripts/promotion-evidence-check.mjs",
  import.meta.url));
const runCli = (args, timeout = 10_000) =>
  spawnSync(process.execPath, [CLI, ...args],
    { encoding: "utf8", timeout });
const cliFile = (contents) => {
  const dir = mkdtempSync(join(tmpdir(), "b65b-"));
  const file = join(dir, "manifest.json");
  writeFileSync(file, contents);
  return file;
};
const cliManifestFile = () => {
  const manifest = fullManifest();
  const nowIso = new Date().toISOString();
  manifest.generatedAt = nowIso;
  for (const e of manifest.evidence) e.capturedAt = nowIso;
  return cliFile(JSON.stringify(manifest));
};

test("B65B-1 sentinel-hex commit/artifact placeholders are not evidence", () => {
  const clean = evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: COMMIT });
  assert.equal(clean.verdict,
    "eligible_for_owner_promotion");
  assert.equal(clean.eligibleCount, 56);
  assert.equal(clean.promotedCount, 0);
  // Repeated-char commit + per-kind repeated-char
  // hashes: the classic filled-in template shape.
  const repeated = fullManifest("a".repeat(40),
    Object.fromEntries(PROMOTION_EVIDENCE_KINDS.map(
      (kind, i) => [kind, String(i + 1).repeat(64)])));
  const rr = evaluatePromotion(repeated,
    { now: NOW, expectedCommit: "a".repeat(40) });
  assert.equal(rr.verdict, "blocked");
  assert.equal(rr.eligibleCount, 0);
  assert.equal(rr.promotedCount, 0);
  // Periodic placeholders: deadbeef / abab / sequential
  // short-period patterns, as commit or as one kind's
  // artifact hash, poison that evidence.
  for (const sentinel of ["deadbeef".repeat(5),
      "ab".repeat(20), "01234567".repeat(5)]) {
    const m = fullManifest(sentinel);
    const r = evaluatePromotion(m, { now: NOW });
    assert.equal(r.eligibleCount, 0, sentinel);
    assert.equal(emptyPromotionManifest(sentinel).commit,
      null, sentinel);
  }
  for (const sentinel of ["deadbeef".repeat(8),
      "ab".repeat(32), "0123456789abcdef".repeat(4),
      "f".repeat(64)]) {
    const m = fullManifest();
    for (const e of m.evidence)
      if (e.kind === "provider")
        e.artifactSha256 = sentinel;
    const r = evaluatePromotion(m, { now: NOW });
    assert.equal(r.verdict, "blocked", sentinel);
    assert.equal(r.eligibleCount, 0, sentinel);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), sentinel);
  }
  // An artifact hash derived from the commit itself
  // (commit hex padded out) is a placeholder, not an
  // artifact pointer.
  const derived = fullManifest();
  for (const e of derived.evidence)
    if (e.kind === "device")
      e.artifactSha256 = COMMIT + "1".repeat(24);
  const dr = evaluatePromotion(derived, { now: NOW });
  assert.equal(dr.eligibleCount, 0);
  assert.ok(dr.blockers.F01.includes(
    "artifact_hash_device"));
  // Sentinel expected-commit pin is invalid options,
  // and the CLI refuses a sentinel pin as usage.
  assert.equal(evaluatePromotion(fullManifest(),
    { now: NOW, expectedCommit: "a".repeat(40) })
    .eligibleCount, 0);
  const file = cliManifestFile();
  assert.equal(runCli([file, "--commit",
    "a".repeat(40)]).status, 2);
  assert.equal(runCli([file, "--commit",
    "deadbeef".repeat(5)]).status, 2);
  assert.equal(runCli([file, "--commit", COMMIT]).status,
    0);
});

test("B65B-2 CLI manifest read is bounded to a regular file", () => {
  const file = cliManifestFile();
  assert.equal(runCli([file, "--commit", COMMIT]).status,
    0);
  // A device file must not hang/OOM the checker: the
  // size cap applies before/without unbounded reading.
  const zero = runCli(["/dev/zero", "--commit", COMMIT],
    5_000);
  assert.equal(zero.status, 2,
    `dev-zero: status=${zero.status} err=${zero.error}`);
  assert.match(zero.stdout, /manifest_unreadable/);
  // Directory and oversize regular file are unreadable.
  const dir = mkdtempSync(join(tmpdir(), "b65b-dir-"));
  assert.equal(runCli([dir, "--commit", COMMIT]).status, 2);
  const big = cliFile(" ".repeat(1_000_001));
  assert.equal(runCli([big, "--commit", COMMIT]).status, 2);
  // Invalid UTF-8 is unreadable JSON, not a blocked
  // manifest judged on replacement characters.
  const badUtf8 = cliFile(Buffer.from(
    '{"version":1,"commit":"\xff"}', "latin1"));
  const bu = runCli([badUtf8, "--commit", COMMIT]);
  assert.equal(bu.status, 2, bu.stdout);
  assert.match(bu.stdout, /manifest_unreadable/);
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

test("B65B-3 provider hosts must be canonical real hosts in production / named-IdP staging", () => {
  assert.equal(refused(PROD), false);
  // Non-default issuer port and canonical path stay ok.
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://id.adda-app.com:8443/oidc" }),
    false);
  for (const issuer of [
      "https://idp",                    // single label
      "https://203.0.113.10",           // IP literal
      "https://id_p.adda-app.com",      // underscore
      "https://id.adda-app.com.",       // trailing dot
      "https://id.adda-app.com:443",    // default port
      "https://ID.ADDA-APP.COM",        // uppercase host
      "https://ïd.adda-app.com",        // non-canonical
    ]) {
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  }
  // Explicit :443 redirect stays accepted (SEC-02 G5
  // pinned decision); uppercase/trailing-dot do not.
  assert.equal(refused({ ...PROD,
    OIDC_REDIRECT_URI:
      "https://app.adda-app.com:443/callback" }), false);
  for (const redirect of [
      "https://APP.ADDA-APP.COM/callback",
      "https://app.adda-app.com./callback",
    ]) {
    assert.equal(refused({ ...PROD,
      OIDC_REDIRECT_URI: redirect }), true, redirect);
  }
  // App Links host TLD must be a real TLD shape.
  assert.equal(refused({ ...PROD,
    ADDA_APP_LINK_HOST: "app.123abc",
    OIDC_REDIRECT_URI: "https://app.123abc/callback" }),
    true);
  // Named-IdP staging gets the same issuer rule;
  // disposable staging without a named IdP keeps its
  // synthetic placeholder fixtures.
  assert.equal(refused({ ...PROD, ADDA_MODE: "staging",
    OIDC_ISSUER: "https://idp" }), true);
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

test("B65B-4 placeholder provider credentials refused with named IdP / production", () => {
  assert.equal(refused(PROD), false);
  for (const patch of [
      { OIDC_CLIENT_SECRET: "x".repeat(32) },
      { OIDC_CLIENT_SECRET: "passwordpassword" },
      { OIDC_CLIENT_SECRET: "changeme-changeme-1" },
      { OIDC_CLIENT_SECRET: "  s3cure-random-secret-123  " },
      { OIDC_CLIENT_ID: "changeme" },
      { OIDC_CLIENT_ID: "a".repeat(16) },
      { OIDC_CLIENT_ID: "replace-with-client-id" },
    ]) {
    assert.equal(refused({ ...PROD, ...patch }), true,
      JSON.stringify(Object.keys(patch)));
  }
  // Error text never echoes the credential value.
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "x".repeat(32) });
    assert.fail("placeholder secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("x".repeat(32)));
  }
});

test("B65B-5 x-gate blockers name every missing evidence kind incl. security review", async () => {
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
  const database = {
    transaction: async (fn) => fn(db),
  };
  const svc = xGateService(database,
    async () => ({ accountId, deviceId }));
  const state = await svc.x01State("access", { room });
  assert.equal(state.promotionReady, false);
  for (const blocker of [
      "evidence_real_postgres_missing",
      "evidence_ci_missing",
      "evidence_device_missing",
      "evidence_provider_missing",
      "evidence_security_review_missing",
      "owner_promotion_not_granted",
    ]) {
    assert.ok(state.blockers.includes(blocker),
      `${blocker} in ${JSON.stringify(state.blockers)}`);
  }
});

test("B65B-6 gate wrapper inherits sentinel hardening; clean gate eligible-only", () => {
  const clean = evaluatePromotionGate(fullManifest(),
    "G01", { now: NOW });
  assert.equal(clean.verdict,
    "eligible_for_owner_promotion");
  assert.equal(clean.promotedCount, 0);
  const m = fullManifest();
  for (const e of m.evidence)
    if (e.kind === "provider")
      e.artifactSha256 = "deadbeef".repeat(8);
  const gate = evaluatePromotionGate(m, "X01",
    { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.eligibleCount, 0);
  assert.equal(gate.promotedCount, 0);
});
