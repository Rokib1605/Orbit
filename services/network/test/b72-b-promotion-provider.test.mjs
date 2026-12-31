// B72-B promotion/provider residual: B71 refused
// feature-bound/0x/doubled/rotated-input/md5-pair
// hash-of-hash copies, kind/feature/commit derivations,
// hyphenated/verdict template hashes and md5 commit
// pins, tunnel/dynamic-DNS subdomains, numbered
// template labels, generic-compound/weak-hash
// credentials and password-prefixed/reversed/squashed/
// encoded public-derived secrets (plus hash/rotated
// DB reuse), but pair-derived cross-kind copies (xor /
// splice / hash of two other kinds), byte-rotate and
// full bit-reverse transforms, wider hash-of-hash
// orders, commit-transform / timestamp / template-
// truncation derivations and commit pins, more tunnel/
// dynamic-DNS and bare-suffix hosts, wider compound/
// weak/step-3 credentials, rot13/atbash/base32 and
// prefix-form public-derived secrets, and md5/sha3/
// truncated/double/encoded DB-secret reuse still
// passed. Fixtures synthetic; flags OFF, 0/56,
// production 48.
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

test("B72B-1 pair-derived, byte-rotate/bit-reverse and wider hash-of-hash cross-kind copies poison both kinds", () => {
  clean56();
  const ci = HASH.ci, dev = HASH.device;
  const xor = (a, b) => Buffer.from(a, "hex")
    .map((x, i) => x ^ Buffer.from(b, "hex")[i])
    .toString("hex");
  const rol = (h, r) => Buffer.from(h, "hex")
    .map((b) => ((b << r) | (b >> (8 - r))) & 255)
    .toString("hex");
  const revBits = (h) => Buffer.from(
    [...Buffer.from(h, "hex")]
      .map((b) => b.toString(2).padStart(8, "0"))
      .join("").split("").reverse().join("")
      .match(/.{8}/g).map((x) => parseInt(x, 2)))
    .toString("hex");
  const copied = [
    // Derivable from two other kinds' hashes alone:
    // xor, half-splices and hashes of the pair.
    xor(ci, dev), ci.slice(0, 32) + dev.slice(32),
    dev.slice(0, 32) + ci.slice(32),
    sha(ci + dev), sha(`${ci}:${dev}`),
    sha(`${dev}:${ci}`),
    xor(ci, COMMIT + COMMIT.slice(0, 24)),
    // Per-byte rotate and full 256-bit reversal.
    rol(ci, 1), rol(ci, 3), revBits(ci),
    // Hash-of-hash in the remaining feature/kind
    // orders, hex-encoded, dot/slash-separated,
    // x-suffixed/prefixed, JSON-quoted, CRLF/space
    // padded, and md5 pairs with other suffixes.
    sha(`F01:provider:${ci}`),
    sha(`${ci}:F01:provider`),
    sha(`provider:F01:${ci}`),
    sha(Buffer.from(ci).toString("hex")),
    sha(ci.match(/../g).join(".")),
    sha(ci.match(/../g).join("/")),
    sha(ci + "x"), sha("x" + ci),
    sha(JSON.stringify(ci)), sha(ci + "\r\n"),
    sha(" " + ci),
    md5(ci) + md5(ci + "a"),
    md5(ci) + md5(ci + ":1"),
    md5(ci) + md5(ci + "-2"),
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
    withHash("provider", xor(ci, dev)),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B72B-2 commit-transform, timestamp, template-truncation derivations and commit pins are not evidence", () => {
  clean56();
  for (const [hash, eligible] of [
      [sha([...COMMIT].reverse().join("")), 0],
      [sha(COMMIT.match(/../g).reverse().join("")), 0],
      [sha(`${COMMIT}:${COMMIT}`), 0],
      [sha(COMMIT + COMMIT), 0],
      [sha("0x" + COMMIT), 0],
      [sha(Buffer.from(COMMIT).toString("base64")), 0],
      [sha(`provider:provider:${COMMIT}`), 0],
      [sha(`${ISO}:F01`), 55],
      [sha(`F01:${ISO}`), 55],
      [sha(ISO.slice(0, 10)), 0],
      [sha(String(NOW)), 0],
      [sha(`${ISO}:${ISO}`), 0],
      // Template hash windows beyond the head slice:
      // sha512 second half, sha384 tail.
      [createHash("sha512").update("test")
        .digest("hex").slice(64), 0],
      [createHash("sha384").update("test")
        .digest("hex").slice(32), 0],
      [sha("test123"), 0],
      [sha("lorem-ipsum"), 0],
      [sha("foo-bar"), 0],
      [sha("hello-world"), 0],
      [sha("evidence123"), 0],
      [sha("sample123"), 0],
      // Low-entropy filled shapes: 7 hex symbols and
      // famous-constant digit strings.
      ["6510243016030523616136541350511301602135" +
        "055222403220304522345110", 0],
      ["2236067977499789696409173668731276235440" +
        "618359611525724270892724", 0],
      ["0577215664901532860606512090082402431042" +
        "159335939399235988057672", 0],
    ]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, eligible, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  // Template windows padded/truncated to 40 are not
  // commit pins either (CLI mirror below).
  for (const pin of [
      (md5("test") + md5("testx")).slice(0, 40),
      sha("test").slice(24),
      sha("gate").slice(24),
      createHash("sha512").update("test")
        .digest("hex").slice(64, 104),
    ])
    assert.equal(emptyPromotionManifest(pin).commit,
      null, pin);
  assert.equal(emptyPromotionManifest(COMMIT).commit,
    COMMIT);
});

test("B72B-3 CLI mirrors checker: complete exits 0, pair copy/template pin fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b72-"));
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
  const xor = Buffer.from(HASH.ci, "hex")
    .map((x, i) => x ^ Buffer.from(HASH.device, "hex")[i])
    .toString("hex");
  for (const e of copied.evidence)
    if (e.kind === "provider")
      e.artifactSha256 = xor;
  assert.equal(run(copied).status, 1);
  assert.equal(run(fresh, sha("test").slice(24)).status,
    2);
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

test("B72B-4 config: more tunnel/dynamic-DNS, bare suffixes, template labels, compound/weak/step credentials", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const issuer of [
      // More ephemeral tunnel / dynamic-DNS suffixes.
      "https://adda-id.localhost.run",
      "https://adda-id.lhr.life",
      "https://adda-id.bore.pub",
      "https://adda-id.pinggy.io",
      "https://adda-id.pinggy.link",
      "https://adda-id.ts.net",
      "https://adda-id.ddns.net",
      "https://adda-id.no-ip.org",
      "https://adda-id.hopto.org",
      "https://adda-id.zapto.org",
      "https://adda-id.sytes.net",
      "https://adda-id.dynu.com",
      "https://adda-id.mooo.com",
      "https://adda-id.gotdns.ch",
      "https://adda-id.homeip.net",
      // More bare public suffixes (ccSLDs).
      "https://co.ke", "https://com.ng",
      "https://com.gh", "https://co.tz",
      "https://com.kh", "https://com.mm",
      "https://gov.bn", "https://com.fj",
      // Template -here and numbered generic labels.
      "https://id.name-here.com",
      "https://id.company-here.com",
      "https://id.brand123.com",
      "https://id.business123.com",
      "https://id.product123.com",
      "https://id.service123.com",
      "https://id.platform123.com",
      "https://id.client123.com",
      // Non-DNS naming TLDs.
      "https://id.adda.blockchain",
      "https://id.adda.bitcoin",
      "https://id.adda.mesh",
      "https://id.adda.dns",
    ])
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.ddns.net") }), true);
  // Platform subdomain, longer label containing a
  // template word, example word as subdomain of a
  // real domain and a private DB host stay allowed.
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda-id.run.app" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://id.samples1234.com" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://brand.adda-app.com" }), false);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.internal") }), false);
  for (const secret of [
      "system-secret-123", "internal-secret-123",
      "production-secret-1", "live-secret-123456",
      "real-secret-123456", "main-secret-123456",
      "primary-secret-123", "global-secret-123",
      "system-password-123", "internal-password-1",
      "postgres-password-1", "oidc-client-secret-1",
      "adda-client-secret-1", "app-secret-key-123",
      "soccer-1357924680", "baseball-135792468",
      "purple-1357924680",
      sha("soccer"), sha("baseball"), sha("purple"),
      // Step-3 typed sequence and app-name + year.
      "adgjmpsvybehknqtwz", "adda-2026-1357924",
      "orbit-2026-135792",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET:
      "generated-secret-value-xk9m42" }), false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "system-secret-123" });
    assert.fail("compound secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("system-secret"));
  }
});

test("B72B-5 config: rot13/atbash/base32/prefix public-derived secret and md5/sha3/truncated/double/encoded DB reuse", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  const rot13 = (s) => s.replace(/[a-z]/g, (c) =>
    String.fromCharCode(97 + (c.charCodeAt(0) - 97 + 13) % 26));
  const atbash = (s) => s.replace(/[a-z]/g, (c) =>
    String.fromCharCode(219 - c.charCodeAt(0)));
  const b32 = (s) => {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, val = 0, out = "";
    for (const b of Buffer.from(s)) {
      val = (val << 8) | b; bits += 8;
      while (bits >= 5) {
        out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
      }
    }
    if (bits > 0) out += A[(val << (5 - bits)) & 31];
    return out;
  };
  for (const secret of [
      sha("client:adda-client-7f3"),
      sha("issuer:id.adda-app.com"),
      sha("id.adda-app.com:443"),
      sha("admin@id.adda-app.com"),
      sha("adda-client-7f3123"),
      sha(" adda-client-7f3"),
      rot13("idaddaappcom") + "-424242",
      atbash("idaddaappcom") + "-424242",
      rot13("addaclient7f3") + "-424242",
      atbash("addaclient7f3") + "-424242",
      b32("adda-client-7f3"),
      b32("id.adda-app.com"),
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const pw of [
      rot13("dbaddaappcom") + "-424242",
      b32("db.adda-app.com"),
      sha("client:adda-client-7f3"),
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  // One credential transformed across DB and OIDC
  // compromises both, like the verbatim/hash forms.
  const shared = "kX9-realistic-shared-value-42";
  for (const secret of [
      md5(shared),
      createHash("sha3-256").update(shared).digest("hex"),
      sha(shared).slice(0, 32),
      sha(sha(shared)),
      Buffer.from(shared).toString("hex"),
      Buffer.from(shared).toString("base64"),
      md5(shared) + md5(shared + "x"),
      "sha256:" + sha(shared),
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(shared),
      OIDC_CLIENT_SECRET: secret }), true, secret);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl(shared),
    OIDC_CLIENT_SECRET: "unrelated-random-value-987" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("kX9-unrelated-random-42") }),
    false);
});

test("B72B-6 auth contract and provider construction mirror B72-B config rules", async () => {
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract({
    ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/callback",
  }).ok, true);
  const rot13 = (s) => s.replace(/[a-z]/g, (c) =>
    String.fromCharCode(97 + (c.charCodeAt(0) - 97 + 13) % 26));
  for (const issuer of [
      "https://adda-id.ddns.net",
      "https://adda-id.ts.net",
      "https://id.brand123.com",
      "https://id.name-here.com",
      "https://co.ke",
      "https://id.adda.blockchain",
    ])
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  for (const secret of [
      "system-secret-123", "internal-password-1",
      "oidc-client-secret-1", "soccer-1357924680",
      sha("soccer"), "adgjmpsvybehknqtwz",
      sha("client:adda-client-7f3"),
      sha("id.adda-app.com:443"),
      rot13("idaddaappcom") + "-424242",
      rot13("addaclient7f3") + "-424242",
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
      { OIDC_ISSUER: "https://adda-id.ddns.net" },
      { OIDC_ISSUER: "https://id.brand123.com" },
      { OIDC_ISSUER: "https://co.ke" },
      { OIDC_ISSUER: "https://id.adda.blockchain" },
      { OIDC_CLIENT_SECRET: "system-secret-123" },
      { OIDC_CLIENT_SECRET: sha("soccer") },
      { OIDC_CLIENT_SECRET:
          sha("client:adda-client-7f3") },
      { OIDC_CLIENT_SECRET:
          rot13("idaddaappcom") + "-424242" },
    ])
    await assert.rejects(provider(false, { ...base, ...bad }),
      missing, JSON.stringify(Object.keys(bad)));
});
