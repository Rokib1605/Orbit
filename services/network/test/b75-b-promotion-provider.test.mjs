// B75-B promotion/provider residual: B74 refused
// nibble/chunk-8 pair splices, reversed-pair and
// min/max/average pair forms, other-separator/
// algorithm/HMAC pair hashes, triple-add, byte
// x9/x11 and square-index transforms, semicolon/
// paren/angle/labelled hash-of-hash, @/#/labelled
// commit derivations, other date orders, short-
// commit and RFC/offset timestamps, more common/
// pair template hashes, 9-symbol/constant hashes,
// more DDNS/webhook/wildcard/bare-ccSLD/template/
// fictional/non-DNS hosts, provider-app compounds,
// common/step credentials, wider generic client
// ids, parent/subdomain/OAuth/query/bearer/JSON/
// base32hex/reversed-caesar public derivations and
// wider DB reuse, but chunk-4 pair splices, byte
// abs-diff/multiply/ceil-average and reversed
// and/or/min/max pair forms, @/#/+//=/tab/newline/
// JSON-array pair hashes, sha384/sha512-second-
// half/HMAC-384/512 pair hashes, commit add/sub
// pair forms, triple min/max/median/average and
// triple hashes, byte x13/x15/x17, +4i/cube-index,
// nibble-2i/xor-2i and neighbour avg/min/max/mul
// transforms, @/#/+ kind-bound and =-labelled
// hash-of-hash, @/#/+ feature/commit and evidence
// derivations, dotted/reversed-dash dates, no-
// seconds/space timestamps, date:kind and epoch-
// hex derivations, more common/digit/year template
// words, md5/sha1/ripemd/sha224 pair suffixes and
// sqrt(11)/ln(5)/log10(3) constant hashes, more
// DDNS/request-bin/is-a-*/dyndns-* hosts, bare
// ccSLDs, *-goes-here template and fictional-place
// hosts, SaaS provider compounds, more common/
// step-10/keyboard-layout credentials, language/
// device generic client ids, login/OAuth-path/
// mailbox/subdomain/query/header/JSON/labelled
// public forms, parent encodings, vowel-stripped
// client squash and atbash/lowercase-base32/
// reversed-encoding/labelled-hash/truncation/
// bracket-prefix DB reuse still passed.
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

test("B75B-1 chunk-4/abs-diff/multiply/reversed pair forms, other pair hashes, triple forms, byte and @/# hash-of-hash copies poison both kinds", () => {
  clean56();
  const ci = HASH.ci, dev = HASH.device;
  const cib = Buffer.from(ci, "hex");
  const devb = Buffer.from(dev, "hex");
  const pgb = Buffer.from(HASH.real_postgres, "hex");
  const commitPad = Buffer.from(
    COMMIT + COMMIT.slice(0, 24), "hex");
  const copied = [
    Array.from({ length: 16 }, (_, k) =>
      (k % 2 ? dev : ci).slice(k * 4, k * 4 + 4))
      .join(""),
    cib.map((x, i) => Math.abs(x - devb[i]))
      .toString("hex"),
    cib.map((x, i) => (x * devb[i]) % 256)
      .toString("hex"),
    cib.map((x, i) => Math.ceil((x + devb[i]) / 2))
      .toString("hex"),
    cib.map((x, i) => x & devb[31 - i])
      .toString("hex"),
    cib.map((x, i) => x | devb[31 - i])
      .toString("hex"),
    cib.map((x, i) => Math.min(x, devb[31 - i]))
      .toString("hex"),
    cib.map((x, i) => Math.max(x, devb[31 - i]))
      .toString("hex"),
    sha(ci + "@" + dev), sha(ci + "#" + dev),
    sha(ci + "+" + dev), sha(ci + "=" + dev),
    sha(ci + "\t" + dev), sha(ci + "\n" + dev),
    sha(JSON.stringify([ci, dev])),
    createHash("sha384").update(ci + dev)
      .digest("hex").slice(0, 64),
    createHash("sha512").update(ci + dev)
      .digest("hex").slice(64),
    createHmac("sha384", ci).update(dev)
      .digest("hex").slice(0, 64),
    createHmac("sha512", ci).update(dev)
      .digest("hex").slice(0, 64),
    cib.map((x, i) => (x + commitPad[i]) % 256)
      .toString("hex"),
    cib.map((x, i) =>
      (x - commitPad[i] + 256) % 256).toString("hex"),
    cib.map((x, i) => Math.min(x, devb[i], pgb[i]))
      .toString("hex"),
    cib.map((x, i) => Math.max(x, devb[i], pgb[i]))
      .toString("hex"),
    cib.map((x, i) =>
      [x, devb[i], pgb[i]].sort((a, b) => a - b)[1])
      .toString("hex"),
    cib.map((x, i) =>
      Math.floor((x + devb[i] + pgb[i]) / 3))
      .toString("hex"),
    sha(ci + dev + HASH.real_postgres),
    sha(ci + ":" + dev + ":" + HASH.real_postgres),
    cib.map((b) => (b * 13) % 256).toString("hex"),
    cib.map((b) => (b * 15) % 256).toString("hex"),
    cib.map((b) => (b * 17) % 256).toString("hex"),
    cib.map((b, i) => (b + 4 * i) % 256)
      .toString("hex"),
    cib.map((b, i) => (b + i * i * i) % 256)
      .toString("hex"),
    cib.map((b, i) => b ^ ((i * i * i) & 255))
      .toString("hex"),
    ci.split("").map((c, i) =>
      ((((parseInt(c, 16) - 2 * i) % 16) + 16) % 16)
        .toString(16)).join(""),
    ci.split("").map((c, i) =>
      (parseInt(c, 16) ^ ((2 * i) % 16))
        .toString(16)).join(""),
    cib.map((b, i, arr) =>
      Math.floor((b + arr[(i + 1) % 32]) / 2))
      .toString("hex"),
    cib.map((b, i, arr) =>
      Math.min(b, arr[(i + 1) % 32])).toString("hex"),
    cib.map((b, i, arr) =>
      Math.max(b, arr[(i + 1) % 32])).toString("hex"),
    cib.map((b, i, arr) =>
      (b * arr[(i + 1) % 32]) % 256).toString("hex"),
    sha("provider@" + ci), sha(ci + "@provider"),
    sha("provider#" + ci), sha(ci + "#provider"),
    sha("artifact=" + ci), sha("evidence=" + ci),
    sha(ci + "+provider"),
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

test("B75B-2 @/#/+ feature/commit and evidence derivations, dotted/no-seconds dates, more template/pair/constant hashes and commit pins", () => {
  clean56();
  for (const hash of [
      sha(COMMIT + "@evidence"),
      sha("provider#" + COMMIT),
      sha("evidence@provider"),
      sha("provider@evidence"),
      sha(COMMIT + "+provider"),
      sha("provider+" + COMMIT),
      sha("version:1:provider"),
      sha("v1:provider"),
      sha(JSON.stringify(
        { kind: "provider", commit: COMMIT })),
      sha("29.12.2026"), sha("12-29-2026"),
      sha("2026-12-29T00:00Z"),
      sha("2026-12-29 00:00:00"),
      sha("2026-12-29:provider"),
      sha("provider:2026-12-29"),
      sha(NOW.toString(16)),
      sha("123456789"), sha("1234567890"),
      sha("qazwsx"), sha("arsenal"), sha("coffee"),
      sha("cookie"), sha("daniel123"),
      sha("qwerty12345"), sha("password12345"),
      sha("admin2026"), sha("dhaka2026"),
      sha("adda2027"), sha("test2026"),
      sha("welcome2026"), sha("bangladesh2026"),
      md5("test") + md5("test3"),
      md5("test") + md5("testa"),
      createHash("sha1").update("test").digest("hex") +
        createHash("sha1").update("test2")
          .digest("hex").slice(0, 24),
      createHash("ripemd160").update("test")
        .digest("hex") +
        createHash("ripemd160").update("test2")
          .digest("hex").slice(0, 24),
      createHash("sha224").update("test")
        .digest("hex") +
        createHash("sha224").update("testx")
          .digest("hex").slice(0, 8),
      "3316624790355399849114932736670686683927" +
        "088545589353597058682146",
      "1609437912434100374600759333226187639525" +
        "601354268517721912647891",
      "0477121254719662437295027903255115309200" +
        "128864190695864829865640",
    ]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, 0, hash);
    assert.ok(r.blockers.F01.includes(
      "artifact_hash_provider"), hash);
  }
  for (const hash of [sha(COMMIT + "@F01"),
      sha("F01@" + COMMIT), sha(COMMIT + "#F01"),
      sha(JSON.stringify(
        { feature: "F01", kind: "provider" }))]) {
    const r = evaluatePromotion(
      withHash("provider", hash), { now: NOW });
    assert.equal(r.eligibleCount, 55, hash);
  }
  for (const pin of [
      (md5("test") + md5("test3")).slice(0, 40),
      sha("arsenal").slice(0, 40),
      sha("123456789").slice(0, 40),
      "3316624790355399849114932736670686683927",
    ])
    assert.equal(emptyPromotionManifest(pin).commit,
      null, pin);
  assert.equal(emptyPromotionManifest(COMMIT).commit,
    COMMIT);
});

test("B75B-3 CLI mirrors checker: complete exits 0, chunk-4 copy exits 1, common-word pin exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b75-"));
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
  const chunk4 = Array.from({ length: 16 }, (_, k) =>
    (k % 2 ? HASH.device : HASH.ci)
      .slice(k * 4, k * 4 + 4)).join("");
  for (const e of copied.evidence)
    if (e.kind === "provider")
      e.artifactSha256 = chunk4;
  assert.equal(run(copied).status, 1);
  assert.equal(run(fresh,
    sha("arsenal").slice(0, 40)).status, 2);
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

test("B75B-4 config: more DDNS/request-bin/is-a/bare-ccSLD/template/fictional hosts, SaaS compounds, common/step/layout credentials, language/device client ids", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const issuer of [
      "https://adda-id.dnsexit.com",
      "https://adda-id.entrydns.net",
      "https://adda-id.webhookinbox.com",
      "https://adda-id.mockable.io",
      "https://adda-id.reqres.in",
      "https://adda-id.httpbingo.org",
      "https://adda-id.requestinspector.com",
      "https://adda-id.ddnss.de",
      "https://adda-id.spdyn.de",
      "https://adda-id.selfhost.eu",
      "https://adda-id.ipv64.de",
      "https://adda-id.no-ip.ca",
      "https://adda-id.changeip.org",
      "https://adda-id.is-a-chef.com",
      "https://adda-id.is-an-engineer.com",
      "https://adda-id.dyndns-at-home.com",
      "https://adda-id.dyndns-server.com",
      "https://com.cu", "https://com.gy",
      "https://com.ht", "https://com.kn",
      "https://com.lc", "https://com.pr",
      "https://com.sr", "https://com.vc",
      "https://org.cu", "https://co.gg",
      "https://id.text-goes-here.com",
      "https://id.logo-goes-here.com",
      "https://id.wakanda.com",
      "https://id.atlantis.com",
      "https://id.camelot.com",
      "https://id.narnia.com",
      "https://id.mordor.com",
      "https://id.asgard.com",
      "https://id.genovia.com",
      "https://id.freedonia.com",
      "https://id.elbonia.com",
      "https://id.latveria.com",
      "https://id.sokovia.com",
      "https://id.gotham.com",
      "https://id.metropolis.com",
    ])
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.dnsexit.com") }), true);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda-id.run.app" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://adda-id.netlify.app" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://brand.adda-app.com" }), false);
  assert.equal(refused({ ...PROD,
    DATABASE_URL: dbUrl("kX9-realistic-db-value-42",
      "db.internal") }), false);
  for (const secret of [
      "stripe-api-key-12345",
      "paypal-client-secret",
      "shopify-api-key-1234",
      "salesforce-api-key-1",
      "atlassian-api-token-1",
      "sentry-auth-token-12",
      "datadog-api-key-1234",
      "pagerduty-api-key-12",
      "vercel-api-token-123",
      "netlify-auth-token-1",
      "heroku-api-key-12345",
      "digitalocean-api-token",
      "manchester-135792468",
      "barcelona-135792468",
      "daniel-135792468",
      "qazwsx-1357924680",
      "asdfgh-1357924680",
      "realmadrid-135792468",
      "pyfgcrlaoeuidhtns123",
      "qwfpgjluyarstdhneio1",
      sha("arsenal"), sha("stripe-api-key"),
      md5("test") + md5("test3"),
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const id of [
      "swift-client", "java-client", "rust-client",
      "php-client", "ruby-client", "dotnet-client",
      "nextjs-client", "svelte-client", "ionic-client",
      "unity-client", "tv-client", "watch-client",
      "browser-client", "chrome-client",
      "swift-client-id",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_ID: id }), true, id);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET:
      "stripe-xk9m42-generated-value" }), false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: "stripe-api-key-12345" });
    assert.fail("compound secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes("stripe-api"));
  }
});

test("B75B-5 config: login/OAuth/mailbox/subdomain/query/header/JSON/labelled derived secret, parent encodings, vowel-stripped squash and wider DB reuse", () => {
  assert.equal(refused(PROD), false);
  assert.equal(refused(STAGING_SYNTHETIC), false);
  for (const secret of [
      sha("https://id.adda-app.com/login"),
      sha("https://id.adda-app.com/oauth/authorize"),
      sha("https://id.adda-app.com/oauth/token"),
      sha("mailto:support@adda-app.com"),
      sha("info@adda-app.com"),
      sha("hello@adda-app.com"),
      sha("sso.adda-app.com"),
      sha("accounts.adda-app.com"),
      sha("portal.adda-app.com"),
      sha("admin.adda-app.com"),
      sha("response_type=code&" +
        "client_id=adda-client-7f3"),
      sha("grant_type=client_credentials&" +
        "client_id=adda-client-7f3"),
      sha("Authorization: Bearer adda-client-7f3"),
      sha("bearer adda-client-7f3"),
      sha(JSON.stringify(
        { client_id: "adda-client-7f3" })),
      sha(JSON.stringify(
        { issuer: "https://id.adda-app.com" })),
      sha("client_id: adda-client-7f3"),
      sha("issuer=https://id.adda-app.com"),
      sha("domain=adda-app.com"),
      b32("adda-app.com"),
      Buffer.from("adda-app.com").toString("hex"),
      Buffer.from("adda-app.com").toString("base64"),
      "ddclnt7f3-424242",
    ])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
  for (const pw of [
      sha("https://id.adda-app.com/login"),
      "stripe-api-key-12345",
    ])
    assert.equal(refused({ ...PROD,
      DATABASE_URL: dbUrl(pw) }), true, pw);
  const shared = "kX9-realistic-shared-value-42";
  const atbash = (x) => x.replace(/[a-z]/g, (c) =>
    String.fromCharCode(219 - c.charCodeAt(0)));
  for (const secret of [
      atbash(shared.toLowerCase()
        .replace(/[^a-z0-9]/g, "")) + "-42",
      b32(shared).toLowerCase(),
      [...Buffer.from(shared).toString("hex")]
        .reverse().join(""),
      Buffer.from([...shared].reverse().join(""))
        .toString("base64"),
      sha(shared + "\n"),
      sha("secret:" + shared),
      createHmac("sha256", "secret").update(shared)
        .digest("hex"),
      createHmac("sha256", shared).update("adda")
        .digest("hex"),
      md5(shared) + md5(shared + "2"),
      createHash("sha1").update(shared).digest("hex") +
        createHash("sha1").update(shared + "x")
          .digest("hex").slice(0, 24),
      createHash("sha256").update(shared)
        .digest("base64").replace(/=+$/, ""),
      sha(shared).slice(0, 24),
      sha(shared).slice(-24),
      sha(shared).slice(8, 40),
      "[sha256]" + sha(shared),
      "sha256|" + sha(shared),
      "sha256-" + sha(shared),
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

test("B75B-6 auth contract and provider construction mirror B75-B config rules", async () => {
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract({
    ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/callback",
  }).ok, true);
  for (const issuer of [
      "https://adda-id.dnsexit.com",
      "https://adda-id.webhookinbox.com",
      "https://adda-id.is-a-chef.com",
      "https://com.cu",
      "https://id.text-goes-here.com",
      "https://id.wakanda.com",
    ])
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  for (const secret of [
      "stripe-api-key-12345", "manchester-135792468",
      sha("arsenal"), "realmadrid-135792468",
      sha("https://id.adda-app.com/login"),
      b32("adda-app.com"), "ddclnt7f3-424242",
    ])
    assert.equal(validateAuthContract({ ...PROD,
      OIDC_CLIENT_SECRET: secret }).ok, false, secret);
  assert.equal(validateAuthContract({ ...PROD,
    OIDC_CLIENT_ID: "swift-client" }).ok, false);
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
      { OIDC_ISSUER: "https://adda-id.dnsexit.com" },
      { OIDC_ISSUER: "https://adda-id.is-a-chef.com" },
      { OIDC_ISSUER: "https://com.cu" },
      { OIDC_ISSUER: "https://id.wakanda.com" },
      { OIDC_CLIENT_SECRET: "stripe-api-key-12345" },
      { OIDC_CLIENT_SECRET: sha("arsenal") },
      { OIDC_CLIENT_SECRET:
          sha("https://id.adda-app.com/login") },
      { OIDC_CLIENT_SECRET: b32("adda-app.com") },
      { OIDC_CLIENT_ID: "swift-client" },
    ])
    await assert.rejects(provider(false, { ...base, ...bad }),
      missing, JSON.stringify(Object.keys(bad)));
});
