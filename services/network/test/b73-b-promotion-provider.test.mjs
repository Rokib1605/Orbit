// B73-B promotion/provider residual: B72 refused
// pair xor/splice/hash-of-pair, byte-rotate/bit-
// reverse, wider hash-of-hash orders, commit/
// timestamp/template-window derivations, more
// tunnel/dynamic-DNS/bare-suffix hosts, compound/
// weak/step-3 credentials and rot13/atbash/base32
// public-derived secrets, but pair arithmetic
// (and/or/add/sub/interleave), hash-of-pair in
// other separators/encodings, triple xor, byte
// multiply/index+1/neighbour transforms, HMAC and
// bracket/tab/comma hash-of-hash, other-environment/
// epoch/date/commit-bracket derivations, weak+123
// and other-algorithm template hashes, 8-symbol and
// constant-digit low-entropy hashes, more DDNS/
// bare-suffix/template hosts, vault/provider
// compounds, 6/8/9-leet and step-4/5 credentials,
// caesar/labelled public-derived secrets and
// caesar/base32/other-algorithm DB reuse still
// passed. Fixtures synthetic; flags OFF, 0/56,
// production 48.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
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

test("B73B-1 pair-arithmetic/interleave/hash-of-pair, triple-xor, byte and HMAC cross-kind copies poison both kinds", () => {
  clean56();
  const ci = HASH.ci, dev = HASH.device;
  const cib = Buffer.from(ci, "hex");
  const devb = Buffer.from(dev, "hex");
  const xor = (a, b) => Buffer.from(a, "hex")
    .map((x, i) => x ^ Buffer.from(b, "hex")[i])
    .toString("hex");
  const copied = [
    // Derivable from two/three other kinds alone:
    // byte and/or/add/subtract, byte interleave,
    // hashes of the pair in other forms, triple xor.
    cib.map((x, i) => x & devb[i]).toString("hex"),
    cib.map((x, i) => x | devb[i]).toString("hex"),
    cib.map((x, i) => (x + devb[i]) % 256)
      .toString("hex"),
    cib.map((x, i) => (x - devb[i] + 256) % 256)
      .toString("hex"),
    [...cib].map((b, i) => i % 2 ? devb[i] : b)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
    sha(ci + "/" + dev), sha(ci + "-" + dev),
    sha(Buffer.concat([cib, devb])),
    md5(ci + dev) + md5(dev + ci),
    createHash("sha512").update(ci + dev)
      .digest("hex").slice(0, 64),
    xor(xor(ci, dev), HASH.real_postgres),
    // Byte multiply, index+1 arithmetic and
    // xor/add-with-neighbour transforms.
    cib.map((b) => (b * 3) % 256).toString("hex"),
    cib.map((b) => (b * 5) % 256).toString("hex"),
    cib.map((b, i) => b ^ (i + 1)).toString("hex"),
    cib.map((b, i) => (b + i + 1) % 256)
      .toString("hex"),
    cib.map((b, i) => (b + cib[(i + 1) % 32]) % 256)
      .toString("hex"),
    cib.map((b, i) => b ^ cib[(i + 1) % 32])
      .toString("hex"),
    // HMAC (commit/feature keyed), sha1/md5 pairs
    // with other suffixes, bracket/tab/comma and
    // pass:kind-bound hash-of-hash.
    createHmac("sha256", COMMIT).update(ci)
      .digest("hex"),
    createHmac("sha256", "F01").update(ci)
      .digest("hex"),
    createHash("sha1").update(ci).digest("hex") +
      createHash("sha1").update(ci + "3")
        .digest("hex").slice(0, 24),
    md5(ci) + md5(ci + "c"),
    sha("[" + ci + "]"),
    sha(ci.match(/../g).join("\t")),
    sha(ci.match(/../g).join(",")),
    sha("pass:provider:" + ci),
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
  assert.equal(evaluatePromotion(
    withHash("provider", tweak(ci, 24)),
    { now: NOW }).eligibleCount, 56);
  const gate = evaluatePromotionGate(
    withHash("provider", copied[2]),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B73B-2 other-environment/epoch/date derivations, weak+123/other-algorithm templates, low-entropy and commit pins", () => {
  clean56();
  for (const [hash, eligible] of [
      [sha("real_postgres:" + COMMIT), 0],
      [sha(COMMIT + ":F01:pass"), 55],
      [sha("pass:" + COMMIT + ":provider"), 0],
      [sha(ISO + ":provider:pass"), 0],
      [sha(String(NOW / 1000)), 0],
      [sha("2026/12/29"), 0],
      [sha("20261229"), 0],
      [sha("[" + COMMIT + "]"), 0],
      [createHash("sha1").update(COMMIT)
        .digest("hex") +
        createHash("sha1").update(COMMIT + "x")
          .digest("hex").slice(0, 24), 0],
      [createHash("blake2b512").update(COMMIT)
        .digest("hex").slice(0, 64), 0],
      [createHash("shake256", { outputLength: 32 })
        .update(COMMIT).digest("hex"), 0],
      [createHmac("sha256", COMMIT)
        .update("provider").digest("hex"), 0],
      // Weak/common word + 123 and bare common
      // words beyond the template list.
      [sha("banana123"), 0],
      [sha("football123"), 0],
      [sha("monkey123"), 0],
      [sha("trustno1"), 0],
      [sha("iloveyou"), 0],
      [sha("starwars"), 0],
      // Other-algorithm / pair template hashes.
      [createHash("sha224").update("test")
        .digest("hex") +
        createHash("sha224").update("test")
          .digest("hex").slice(0, 8), 0],
      [createHash("blake2b512").update("test")
        .digest("hex").slice(0, 64), 0],
      [createHash("shake256", { outputLength: 32 })
        .update("test").digest("hex"), 0],
      [md5("test") + md5("test1"), 0],
      [createHash("sha1").update("test")
        .digest("hex") +
        createHash("sha1").update("test1")
          .digest("hex").slice(0, 24), 0],
      // Low-entropy filled shapes: 8 hex symbols
      // and famous-constant/prime digit strings.
      ["01234567103254762301674532107654" +
        "45670123547610326745230176543210", 0],
      ["23025850929940456840179914546843" +
        "64207601101488628772972603327900", 0],
      ["02030507111317192329313741434753" +
        "59616771737983899710110310710911", 0],
    ]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, eligible, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  for (const pin of [
      (md5("test") + md5("test1")).slice(0, 40),
      createHash("sha224").update("test")
        .digest("hex").slice(0, 40),
      sha("banana123").slice(0, 40),
      "0123456710325476230167453210765445670123",
    ])
    assert.equal(emptyPromotionManifest(pin).commit,
      null, pin);
  assert.equal(emptyPromotionManifest(COMMIT).commit,
    COMMIT);
});

test("B73B-3 CLI mirrors checker: complete exits 0, pair-add copy exits 1, template pin exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b73-"));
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
  const cib = Buffer.from(HASH.ci, "hex");
  const devb = Buffer.from(HASH.device, "hex");
  const pairAdd = cib
    .map((x, i) => (x + devb[i]) % 256).toString("hex");
  for (const e of copied.evidence)
    if (e.kind === "provider")
      e.artifactSha256 = pairAdd;
  assert.equal(run(copied).status, 1);
  assert.equal(run(fresh,
    sha("banana123").slice(0, 40)).status, 2);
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
const rotN = (s, n) => s.replace(/[a-z]/g, (c) =>
  String.fromCharCode(97 + (c.charCodeAt(0) - 97 + n) % 26));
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

test("B73B-4 config: more DDNS/bare-suffix/template hosts, vault/provider compounds, 6/8/9-leet, step-4/5, generic client ids", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const issuer of [
      "https://adda-id.dedyn.io",
      "https://adda-id.nsupdate.info",
      "https://adda-id.spdns.org",
      "https://adda-id.dynu.net",
      "https://adda-id.freeddns.org",
      "https://adda-id.dnsdynamic.org",
      "https://adda-id.servegame.com",
      "https://adda-id.redirectme.net",
      "https://adda-id.no-ip.biz",
      "https://adda-id.dyndns.com",
      "https://adda-id.ddns.org",
      "https://adda-id.myfritz.net",
      "https://adda-id.synology.me",
      "https://adda-id.asuscomm.com",
      "https://adda-id.tplinkdns.com",
      "https://adda-id.webhook.site",
      "https://adda-id.beeceptor.com",
      "https://adda-id.mocky.io",
      "https://com.et", "https://co.ug",
      "https://com.tz", "https://gov.za",
      "https://edu.gh", "https://gov.ng",
      "https://com.jm", "https://co.cr",
      "https://com.uy", "https://com.ec",
      "https://id.my-brand.com",
      "https://id.company-website.com",
      "https://id.business-website.com",
      "https://id.website-name.com",
      "https://id.domain-name-here.com",
      "https://id.mock-company.com",
      "https://id.umbrella.com",
      "https://id.wayne-enterprises.com",
      "https://id.stark-industries.com",
      "https://id.cyberdyne.com",
      "https://id.adda.hns",
      "https://id.adda.ipfs",
      "https://id.adda.ens",
      "https://id.yourcompany123.com",
      "https://id.brand-name-here.com",
    ])
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.dedyn.io") }), true);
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
      "vault-secret-123456", "vault-password-123",
      "secret-access-key-1", "aws-secret-access-key",
      "azure-client-secret", "stripe-secret-key-1",
      "firebase-api-key-12",
      "8atman-135792468", "6olden-135792468",
      "5pr1n9-135792468", "m4rl80r0-1357924",
      "61n63r-135792468", "trustn01-1357924",
      "f00tb411-1357924",
      sha("banana123"), sha("football123"),
      sha("p@ssw0rd"), sha("s3cret"),
      sha("vault-secret"), sha("secret-access-key"),
      "aeimquycgkoswaei", "afkpuzbglqvchmrw",
      "zitadel-2026-135", "logto-2026-13579",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const id of [
      "logto-client", "app12345", "web-client-1",
      "mobile-client1", "spa-client-123",
      "public-client1", "confidential-client",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_ID: id }), true, id);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET:
      "vault-xk9m42-generated-value" }), false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "vault-secret-123456" });
    assert.fail("compound secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("vault-secret"));
  }
});

test("B73B-5 config: caesar/labelled public-derived secret and caesar/base32/other-algorithm DB reuse", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const secret of [
      sha("id.adda-app.com/callback"),
      sha("app.adda-app.com/callback"),
      sha("adda-client-7f3@id.adda-app.com"),
      sha("zitadel:adda-client-7f3"),
      sha("production:adda-client-7f3"),
      rotN("idaddaappcom", 1) + "-424242",
      rotN("idaddaappcom", 25) + "-424242",
      rotN("addaclient7f3", 3) + "-424242",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const pw of [
      rotN("dbaddaappcom", 1) + "-424242",
      sha("zitadel:adda-client-7f3"),
      "vault-secret-123456",
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  const shared = "kX9-realistic-shared-value-42";
  for (const secret of [
      rotN(shared.toLowerCase(), 13),
      b32(shared),
      createHash("sha512-256").update(shared)
        .digest("hex"),
      createHash("shake128", { outputLength: 32 })
        .update(shared).digest("hex"),
      createHash("blake2s256").update(shared)
        .digest("hex"),
      sha(shared).slice(0, 40),
      sha(shared).slice(0, 48),
      "{SHA256}" + sha(shared),
      sha(Buffer.from(shared).toString("base64")),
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

test("B73B-6 auth contract and provider construction mirror B73-B config rules", async () => {
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract({
    ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/callback",
  }).ok, true);
  for (const issuer of [
      "https://adda-id.dedyn.io",
      "https://adda-id.webhook.site",
      "https://id.my-brand.com",
      "https://id.umbrella.com",
      "https://com.et",
      "https://id.adda.hns",
    ])
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  for (const secret of [
      "vault-secret-123456", "aws-secret-access-key",
      "8atman-135792468", sha("banana123"),
      "aeimquycgkoswaei", "zitadel-2026-135",
      sha("zitadel:adda-client-7f3"),
      rotN("idaddaappcom", 1) + "-424242",
    ])
    assert.equal(validateAuthContract({ ...PROD,
      OIDC_CLIENT_SECRET: secret }).ok, false, secret);
  assert.equal(validateAuthContract({ ...PROD,
    OIDC_CLIENT_ID: "logto-client" }).ok, false);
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
      { OIDC_ISSUER: "https://adda-id.dedyn.io" },
      { OIDC_ISSUER: "https://id.my-brand.com" },
      { OIDC_ISSUER: "https://com.et" },
      { OIDC_ISSUER: "https://id.adda.hns" },
      { OIDC_CLIENT_SECRET: "vault-secret-123456" },
      { OIDC_CLIENT_SECRET: sha("banana123") },
      { OIDC_CLIENT_SECRET:
          sha("zitadel:adda-client-7f3") },
      { OIDC_CLIENT_SECRET:
          rotN("idaddaappcom", 1) + "-424242" },
      { OIDC_CLIENT_ID: "logto-client" },
    ])
    await assert.rejects(provider(false, { ...base, ...bad }),
      missing, JSON.stringify(Object.keys(bad)));
});
