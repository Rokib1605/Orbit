// B74-A adversarial: residual gaps beyond B73-A/B/C.
// Promotion checker accepted pair hashes in more
// separators/algorithms, HMAC pair forms, byte
// avg/min/max, eighth/nibble splices, xor-with-
// reversed, triple add/splice, more byte transforms
// and hash-of-hash forms, digit-extended template
// words, more constant digit strings and manifest-
// derived combos; config/auth/provider accepted
// request-bin/dynamic-DNS hosts, more fictional-
// company/template/bare-suffix/non-DNS hosts,
// provider/service credential compounds, wider
// generic client ids, digit-extended template-hash
// credentials (incl. ripemd160/sha224 forms), and
// Caesar/atbash/base32/registrable-domain/HMAC
// secrets derived from public values; the DB arm
// inherited the gaps. Fixtures synthetic; flags OFF,
// 0/56, production 48.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { evaluatePromotion, PROMOTION_FEATURES,
  PROMOTION_EVIDENCE_KINDS } from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";
import { validateAuthContract } from "../auth-ceremony.mjs";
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
const H = (algo, s, opts) =>
  createHash(algo, opts).update(s).digest("hex");
const sha = (s) => H("sha256", s);
const eligible = (hash) => evaluatePromotion(
  withHash("provider", hash), { now: NOW }).eligibleCount;

const PROD = {
  ADDA_MODE: "production", ADDA_IDP: "zitadel",
  DATABASE_URL: "postgres://adda:Xk9mQ2vR8tZp4wLn7sYd3f" +
    "@db.adda-app.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-app.com",
  OIDC_CLIENT_ID: "adda-client-7f3",
  OIDC_CLIENT_SECRET: "Qw7eR4tY9uI2oP5aS8dF3gH6jK1l",
  OIDC_REDIRECT_URI: "https://app.adda-app.com/callback",
  ADDA_APP_LINK_HOST: "app.adda-app.com",
};
const refused = (env) => {
  try { loadConfig(env); return false; }
  catch { return true; }
};
const LAB = {
  ADDA_MODE: "lab",
  OIDC_ISSUER: "https://issuer.adda.test",
  OIDC_CLIENT_ID: "client-123",
  OIDC_CLIENT_SECRET: "lab-secret-value-123456",
  OIDC_REDIRECT_URI: "https://app.adda.test/callback",
};
const providerRefused = async (env) => {
  try { await provider(false, env); return false; }
  catch (e) {
    return e?.code === "missing_config" ||
      e?.message === "missing_config";
  }
};

test("BA74-1 promotion: pair separator/algorithm/HMAC/arithmetic/splice, triple and byte-transform copies poison both kinds", () => {
  assert.equal(eligible(HASH.provider), 56);
  const ci = HASH.ci, dev = HASH.device;
  const cib = Buffer.from(ci, "hex");
  const devb = Buffer.from(dev, "hex");
  const ownb = Buffer.from(HASH.owner_approval, "hex");
  const copied = [
    sha(ci + "|" + dev), sha(ci + "_" + dev),
    sha(ci + ";" + dev),
    H("sha3-256", ci + dev), H("blake2s256", ci + dev),
    createHmac("sha256", ci).update(dev).digest("hex"),
    createHmac("sha256", dev).update(ci).digest("hex"),
    cib.map((b, i) => (b + devb[i]) >> 1).toString("hex"),
    cib.map((b, i) => Math.min(b, devb[i]))
      .toString("hex"),
    cib.map((b, i) => Math.max(b, devb[i]))
      .toString("hex"),
    [0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
      (k % 2 ? dev : ci).slice(k * 8, k * 8 + 8)).join(""),
    ci.slice(0, 32).split("").map((c, i) => c + dev[i])
      .join(""),
    cib.map((b, i) => b ^ devb[31 - i]).toString("hex"),
    cib.map((b, i) => (b + devb[i] + ownb[i]) % 256)
      .toString("hex"),
    ci.slice(0, 22) + dev.slice(22, 43) +
      HASH.owner_approval.slice(43),
    cib.map((b) => (b * 9) % 256).toString("hex"),
    cib.map((b) => (b * 11) % 256).toString("hex"),
    cib.map((b, i) => (b + i * i) % 256).toString("hex"),
    cib.map((b, i) => b ^ ((i * i) & 255))
      .toString("hex"),
    ci.split("").map((c, i) =>
      ((parseInt(c, 16) + 2 * i) % 16).toString(16))
      .join(""),
    cib.map((b, i) =>
      (b - cib[(i + 1) % 32] + 256) % 256).toString("hex"),
    cib.map((b, i) => b & cib[(i + 1) % 32])
      .toString("hex"),
    cib.map((b, i) => b | cib[(i + 1) % 32])
      .toString("hex"),
    cib.map((b, i) => {
      const n = (i % 7) + 1;
      return ((b >> n) | (b << (8 - n))) & 255;
    }).toString("hex"),
    createHmac("sha384", ci).update("provider")
      .digest("hex").slice(0, 64),
    sha("sha256=" + ci), sha("provider|" + ci),
    sha("provider_" + ci),
    H("md5", ci) + H("md5", ci + "4"),
    H("sha1", ci) + H("sha1", ci + "x2").slice(0, 24),
    H("ripemd160", ci) +
      H("ripemd160", ci + "1").slice(0, 24),
  ];
  for (const hash of copied)
    assert.equal(eligible(hash), 0, hash);
  const distinct24 = ci.split("").map((c, i) => i < 24
    ? ((parseInt(c, 16) + 8) % 16).toString(16) : c)
    .join("");
  assert.equal(eligible(distinct24), 56);
});

test("BA74-2 promotion: digit-extended template words, constants and derived combos are not evidence", () => {
  assert.equal(eligible(HASH.provider), 56);
  for (const hash of [
      sha("pass123456"), sha("hello2026"),
      sha("foobar123456"), sha("demo123456"),
      sha("qwertyuiop"), sha("asdf123456"),
      sha("cricket123"), sha("dhaka123"),
      sha("bangladesh123"),
      // Digits of Catalan/sqrt(8)/sqrt(10)/ln(3)/
      // log10(2)/1/e/pi^2 as a hash.
      "0915965594177219015054603514932384110774149374281672134266498119",
      "2828427124746190097603377448419396157139343750753896146353359475",
      "3162277660168379331998893544432718533719555139325216826857504852",
      "1098612288668109691395245236922525704647490557822749451734694333",
      "0301029995663981195213738894724493026768189881462108541310427461",
      "0367879441171442321595523770161460867445811131031767834507836801",
      "9869604401089358618834490999876151135313699407240790626413349376",
      sha("version:1:" + COMMIT),
      sha("provider@" + COMMIT), sha(COMMIT + "@provider"),
      sha("evidence:provider"),
      sha("provider:" + ISO + ":" + COMMIT),
      sha(String(NOW) + ":provider"),
      sha(JSON.stringify(
        { kind: "provider", result: "pass" })),
    ])
    assert.equal(eligible(hash), 0, hash);
});

test("BA74-3 config/auth/provider: request-bin/dynamic-DNS, fictional-company, template, bare-suffix and non-DNS hosts refused non-lab", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract(LAB).ok, true);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://lexcorp.adda-app.com" }), false);
  for (const host of [
      "x.requestcatcher.com", "x.hookbin.com",
      "x.putsreq.com", "x.mockbin.org", "x.noip.me",
      "x.ddns.me", "x.dyndns-home.com", "x.selfip.com",
      "x.homeunix.com", "x.is-a-geek.com",
      "x.doesntexist.com", "x.mine.nu", "x.ath.cx",
      "x.bounceme.net", "x.ddnsgeek.com",
      "id.lexcorp.com", "id.vault-tec.com",
      "id.blackmesa.com", "id.aperture.com",
      "id.massivedynamic.com", "id.vandelay.com",
      "id.kramerica.com", "id.spacely.com",
      "id.wonka.com", "id.vought.com", "id.bluth.com",
      "id.hogwarts.com", "id.westeros.com",
      "id.lorem-ipsum.com", "id.fill-in-name.com",
      "id.to-be-determined.com",
      "id.work-in-progress.com", "id.prototype.com",
      "com.py", "com.do", "com.hn", "com.ni", "com.sv",
      "com.pa", "co.ao", "com.mz", "com.na", "com.bw",
      "co.zm", "com.zw",
      "id.adda.sol", "id.adda.kred", "id.adda.luxe",
    ]) {
    const issuer = "https://" + host;
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  }
  for (const host of ["x.requestcatcher.com",
      "db.lexcorp.com", "x.noip.me"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      PROD.DATABASE_URL.replace("db.adda-app.com", host) }),
      true, host);
  assert.equal(await providerRefused({ ...PROD,
    OIDC_ISSUER: "https://x.requestcatcher.com" }), true);
  assert.equal(await providerRefused({ ...PROD,
    OIDC_ISSUER: "https://id.lexcorp.com" }), true);
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
});

test("BA74-4 config/auth/provider: provider/service compounds and wider generic client ids refused", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const secret of [
      "github-token-123", "gitlab-token-123",
      "google-client-secret", "microsoft-client-secret",
      "discord-bot-token", "telegram-bot-token",
      "twilio-auth-token", "sendgrid-api-key",
      "firebase-secret-1", "supabase-service-key",
      "cloudflare-api-key", "smtp-password-12",
      "vpn-secret-12345", "ldap-password-12",
      "saml-signing-key", "webauthn-secret-1",
      "fcm-server-key-1", "turn-credential-1",
      "kafka-password-1", "bot-token-123456",
      "deploy-token-123", "pipeline-secret-1",
      "runner-token-123",
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  for (const id of ["orbit-web-client", "adda-client-id",
      "zitadel-client-id", "logto-client-id",
      "adda-oidc-client", "adda-oauth-client",
      "adda-sso-client", "adda-auth-client", "the-client",
      "our-client", "live-client", "real-client",
      "official-client", "private-client",
      "internal-client", "partner-client",
      "customer-client", "user-client", "account-client",
      "tenant-client", "company-client", "team-client",
      "admin-client", "system-client", "platform-client",
      "gateway-client", "website-client", "device-client",
      "phone-client", "electron-client", "angular-client",
      "vue-client", "node-client", "python-client",
      "kotlin-client"]) {
    assert.equal(refused({ ...PROD, OIDC_CLIENT_ID: id }),
      true, id);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_ID: id }).ok, false, id);
  }
  assert.equal(await providerRefused({ ...PROD,
    OIDC_CLIENT_SECRET: "github-token-123" }), true);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "github-token-xk9mq2vR8tZp4" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client" }), false);
});

test("BA74-5 config/auth: digit-extended template-hash credentials incl. ripemd160/sha224 forms refused", () => {
  assert.equal(refused(PROD), false);
  for (const secret of [
      sha("pass123456"), sha("hello2026"),
      sha("foobar123456"), sha("demo123456"),
      sha("qwertyuiop"), sha("asdf123456"),
      sha("cricket123"), sha("dhaka123"),
      sha("bangladesh123"),
      H("sha3-256", "pass123456"),
      H("ripemd160", "secret") +
        H("ripemd160", "secret1").slice(0, 24),
      "ripemd160:" + H("ripemd160", "secret") +
        H("ripemd160", "secret1").slice(0, 24),
      H("sha224", "secret") +
        H("sha224", "secret").slice(0, 8),
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("xk9mq2-generated-value") }),
    false);
  try {
    loadConfig({ ...PROD,
      OIDC_CLIENT_SECRET: sha("pass123456") });
    assert.fail("template-hash secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes(sha("pass123456")));
  }
});

test("BA74-6 config/auth/provider: Caesar/atbash/base32/registrable/HMAC derived secrets and DB mirror refused", async () => {
  assert.equal(refused(PROD), false);
  const caesar = (s, n) => s.replace(/[a-z]/gi, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(
      b + (c.charCodeAt(0) - b + n) % 26);
  });
  const atbash = (s) => s.replace(/[a-z]/gi, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(
      b + 25 - (c.charCodeAt(0) - b));
  });
  const b32 = (x) => {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, val = 0, out = "";
    for (const byte of Buffer.from(x)) {
      val = (val << 8) | byte; bits += 8;
      while (bits >= 5) {
        out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
      }
    }
    if (bits) out += A[(val << (5 - bits)) & 31];
    return out;
  };
  const derived = [
    sha("adda-app.com"),
    sha(caesar("id.adda-app.com", 3)),
    sha(atbash("id.adda-app.com")),
    sha(caesar("id.adda-app.com", 13)),
    sha(b32("id.adda-app.com")),
    sha("secret=id.adda-app.com"),
    sha("www.id.adda-app.com"),
    sha("id.adda-app.com:8443"),
    sha("id.adda-app.com?client_id=adda-client-7f3"),
    createHmac("sha512", "id.adda-app.com")
      .update("adda-client-7f3").digest("hex").slice(0, 64),
    createHmac("sha256", "secret")
      .update("id.adda-app.com").digest("hex"),
    createHmac("sha256", "id.adda-app.com")
      .update("secret").digest("hex"),
    b32("moc.ppa-adda.di") + "-xk9mq2",
    caesar("mocppaaddadi", 3) + "-xk9mq2",
    "comaddaappid-xk9mq2",
    Buffer.from(caesar("id.adda-app.com", 3))
      .toString("hex"),
  ];
  for (const secret of derived) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  assert.equal(await providerRefused({ ...PROD,
    OIDC_CLIENT_SECRET: sha("adda-app.com") }), true);
  for (const pw of ["github-token-123", sha("pass123456"),
      sha("adda-app.com"),
      caesar("mocppaaddabd", 3) +
        "-xk9mq2"]) {
    assert.equal(refused({ ...PROD, DATABASE_URL:
      `postgres://adda:${pw}@db.adda-app.com:5432/adda` +
      "?sslmode=verify-full" }), true, pw);
  }
  // Disposable staging without a named IdP keeps its
  // synthetic fixtures (scope unchanged).
  assert.equal(refused({
    ADDA_MODE: "staging", ADDA_SYNTHETIC_DATA: "1",
    DATABASE_URL: "postgres://adda:secret@" +
      "db.adda-sec02-synthetic.com:5432/adda" +
      "?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "adda-client",
    OIDC_CLIENT_SECRET: "synthetic-secret-value-123",
    OIDC_REDIRECT_URI:
      "https://app.adda-sec02-synthetic.com/callback",
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
  }), false);
});
