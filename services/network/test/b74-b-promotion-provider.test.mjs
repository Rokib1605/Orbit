// B74-B promotion/provider residual: B73 refused
// pair arithmetic/interleave/hash-of-pair, triple
// xor, byte multiply/index+1/neighbour transforms,
// HMAC and bracket/tab/comma hash-of-hash, other-
// environment/epoch/date derivations, weak+123 and
// other-algorithm template hashes, 8-symbol and
// constant-digit hashes, more DDNS/bare-suffix/
// template hosts, vault/provider compounds, 6/8/9-
// leet and step-4/5 credentials, caesar/labelled
// public-derived secrets and caesar/base32/other-
// algorithm DB reuse, but nibble/chunk pair
// splices, reversed-pair/min/max/average pair
// forms, other-separator/algorithm/HMAC pair
// hashes, triple-add, byte x9/x11 and square-index
// transforms, semicolon/paren/angle/labelled
// hash-of-hash, @/#/labelled commit derivations,
// other date orders, short-commit and RFC/offset
// timestamp derivations, more common-word and
// md5/sha1/ripemd/sha3-224 pair template hashes,
// 9-symbol and sqrt(8)/sqrt(10)/ln(3) hashes, more
// DDNS/webhook/wildcard/bare-ccSLD/template/
// fictional-company/non-DNS hosts, provider-app
// compounds, more common-word/step-6/7 credentials, wider generic client
// ids, parent-domain/subdomain/OAuth-path/query/
// bearer/JSON/base32hex/reversed-caesar public
// derivations and base32hex/upper-hex/
// reversed-base64/other-algorithm/truncation/
// hash-of-hex/HMAC DB reuse still passed.
// Fixtures synthetic; flags OFF, 0/56, prod 48.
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

test("B74B-1 nibble/chunk/reversed/min-max-average pair forms, other pair hashes, triple-add, byte and labelled hash-of-hash copies poison both kinds", () => {
  clean56();
  const ci = HASH.ci, dev = HASH.device;
  const cib = Buffer.from(ci, "hex");
  const devb = Buffer.from(dev, "hex");
  const pgb = Buffer.from(HASH.real_postgres, "hex");
  const copied = [
    ci.split("").map((c, i) => i % 2 ? dev[i] : c)
      .join(""),
    [0, 8, 16, 24, 32, 40, 48, 56]
      .map((o, i) => (i % 2 ? dev : ci)
        .slice(o, o + 8)).join(""),
    cib.map((x, i) => x ^ devb[31 - i]).toString("hex"),
    cib.map((x, i) => (x + devb[31 - i]) % 256)
      .toString("hex"),
    cib.map((x, i) => Math.min(x, devb[i]))
      .toString("hex"),
    cib.map((x, i) => Math.max(x, devb[i]))
      .toString("hex"),
    cib.map((x, i) => Math.floor((x + devb[i]) / 2))
      .toString("hex"),
    sha(ci + ";" + dev), sha(ci + "|" + dev),
    sha(ci + "_" + dev), sha(ci + "." + dev),
    createHash("sha3-256").update(ci + dev)
      .digest("hex"),
    createHash("blake2s256").update(ci + dev)
      .digest("hex"),
    createHmac("sha256", ci).update(dev).digest("hex"),
    cib.map((x, i) => (x + devb[i] + pgb[i]) % 256)
      .toString("hex"),
    cib.map((b) => (b * 9) % 256).toString("hex"),
    cib.map((b) => (b * 11) % 256).toString("hex"),
    cib.map((b, i) => (b + i * i) % 256)
      .toString("hex"),
    cib.map((b, i) => b ^ ((i * i) & 255))
      .toString("hex"),
    sha(ci + ";"), sha("(" + ci + ")"),
    sha("<" + ci + ">"), sha("artifact:" + ci),
    sha("evidence:" + ci), sha(ci + "-evidence"),
    md5(ci) + md5(ci + "d"),
    createHash("ripemd160").update(ci).digest("hex") +
      createHash("ripemd160").update(ci + "2")
        .digest("hex").slice(0, 24),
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
    withHash("provider", copied[0]),
    "X01", { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.promotedCount, 0);
});

test("B74B-2 @/#/labelled/short-commit and other date derivations, more common/pair template hashes, 9-symbol/constant hashes and commit pins", () => {
  clean56();
  const s3224 = createHash("sha3-224").update("test")
    .digest("hex");
  for (const hash of [
      sha(COMMIT + "@provider"),
      sha(COMMIT + "#provider"),
      sha("provider@" + COMMIT),
      sha("evidence:" + COMMIT),
      sha(COMMIT + "|pass"),
      sha("29/12/2026"), sha("12/29/2026"),
      sha("29-12-2026"),
      sha("2026-12-29T00:00:00.000+00:00"),
      sha("Tue, 29 Dec 2026 00:00:00 GMT"),
      sha(COMMIT.slice(0, 7)),
      sha(COMMIT.slice(0, 12)),
      sha("commit:" + COMMIT),
      sha("qwertyuiop"), sha("123456789012"),
      sha("andrew123"), sha("liverpool"),
      sha("chocolate"), sha("1q2w3e4r"),
      md5("test") + md5("test2"),
      createHash("sha1").update("test").digest("hex") +
        createHash("sha1").update("testx")
          .digest("hex").slice(0, 24),
      createHash("ripemd160").update("test")
        .digest("hex") +
        createHash("ripemd160").update("testx")
          .digest("hex").slice(0, 24),
      s3224 + s3224.slice(0, 8),
      "012345678102345678210345678321045678" +
        "4321056785432106786543210786",
      "282842712474619009760337744841691547" +
        "3745089618015217072925183664",
      "316227766016837933199889354443271853" +
        "3719555139325216826775752442",
      "109861228866810969395245236922253570" +
        "4902273844692057763105707480",
    ]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, 0, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  for (const hash of [sha("provider@F01"),
      sha("F01#provider")]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, 55, hash);
  }
  for (const pin of [
      (md5("test") + md5("test2")).slice(0, 40),
      sha("andrew123").slice(0, 40),
      "0123456781023456782103456783210456784321",
    ])
    assert.equal(emptyPromotionManifest(pin).commit,
      null, pin);
  assert.equal(emptyPromotionManifest(COMMIT).commit,
    COMMIT);
});

test("B74B-3 CLI mirrors checker: complete exits 0, nibble-interleave copy exits 1, common-word pin exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b74-"));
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
  const nibble = HASH.ci.split("")
    .map((c, i) => i % 2 ? HASH.device[i] : c).join("");
  for (const e of copied.evidence)
    if (e.kind === "provider")
      e.artifactSha256 = nibble;
  assert.equal(run(copied).status, 1);
  assert.equal(run(fresh,
    sha("andrew123").slice(0, 40)).status, 2);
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
const b32hex = (s) => {
  const A = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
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

test("B74B-4 config: more DDNS/webhook/wildcard/bare-ccSLD/template/fictional/non-DNS hosts, provider compounds, common/step credentials, generic client ids", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const issuer of [
      "https://adda-id.ipv64.net",
      "https://adda-id.dyn.ee",
      "https://adda-id.webhookrelay.com",
      "https://adda-id.smee.io",
      "https://adda-id.requestcatcher.com",
      "https://adda-id.hookbin.com",
      "https://adda-id.mockapi.io",
      "https://adda-id.localho.st",
      "https://com.py", "https://co.ve",
      "https://com.do", "https://co.bw",
      "https://com.na", "https://com.la",
      "https://com.mv", "https://com.qa",
      "https://com.kw", "https://org.hu",
      "https://com.ro",
      "https://id.company-goes-here.com",
      "https://id.foo-bar-baz.com",
      "https://id.hello-world.com",
      "https://id.website-under-construction.com",
      "https://id.generic-company.com",
      "https://id.some-company.com",
      "https://id.umbrella-corporation.com",
      "https://id.cyberdyne-systems.com",
      "https://id.tyrell-corporation.com",
      "https://id.weyland-yutani.com",
      "https://id.vandelay-industries.com",
      "https://id.dunder-mifflin.com",
      "https://id.aperture-labs.com",
      "https://id.black-mesa.com",
      "https://id.lexcorp.com",
      "https://id.wonka-industries.com",
      "https://id.adda.sol", "https://id.adda.ipns",
      "https://id.adda.polygon",
    ])
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.ipv64.net") }), true);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda-id.run.app" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://brand.adda-app.com" }), false);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.internal") }), false);
  for (const secret of [
      "oauth-client-secret-1",
      "google-client-secret-1",
      "github-client-secret-1",
      "twilio-auth-token-12",
      "sendgrid-api-key-123",
      "smtp-password-123456",
      "ldap-bind-password-1",
      "saml-signing-key-123",
      "slack-signing-secret",
      "rsa-private-key-1234",
      "ssh-private-key-1234",
      "tls-private-key-1234",
      "consul-token-1234567",
      "pre-shared-key-12345",
      "connection-string-12",
      "andrew-135792468", "liverpool-135792468",
      "chocolate-135792468",
      "qwertzuiop-13579",
      "agmsyekqwcio", "ahovcjqxelsz",
      sha("qwertyuiop"), sha("oauth-client-secret"),
      md5("test") + md5("test2"),
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const id of [
      "adda-client-id", "orbit-client-id", "zitadel-client-id",
      "logto-client-id", "frontend-client-id",
      "api-client-id", "user-client",
      "generic-client", "default-client-id",
      "production-client-id",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_ID: id }), true, id);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET:
      "twilio-xk9m42-generated-value" }), false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "oauth-client-secret-1" });
    assert.fail("compound secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("oauth-client"));
  }
});

test("B74B-5 config: parent/subdomain/OAuth/query/bearer/JSON/base32hex/reversed-caesar derived secret and wider DB reuse", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const secret of [
      sha("adda-app.com"),
      sha("https://adda-app.com/callback"),
      sha("www.adda-app.com"),
      sha("auth.adda-app.com"),
      sha("support@adda-app.com"),
      sha("https://id.adda-app.com/oauth/v2/token"),
      sha("id.adda-app.com/oauth/v2/authorize"),
      sha("client_id=adda-client-7f3&redirect_uri=" +
        "https://app.adda-app.com/callback"),
      sha("Bearer adda-client-7f3"),
      sha(JSON.stringify("id.adda-app.com")),
      b32hex("id.adda-app.com"),
      rotN([..."idaddaappcom"].reverse().join(""), 1) +
        "-424242",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const pw of [
      sha("adda-app.com"),
      "oauth-client-secret-1",
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  const shared = "kX9-realistic-shared-value-42";
  for (const secret of [
      b32hex(shared),
      Buffer.from(shared).toString("hex").toUpperCase(),
      [...Buffer.from(shared).toString("base64")]
        .reverse().join(""),
      createHash("sha224").update(shared).digest("hex") +
        createHash("sha224").update(shared)
          .digest("hex").slice(0, 8),
      createHash("shake256", { outputLength: 32 })
        .update(shared).digest("hex"),
      createHash("blake2b512").update(shared)
        .digest("hex").slice(0, 64),
      sha(shared).slice(0, 56),
      sha(shared).slice(-32),
      md5(shared) + md5(shared + "1"),
      sha(Buffer.from(shared).toString("hex")),
      createHmac("sha256", shared).update("secret")
        .digest("hex"),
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

test("B74B-6 auth contract and provider construction mirror B74-B config rules", async () => {
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract({
    ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/callback",
  }).ok, true);
  for (const issuer of [
      "https://adda-id.ipv64.net",
      "https://adda-id.smee.io",
      "https://id.generic-company.com",
      "https://id.umbrella-corporation.com",
      "https://com.py",
      "https://id.adda.sol",
    ])
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  for (const secret of [
      "oauth-client-secret-1", "twilio-auth-token-12",
      "andrew-135792468", sha("qwertyuiop"),
      "agmsyekqwcio", sha("adda-app.com"),
      b32hex("id.adda-app.com"),
      rotN([..."idaddaappcom"].reverse().join(""), 1) +
        "-424242",
    ])
    assert.equal(validateAuthContract({ ...PROD,
      OIDC_CLIENT_SECRET: secret }).ok, false, secret);
  assert.equal(validateAuthContract({ ...PROD,
    OIDC_CLIENT_ID: "adda-client-id" }).ok, false);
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
      { OIDC_ISSUER: "https://adda-id.ipv64.net" },
      { OIDC_ISSUER: "https://id.generic-company.com" },
      { OIDC_ISSUER: "https://com.py" },
      { OIDC_ISSUER: "https://id.adda.sol" },
      { OIDC_CLIENT_SECRET: "oauth-client-secret-1" },
      { OIDC_CLIENT_SECRET: sha("qwertyuiop") },
      { OIDC_CLIENT_SECRET: sha("adda-app.com") },
      { OIDC_CLIENT_SECRET:
          b32hex("id.adda-app.com") },
      { OIDC_CLIENT_ID: "adda-client-id" },
    ])
    await assert.rejects(provider(false, { ...base, ...bad }),
      missing, JSON.stringify(Object.keys(bad)));
});
