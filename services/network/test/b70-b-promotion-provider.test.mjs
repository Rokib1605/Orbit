// B70-B promotion/provider residual: B69-B refused
// bare hash-of-hash cross-kind copies, manifest-
// derived/template hashes, template hosts/credentials
// and host/client-derived secrets, but prefixed/
// transformed hash-of-hash copies, byte-arithmetic and
// permutation copies, transformed derived hashes and
// more template words, registrable template/example-
// company hosts and tunnel/dynamic-DNS bare suffixes,
// $-leet and hash-of-template-compound credentials,
// and secrets/DB passwords hashed from the full public
// URL or encoded/reversed public values (plus squashed/
// reversed DB-secret reuse) still passed. Fixtures
// synthetic; flags OFF, 0/56, production 48.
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
const tweak = (hash, n) => hash.split("")
  .map((c, i) => i < n
    ? (c === "0" ? "1" : "0") : c).join("");

test("B70B-1 prefixed/transformed hash-of-hash, byte-arithmetic and permutation cross-kind copies poison both kinds", () => {
  clean56();
  const ci = HASH.ci;
  const bytes = Buffer.from(ci, "hex");
  const copied = [
    // Anyone can derive these from the CI hash alone.
    sha(`provider:${ci}`), sha(`${ci}:provider`),
    sha(`ci:${ci}`), sha(ci + "\n"),
    sha([...ci].reverse().join("")),
    sha(bytes.toString("base64")),
    sha(ci + COMMIT), sha(COMMIT + ci),
    sha(`${COMMIT}:${ci}`),
    tweak(sha(`provider:${ci}`), 3),
    createHash("sha384").update(ci).digest("hex")
      .slice(0, 64),
    createHash("sha512").update(ci).digest("hex")
      .slice(64),
    createHash("sha1").update(ci).digest("hex") +
      createHash("sha1").update(ci + ":2").digest("hex")
        .slice(0, 24),
    // Byte-wise +1 arithmetic, xor-with-neighbour,
    // bit-reversed bytes: derivable transforms.
    Buffer.from(bytes.map((b) => (b + 1) % 256))
      .toString("hex"),
    Buffer.from(bytes.map(
      (b, i) => b ^ bytes[(i + 1) % 32])).toString("hex"),
    Buffer.from(bytes.map((b) => parseInt(
      b.toString(2).padStart(8, "0").split("")
        .reverse().join(""), 2))).toString("hex"),
    // Pure permutations (identical symbol counts):
    // 8x8 transpose and even/odd split.
    (() => { let o = "";
      for (let c = 0; c < 8; c++)
        for (let r = 0; r < 8; r++) o += ci[r * 8 + c];
      return o; })(),
    [...ci].filter((_, i) => i % 2 === 0).join("") +
      [...ci].filter((_, i) => i % 2).join(""),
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
  // Distinct artifact (24 positions) and same-kind
  // reuse stay allowed; gate inherits.
  assert.equal(evaluatePromotion(
    withHash("provider", tweak(ci, 24)),
    { now: NOW }).eligibleCount, 56);
  const gate = evaluatePromotionGate(
    withHash("provider", sha(`provider:${ci}`)),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B70B-2 transformed/wider manifest-derived and template hashes are not evidence", () => {
  clean56();
  for (const [hash, eligible] of [
      [sha("F01:PROVIDER"), 55],
      [sha("provider:F01:pass"), 55],
      [sha("pass:provider"), 0],
      [sha("provider:provider"), 0],
      [sha("provider/provider"), 0],
      [sha("owner:pass"), 0],
      [sha("gate"), 0], [sha("eligible"), 0],
      [sha("manifest"), 0], [sha("foobar"), 0],
      [sha("lorem ipsum"), 0], [sha("asdf"), 0],
      [sha("12345678"), 0], [sha("changeme123"), 0],
      [sha("artifactSha256"), 0], [sha("sha256"), 0],
      [sha("zitadel"), 0], [sha("logto"), 0],
      [sha("client-secret"), 0], [sha("oidc"), 0],
      [sha("evidence.json"), 0],
      [createHash("sha384").update(COMMIT).digest("hex")
        .slice(0, 64), 0],
      [createHash("sha512").update(COMMIT).digest("hex")
        .slice(64), 0],
      // Transformed derived hashes are still derived.
      [[...sha(COMMIT)].reverse().join(""), 0],
      [sha(COMMIT).slice(13) + sha(COMMIT).slice(0, 13), 0],
      [sha(COMMIT).replace(/(.)(.)/g, "$2$1"), 0],
      [[...sha("F01:provider")].reverse().join(""), 55],
    ]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, eligible, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  // A template-word hash truncated to 40 is not a
  // commit pin either (CLI mirror below).
  assert.equal(emptyPromotionManifest(
    sha("gate").slice(0, 40)).commit, null);
});

test("B70B-3 CLI mirrors checker: complete exits 0, prefixed-copy/template-pin fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b70-"));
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
      e.artifactSha256 = sha(`provider:${HASH.ci}`);
  assert.equal(run(copied).status, 1);
  assert.equal(run(fresh, sha("gate").slice(0, 40)).status, 2);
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

test("B70B-4 config: registrable template/example-company hosts, tunnel bare suffixes, $-leet/template-compound credentials", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const issuer of [
      "https://id.domain-name.com",
      "https://id.website.com",
      "https://id.site.com",
      "https://id.host.com",
      "https://id.acme.com",
      "https://id.contoso.com",
      "https://id.fabrikam.com",
      "https://id.adda-example.com",
      "https://id.adda-placeholder.com",
      "https://id.change-me.com",
      "https://id.todo.com",
      "https://id.foobar.com",
      "https://id.yourapp.com",
      "https://id.app-name.com",
      "https://id.domain123.com",
      "https://ngrok.io",
      "https://trycloudflare.com",
      "https://duckdns.org",
      "https://amazonaws.com",
      "https://blogspot.com",
      "https://wordpress.com",
      "https://co.com", "https://uk.com",
      "https://id.adda.tor",
    ])
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.acme.com") }), true);
  // A registrable subdomain under a platform suffix
  // and a my-<app> subdomain stay allowed.
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda-id.run.app" }), false);
  for (const secret of [
      "p@$$w0rd!2026#42", "$3cret-2026-42-99",
      "adm!n-2026-42-99-17", "l3tm3!n-2026-42-99",
      sha("secret123"), sha("changeme123"),
      sha("admin123"), sha("client-secret"),
      sha("zitadel"), sha("oidc"),
      "deadbeef-dead-beef-dead-beefdeadbeef",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "p@$$w0rd!2026#42" });
    assert.fail("leet secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("p@$$w0rd"));
  }
});

test("B70B-5 config: secret/DB password hashed from full public URL or encoded/reversed public, squashed/reversed DB reuse", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const secret of [
      sha("https://id.adda-app.com"),
      sha("https://app.adda-app.com/callback"),
      sha("secret:adda-client-7f3"),
      sha("adda-client-7f3:secret"),
      sha("adda-client-7f3:id.adda-app.com"),
      Buffer.from("adda-client-7f3").toString("hex") + "-42",
      Buffer.from("id.adda-app.com").toString("base64") +
        "-123456",
      "mocppaaddadi-123456",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const pw of [
      sha("https://id.adda-app.com"),
      sha("secret:db.adda-app.com"),
      Buffer.from("db.adda-app.com").toString("hex") + "-42",
      "mocppaaddabd-123456",
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  // One credential reused squashed/reversed across DB
  // and OIDC compromises both, like the verbatim form.
  const shared = "kX9-realistic-shared-value-42";
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET:
      "kx9realisticsharedvalue42-extra" }), true);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: [...shared].reverse().join("") }),
    true);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: "unrelated-random-value-987" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("kX9-unrelated-random-42") }),
    false);
});

test("B70B-6 auth contract and provider construction mirror B70-B config rules", async () => {
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract({
    ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/callback",
  }).ok, true);
  for (const issuer of [
      "https://id.acme.com",
      "https://id.domain-name.com",
      "https://id.adda-example.com",
      "https://ngrok.io",
      "https://id.adda.tor",
    ])
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  for (const secret of [
      "p@$$w0rd!2026#42", "$3cret-2026-42-99",
      sha("secret123"), sha("client-secret"),
      sha("https://id.adda-app.com"),
      sha("https://app.adda-app.com/callback"),
      sha("secret:adda-client-7f3"),
      Buffer.from("adda-client-7f3").toString("hex") + "-42",
      "mocppaaddadi-123456",
      "deadbeef-dead-beef-dead-beefdeadbeef",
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
      { OIDC_ISSUER: "https://id.acme.com" },
      { OIDC_ISSUER: "https://ngrok.io" },
      { OIDC_CLIENT_SECRET: "p@$$w0rd!2026#42" },
      { OIDC_CLIENT_SECRET: sha("secret123") },
      { OIDC_CLIENT_SECRET: sha("https://id.adda-app.com") },
      { OIDC_CLIENT_SECRET:
          sha("https://app.adda-app.com/callback") },
      { OIDC_CLIENT_SECRET: "mocppaaddadi-123456" },
    ])
    await assert.rejects(provider(false, { ...base, ...bad }),
      missing, JSON.stringify(Object.keys(bad)));
});
