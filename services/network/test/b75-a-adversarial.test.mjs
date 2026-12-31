// B75-A adversarial: residual gaps beyond B74-A/B/C.
// Promotion checker accepted pair hashes in more
// separators/algorithms, HMAC pair forms, reversed
// and weighted pair arithmetic, nibble pair forms,
// 4-hex splices, triple min/max/avg/splice/hash
// copies, more byte transforms and hash-of-hash
// forms, year/common template words, more constant
// digit strings and manifest-derived combos;
// config/auth/provider accepted more dynamic-DNS
// hosts, fictional-company/template/bare-suffix/
// non-DNS hosts, provider/generic credential
// compounds, wider generic client ids, template-
// hash credentials in pair/padded/plain/window
// forms, and pair/padded/HMAC/labelled/encoded/
// vowel-stripped secrets derived from public
// values; the DB arm inherited the gaps. Fixtures
// synthetic; flags OFF, 0/56, production 48.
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

test("BA75-1 promotion: pair separator/algorithm/HMAC/arithmetic, triple and byte-transform copies poison both kinds", () => {
  assert.equal(eligible(HASH.provider), 56);
  const ci = HASH.ci, dev = HASH.device;
  const own = HASH.owner_approval;
  const cib = Buffer.from(ci, "hex");
  const devb = Buffer.from(dev, "hex");
  const ownb = Buffer.from(own, "hex");
  const copied = [
    ...["~", "+", "=", "&", "?", "#", "@", "::", "--",
      "__", "\n", "\t"].map((sep) => sha(ci + sep + dev)),
    H("sha512-256", ci + dev),
    H("shake128", ci + dev, { outputLength: 32 }),
    H("shake256", ci + dev, { outputLength: 32 }),
    H("blake2b512", ci + dev).slice(0, 64),
    H("sha3-384", ci + dev).slice(0, 64),
    H("sha3-512", ci + dev).slice(0, 64),
    createHmac("sha512", ci).update(dev)
      .digest("hex").slice(0, 64),
    createHmac("sha384", ci).update(dev)
      .digest("hex").slice(0, 64),
    cib.map((b, i) => b & devb[31 - i]).toString("hex"),
    cib.map((b, i) => b | devb[31 - i]).toString("hex"),
    cib.map((b, i) => Math.ceil((b + devb[i]) / 2))
      .toString("hex"),
    cib.map((b, i) => (2 * b + devb[i]) % 256)
      .toString("hex"),
    cib.map((b, i) => (b + 2 * devb[i]) % 256)
      .toString("hex"),
    ci.split("").map((c, i) =>
      ((parseInt(c, 16) + parseInt(dev[i], 16)) % 16)
        .toString(16)).join(""),
    ci.split("").map((c, i) =>
      ((parseInt(c, 16) - parseInt(dev[i], 16) + 16) % 16)
        .toString(16)).join(""),
    Array.from({ length: 16 }, (_, k) =>
      (k % 2 ? dev : ci).slice(k * 4, k * 4 + 4)).join(""),
    cib.map((b, i) => Math.min(b, devb[i], ownb[i]))
      .toString("hex"),
    cib.map((b, i) => Math.max(b, devb[i], ownb[i]))
      .toString("hex"),
    cib.map((b, i) =>
      Math.floor((b + devb[i] + ownb[i]) / 3))
      .toString("hex"),
    ci.slice(0, 21) + dev.slice(21, 42) + own.slice(42),
    sha(ci + dev + own), sha(ci + ":" + dev + ":" + own),
    cib.map((b) => (b * 13) % 256).toString("hex"),
    cib.map((b) => (b * 15) % 256).toString("hex"),
    cib.map((b) => (b * 17) % 256).toString("hex"),
    cib.map((b, i) => b ^ ((7 * i) & 255))
      .toString("hex"),
    cib.map((b, i) => (b + 4 * i) % 256).toString("hex"),
    cib.map((b, i) => (b - 4 * i + 1024) % 256)
      .toString("hex"),
    ci.split("").map((c, i) =>
      ((parseInt(c, 16) + 3 * i) % 16).toString(16))
      .join(""),
    cib.map((b, i, a) =>
      (b - a[(i + 31) % 32] + 256) % 256).toString("hex"),
    sha("{" + ci + "}"), sha(ci + "!"),
    sha("artifact=" + ci), sha(ci + "?kind=provider"),
    H("md5", ci) + H("md5", ci + "5"),
    H("md5", ci) + H("md5", ci + "x3"),
    H("sha1", ci) + H("sha1", ci + "2").slice(0, 24),
    H("ripemd160", ci) +
      H("ripemd160", ci + "3").slice(0, 24),
  ];
  for (const hash of copied)
    assert.equal(eligible(hash), 0, hash);
  const distinct24 = ci.split("").map((c, i) => i < 24
    ? ((parseInt(c, 16) + 8) % 16).toString(16) : c)
    .join("");
  assert.equal(eligible(distinct24), 56);
});

test("BA75-2 promotion: year/common template words, constants and derived combos are not evidence", () => {
  assert.equal(eligible(HASH.provider), 56);
  for (const hash of [
      ...["password2026", "admin2026", "secret2026",
        "welcome2026", "qwerty2026", "letmein2026",
        "cricket", "dhaka", "bangladesh", "adda2025",
        "orbit2025", "password123456", "admin123456",
        "secret123456", "hello123456", "test123456",
        "demo2026", "sample2026", "michael123",
        "jennifer123", "arsenal123", "chelsea123",
        "coffee123", "cookie123", "strawberry",
        "yankees", "arsenal", "chelsea", "coffee",
        "cookie", "cricket123456", "dhaka2026",
        "bangladesh2026", "adda-app123", "provider123",
        "owner123", "device123", "review123",
        "evidence2026"].map(sha),
      // Digits of sqrt(11)/sqrt(12)/sqrt(13)/sqrt(14)/
      // sqrt(15)/ln(5)/ln(7)/log10(3)/e^2/(pi/2).
      "3316624790355399849114932736670686683927088545589353597058682146",
      "3464101615137754587054892683011744733885610507620761256111613958",
      "3605551275463989293119221267470495946251296573845246212710453056",
      "3741657386773941385583748732316549301756019807778726946303745467",
      "3872983346207416885179265399782399610832921705291590826587573766",
      "1609437912434100374600759333226187639525601354268517721912647891",
      "1945910149055313305105352743443179729637084729581861188459390149",
      "0477121254719662437295027903255115309200128864190695864829865640",
      "7389056098930650227230427460575007813180315570551847324087127822",
      "1570796326794896619231321691639751442098584699687552910487472296",
      sha("provider#" + COMMIT),
      sha("version=1:" + COMMIT),
      sha("v1:provider:" + COMMIT),
      sha("provider:" + COMMIT + ":pass"),
      sha("pass:provider:" + COMMIT),
      sha(COMMIT + ":provider:pass"),
      sha(ISO + "#provider"), sha("provider#" + ISO),
      sha(String(Math.floor(NOW / 1000)) + ":provider"),
      sha(JSON.stringify(
        { commit: COMMIT, kind: "provider" })),
      sha("provider=" + COMMIT),
    ])
    assert.equal(eligible(hash), 0, hash);
  // Feature-bound derivations poison only that feature.
  for (const hash of [sha("F01@provider"),
      sha("evidence:F01:provider"),
      sha(JSON.stringify({ feature: "F01",
        kind: "provider", result: "pass" }))])
    assert.equal(eligible(hash), 55, hash);
});

test("BA75-3 config/auth/provider: dynamic-DNS, fictional-company, template, bare-suffix and non-DNS hosts refused non-lab", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(PROD).ok, true);
  assert.equal(validateAuthContract(LAB).ok, true);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://momcorp.adda-app.com" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://id.synthetic.com.cu" }), false);
  for (const host of [
      "x.selfip.biz", "x.selfip.net", "x.homelinux.com",
      "x.homelinux.net", "x.dyndns.biz", "x.dyndns.info",
      "x.dyndns.tv", "x.gotdns.org", "x.is-a-chef.com",
      "x.is-an-engineer.com", "x.is-an-accountant.com",
      "x.dnsdojo.com", "x.dontexist.com", "x.doomdns.com",
      "x.dyndns-at-home.com", "x.dyndns-blog.com",
      "x.dyndns-free.com", "x.dyndns-ip.com",
      "x.dyndns-mail.com", "x.dyndns-office.com",
      "x.dyndns-remote.com", "x.dyndns-server.com",
      "x.dyndns-web.com", "x.getmyip.com",
      "x.requestbin.io", "x.mockbin.com",
      "x.webhook-test.com",
      "id.adventure-works.com", "id.tailspin.com",
      "id.wingtip.com", "id.proseware.com",
      "id.litware.com", "id.momcorp.com",
      "id.planet-express.com", "id.encom.com",
      "id.shinra.com", "id.robco.com", "id.nuka-cola.com",
      "id.rekall.com", "id.initrode.com",
      "id.prestige-worldwide.com", "id.krusty-burger.com",
      "id.genco.com", "id.momcorp-industries.com",
      "id.shinra-electric.com",
      "id.our-product.com", "id.the-product.com",
      "id.product-name-here.com",
      "id.service-name-here.com", "id.app-name-here.com",
      "id.fill-in-the-blank.com", "id.blank-name.com",
      "id.tbd-domain.com", "id.domain-tbd.com",
      "id.coming-soon-domain.com",
      "id.under-construction-domain.com",
      "id.generic-product.com", "id.default-product.com",
      "id.some-product.com", "id.any-product.com",
      "id.this-product.com", "id.my-own-product.com",
      "com.cu", "com.dz", "com.ma", "com.tn", "com.ly",
      "com.sd", "com.bb", "com.bz", "com.dm", "com.lc",
      "com.vc", "com.ag", "com.bs", "com.ky",
      "id.adda.hi", "id.adda.klever", "id.adda.pog",
      "id.adda.privacy", "id.adda.unstoppable",
      "id.adda.ti", "id.adda.badass",
    ]) {
    const issuer = "https://" + host;
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_ISSUER: issuer }).ok, false, issuer);
  }
  for (const host of ["x.selfip.biz", "db.momcorp.com",
      "x.dyndns.biz", "id.adda.hi"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      PROD.DATABASE_URL.replace("db.adda-app.com", host) }),
      true, host);
  assert.equal(await providerRefused({ ...PROD,
    OIDC_ISSUER: "https://x.selfip.biz" }), true);
  assert.equal(await providerRefused({ ...PROD,
    OIDC_ISSUER: "https://id.momcorp.com" }), true);
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok(fx && typeof fx.begin === "function");
});

test("BA75-4 config/auth/provider: provider/generic compounds and wider generic client ids refused", async () => {
  assert.equal(refused(PROD), false);
  assert.equal(validateAuthContract(LAB).ok, true);
  for (const secret of [
      "stripe-api-key-1", "anthropic-api-key",
      "linkedin-client-secret", "reddit-client-secret",
      "twitch-client-secret", "dropbox-api-secret",
      "salesforce-client-secret", "zendesk-api-token",
      "sentry-auth-token", "pagerduty-api-token",
      "atlassian-api-token", "jenkins-api-token",
      "netlify-auth-token", "vercel-token-123",
      "digitalocean-api-token", "whatsapp-api-token",
      "kerberos-password-1",
      "external-secret-1", "protected-secret-1",
      "confidential-secret-1", "sensitive-secret-1",
      "enterprise-secret-1", "corporate-secret-1",
      "organization-secret", "department-secret",
      "regional-secret-1", "digital-secret-1",
      "virtual-secret-1", "cloud-secret-123",
      "central-secret-1", "official-secret-1",
      "verified-secret-1", "trusted-secret-1",
      "approved-secret-1", "certified-secret-1",
      "authentic-secret-1",
    ]) {
    assert.equal(refused(
      { ...PROD, OIDC_CLIENT_SECRET: secret }),
      true, secret);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_SECRET: secret }).ok,
      false, secret);
  }
  for (const id of ["external-client", "protected-client",
      "enterprise-client", "corporate-client",
      "organization-client", "department-client",
      "regional-client", "global-client", "local-client",
      "remote-client", "online-client", "digital-client",
      "virtual-client", "cloud-client", "core-client",
      "central-client", "verified-client", "trusted-client",
      "approved-client", "certified-client",
      "sensitive-client", "critical-client",
      "authentic-client", "genuine-client",
      "adda-api-client", "orbit-api-client",
      "orbit-mobile-client", "zitadel-web-client",
      "logto-web-client", "external-client-id",
      "enterprise-client-id", "cloud-client-id"]) {
    assert.equal(refused({ ...PROD, OIDC_CLIENT_ID: id }),
      true, id);
    assert.equal(validateAuthContract(
      { ...PROD, OIDC_CLIENT_ID: id }).ok, false, id);
  }
  assert.equal(await providerRefused({ ...PROD,
    OIDC_CLIENT_SECRET: "stripe-api-key-1" }), true);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "stripe-api-key-xk9mq2vR8tZp4" }),
    false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_ID: "adda-client" }), false);
});

test("BA75-5 config/auth: template-hash credentials in pair/padded/plain/window forms refused", () => {
  assert.equal(refused(PROD), false);
  const b32hex = (x) => {
    const A = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
    let bits = 0, val = 0, out = "";
    for (const b of Buffer.from(x)) {
      val = (val << 8) | b; bits += 8;
      while (bits >= 5) {
        out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
      }
    }
    if (bits) out += A[(val << (5 - bits)) & 31];
    return out;
  };
  for (const secret of [
      sha("password2026"), sha("cricket"), sha("dhaka"),
      sha("bangladesh2026"),
      H("md5", "secret") + H("md5", "secret3"),
      H("sha1", "secret") +
        H("sha1", "secret3").slice(0, 24),
      H("ripemd160", "secret") +
        H("ripemd160", "secret3").slice(0, 24),
      H("sha3-224", "secret") +
        H("sha3-224", "secret").slice(0, 8),
      H("sha512-224", "secret") +
        H("sha512-224", "secret").slice(0, 8),
      "sha3-224:" + H("sha3-224", "secret") +
        H("sha3-224", "secret").slice(0, 8),
      b32hex("password123"),
      Buffer.from("321drowssap").toString("hex"),
      Buffer.from(Buffer.from("password123")
        .toString("base64")).toString("base64"),
      sha("secret").slice(-40), sha("secret").slice(4, 36),
      sha("secret").slice(12, 44), sha("secret").slice(0, 60),
      sha("secret").slice(0, 16),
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
      OIDC_CLIENT_SECRET: sha("password2026") });
    assert.fail("template-hash secret accepted");
  } catch (e) {
    assert.ok(!e.message.includes(sha("password2026")));
  }
});

test("BA75-6 config/auth/provider: pair/padded/HMAC/labelled/encoded derived secrets and DB mirror refused", async () => {
  assert.equal(refused(PROD), false);
  const host = "id.adda-app.com", parent = "adda-app.com",
    cid = "adda-client-7f3";
  const atbash = (s) => s.replace(/[a-z]/gi, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(
      b + 25 - (c.charCodeAt(0) - b));
  });
  const caesar = (s, n) => s.replace(/[a-z]/gi, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(
      b + (c.charCodeAt(0) - b + n) % 26);
  });
  const b32hex = (x) => {
    const A = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
    let bits = 0, val = 0, out = "";
    for (const b of Buffer.from(x)) {
      val = (val << 8) | b; bits += 8;
      while (bits >= 5) {
        out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
      }
    }
    if (bits) out += A[(val << (5 - bits)) & 31];
    return out;
  };
  const derived = [
    H("ripemd160", host) +
      H("ripemd160", host + "x").slice(0, 24),
    H("sha224", host) + H("sha224", host).slice(0, 8),
    H("sha3-224", host) + H("sha3-224", host).slice(0, 8),
    H("sha512-224", host) +
      H("sha512-224", host).slice(0, 8),
    H("md5", host) + H("md5", host + "x"),
    H("sha1", host) + H("sha1", host + "x").slice(0, 24),
    createHmac("sha384", host).update(cid)
      .digest("hex").slice(0, 64),
    createHmac("sha256", "password").update(host)
      .digest("hex"),
    createHmac("sha256", host).update("password")
      .digest("hex"),
    sha("password=" + host), sha("client_secret=" + host),
    sha("api_key=" + host), sha("token=" + host),
    sha("https://" + host + "/login"),
    sha("https://" + host + "/auth"),
    sha("https://" + host + "/oauth2/authorize"),
    sha(host + "/login"),
    sha(host + "/.well-known/openid-configuration"),
    sha("info@" + parent), sha("contact@" + parent),
    sha("hello@" + parent), sha("team@" + parent),
    sha("www." + parent + "/callback"),
    sha("auth." + parent + "/callback"),
    b32hex([...host].reverse().join("")) + "-xk9mq2",
    Buffer.from(atbash(host)).toString("hex"),
    Buffer.from(caesar(host, 3)).toString("base64"),
    Buffer.from(Buffer.from(host).toString("base64"))
      .toString("base64"),
    host.replace(/[^a-z0-9]/g, "")
      .replace(/[aeiou]/g, "") + "-xk9mq2vR8",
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
    OIDC_CLIENT_SECRET:
      H("ripemd160", host) +
        H("ripemd160", host + "x").slice(0, 24) }), true);
  for (const pw of ["stripe-api-key-1", sha("password2026"),
      H("ripemd160", "db.adda-app.com") +
        H("ripemd160", "db.adda-app.comx").slice(0, 24)]) {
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
