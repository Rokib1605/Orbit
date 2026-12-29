// B67-A adversarial residual over the B66 surfaces:
// promotion derived/template artifact hashes, config
// provider hosts (example ccSLD, non-DNS TLDs, invalid
// punycode labels), config placeholder credentials
// (separator-squashed weak words, keyboard-column walks,
// client-id-derived secret), auth-ceremony/provider
// parity with the B66 config rules (their local copies
// lagged: reserved TLDs, canonical TLD/label limits,
// placeholder phrases/sequences, secret==client id),
// and MLS adapter compound/symbol forbidden keys.
// Fixtures synthetic; flags OFF, 0/56 promoted,
// production 48 unchanged, no real
// PG/CI/device/provider/crypto claim.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { evaluatePromotion, emptyPromotionManifest,
  PROMOTION_FEATURES, PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";
import { validateAuthContract } from "../auth-ceremony.mjs";
import { provider } from "../../identity/provider.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";

const NOW = Date.UTC(2026, 11, 29);
const ISO = new Date(NOW).toISOString();
const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5";
const ENV = { real_postgres: "real_postgres", ci: "ci",
  device: "physical_device", provider: "provider",
  owner_approval: "owner", security_review: "review" };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const sha1 = (s) => createHash("sha1").update(s).digest("hex");
const HASH = Object.fromEntries(PROMOTION_EVIDENCE_KINDS
  .map((k, i) => [k, sha256(`artifact-${k}-${i}`)]));
const manifest = (hash = HASH, commit = COMMIT) => ({
  version: 1, commit, generatedAt: ISO,
  evidence: PROMOTION_FEATURES.flatMap((feature) =>
    PROMOTION_EVIDENCE_KINDS.map((kind) => ({
      feature, kind, result: "pass", commit,
      artifactSha256: hash[kind], capturedAt: ISO,
      environment: ENV[kind], synthetic: false }))) });

test("BA67-1 promotion: derived/template hashes refused", () => {
  const clean = evaluatePromotion(manifest(),
    { now: NOW, expectedCommit: COMMIT });
  assert.equal(clean.verdict, "eligible_for_owner_promotion");
  assert.equal(clean.eligibleCount, 56);
  assert.equal(clean.promotedCount, 0);
  // An artifact hash anyone can derive from the manifest
  // itself (sha256 of the commit / feature / kind), a
  // canonical template-vector hash, or the commit with
  // its bytes reversed is a filled placeholder, not an
  // artifact pointer (B66-A embedded-commit class).
  const byteReversed = COMMIT.match(/../g).reverse().join("") +
    "1234567890abcdef12345678";
  for (const derived of [sha256(COMMIT), sha256("provider"),
      sha256("test"), sha256("abc"), byteReversed]) {
    const r = evaluatePromotion(manifest(
      { ...HASH, provider: derived }), { now: NOW });
    assert.equal(r.eligibleCount, 0, derived.slice(0, 16));
    assert.ok(r.blockers.F01.includes("artifact_hash_provider"));
  }
  // sha256("F01:provider") poisons only F01's slot.
  const one = evaluatePromotion(manifest(
    { ...HASH, provider: sha256("F01:provider") }),
    { now: NOW });
  assert.equal(one.eligibleCount, 55);
  assert.ok(one.blockers.F01.includes("artifact_hash_provider"));
  // Template-vector SHA-1s are not a real commit either.
  for (const c of [sha1("test"), sha1("abc"), sha1("0")]) {
    assert.equal(evaluatePromotion(manifest(HASH, c),
      { now: NOW }).eligibleCount, 0, c.slice(0, 16));
    assert.equal(emptyPromotionManifest(c).commit, null);
  }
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

test("BA67-2 config hosts: example ccSLD, non-DNS TLD, punycode", () => {
  assert.equal(refused(PROD), false);
  for (const issuer of [
      // RFC 2606 example under a ccTLD second-level
      // domain is reserved exactly like example.com.
      "https://id.example.co.uk",
      "https://id.example.org.uk",
      "https://id.example.com.au",
      // Non-DNS naming systems / private naming: no
      // public CA or App-Link verification can succeed.
      "https://id.adda-app.bit",
      "https://id.adda-app.eth",
      "https://id.adda-app.private",
      // Invalid punycode labels never resolve as written.
      "https://id.xn--a.com",
      "https://xn--a.adda-app.com",
    ]) {
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  }
  for (const host of ["app.example.co.uk",
      "app.adda-app.eth", "app.xn--a.com"]) {
    assert.equal(refused({ ...PROD,
      ADDA_APP_LINK_HOST: host,
      OIDC_REDIRECT_URI: `https://${host}/callback` }),
      true, host);
  }
  // A genuine punycode label stays accepted; B67-B
  // integrator superset refuses a template "example"
  // label anywhere; disposable staging
  // synthetic fixtures are untouched.
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://xn--n3h.adda-app.com" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_ISSUER: "https://example.adda-app.com" }), true);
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

test("BA67-3 config credentials: squashed weak, column walk, derived", () => {
  assert.equal(refused(PROD), false);
  for (const patch of [
      // Separator-squashed weak word + digits.
      { OIDC_CLIENT_SECRET: "let-me-in-123456" },
      { OIDC_CLIENT_SECRET: "pass-word-123456" },
      // Keyboard-column walk.
      { OIDC_CLIENT_SECRET: "1qaz2wsx3edc4rfv" },
      // Secret derived from the public client id.
      { OIDC_CLIENT_SECRET: "adda-client-7f3-123" },
      { OIDC_CLIENT_SECRET: "adda_client_7f3" },
    ]) {
    assert.equal(refused({ ...PROD, ...patch }), true,
      JSON.stringify(Object.keys(patch)));
  }
  // A real-shaped secret merely containing a word, and a
  // secret sharing only a prefix word with the client
  // id, stay accepted.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "secretary-bird-42-random" }), false);
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "adda-client-9z8-random-value" }),
    false);
});

const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123",
  OIDC_REDIRECT_URI:
    "https://app.adda-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-synthetic.com",
};

test("BA67-4 auth/provider parity with B66 config rules", async () => {
  assert.equal(validateAuthContract(REAL).ok, true);
  // The auth-ceremony re-check and direct provider()
  // construction carried pre-B66 copies of the host /
  // credential rules: reserved TLDs, digit/single-char
  // TLDs, over-length labels and placeholder
  // phrase/sequence credentials passed both.
  for (const bad of [
      { OIDC_ISSUER: "https://id.adda-synthetic.local" },
      { OIDC_ISSUER: "https://id.corp.internal" },
      { OIDC_ISSUER: "https://id.adda-synthetic.onion" },
      { OIDC_ISSUER: "https://id.example.co.uk" },
      { OIDC_ISSUER: "https://id.adda-synthetic.c0m" },
      { OIDC_ISSUER: "https://id.adda-synthetic.c" },
      { OIDC_ISSUER:
        `https://${"a".repeat(64)}.adda-synthetic.com` },
      { OIDC_ISSUER: "https://id.xn--a.com" },
      { OIDC_REDIRECT_URI:
          "https://app.adda-synthetic.local/auth/callback",
        ADDA_APP_LINK_HOST: "app.adda-synthetic.local" },
      { OIDC_REDIRECT_URI:
          "https://app.adda-synthetic.c0m/auth/callback",
        ADDA_APP_LINK_HOST: "app.adda-synthetic.c0m" },
      { OIDC_CLIENT_SECRET: "placeholder123456" },
      { OIDC_CLIENT_SECRET: "password123password123" },
      { OIDC_CLIENT_SECRET: "please-change-me-123" },
      { OIDC_CLIENT_SECRET: "1234567890123456" },
      { OIDC_CLIENT_SECRET: "let-me-in-123456" },
      { OIDC_CLIENT_ID: "test-123456" },
      { OIDC_CLIENT_ID: "adda-android-123456",
        OIDC_CLIENT_SECRET: "adda-android-123456" },
    ]) {
    assert.equal(validateAuthContract({ ...REAL, ...bad }).ok,
      false, JSON.stringify(Object.keys(bad)));
  }
  // Lab synthetic shapes preserved.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "lab-secret-value-123",
    OIDC_REDIRECT_URI: "https://app.adda.test/auth/callback",
  }).ok, true);
  // provider(): local missing_config before discovery
  // (port 9 + 50 ms guard bound any pre-fix attempt).
  const opts = { discoveryGuard: { timeoutMs: 50 } };
  const base = { ADDA_MODE: "production",
    OIDC_ISSUER: "https://id.adda-synthetic.com:9",
    OIDC_CLIENT_ID: "adda-android",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" };
  for (const bad of [
      { OIDC_ISSUER: "https://id.adda-synthetic.local:9" },
      { OIDC_ISSUER: "https://id.adda-synthetic.c0m:9" },
      { OIDC_ISSUER: "https://id.example.co.uk:9" },
      { OIDC_CLIENT_SECRET: "placeholder123456" },
      { OIDC_CLIENT_SECRET: "1234567890123456" },
      { OIDC_CLIENT_ID: "adda-android-123456",
        OIDC_CLIENT_SECRET: "adda-android-123456" },
    ]) {
    await assert.rejects(provider(false, { ...base, ...bad },
      opts), { message: "missing_config" },
      JSON.stringify(Object.keys(bad)));
  }
  const fx = await provider(true, { ADDA_MODE: "lab" });
  assert.ok((await fx.begin(
    "https://client.invalid/orbit/callback", "Maya")).url);
});

const code = (c) => (e) => e?.code === c;
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const fakeLibrary = (overrides = {}) => ({
  name: "test-double", version: "0.0.0", ciphersuite: 1,
  createGroup: async ({ memberDeviceIds }) => ({ epoch: 0,
    commit: blob("c0"),
    welcomes: memberDeviceIds.map((d) =>
      ({ deviceId: d, welcome: blob("w" + d) })) }),
  addMembers: async ({ epoch, deviceIds }) => ({ epoch: epoch + 1,
    commit: blob("ca"),
    welcomes: deviceIds.map((d) =>
      ({ deviceId: d, welcome: blob("w" + d) })) }),
  removeMembers: async ({ epoch }) =>
    ({ epoch: epoch + 1, commit: blob("cr"), welcomes: [] }),
  update: async ({ epoch }) =>
    ({ epoch: epoch + 1, commit: blob("cu"), welcomes: [] }),
  processWelcome: async ({ deviceId }) =>
    ({ epoch: 3, roster: [deviceId] }),
  encrypt: async ({ epoch }) =>
    ({ epoch, ciphertext: blob("ct-bytes") }),
  decrypt: async () => ({ plaintext: "hello" }),
  ...overrides,
});
const adapter = (overrides) => mlsGroupLifecycle(
  { enabled: true, library: fakeLibrary(overrides) });

test("BA67-5 adapter forbidden keys: compounds and symbols", async () => {
  // B66-A judged the whole normalized name; compound
  // names embedding the same plaintext/key-material
  // stems, and symbol keys describing them, were
  // accepted and silently ignored.
  for (const key of ["myPrivateKey", "privateKeyMaterial",
      "plainTextBytes", "secretBytes", "initSecret",
      "joinerSecret", "epochKey", "encryptionKey",
      "masterKey", "apiKey", "authToken", "bearerToken",
      "credential", "seedPhrase", "exporter",
      Symbol("privateKey")]) {
    let calls = 0;
    const inner = fakeLibrary().createGroup;
    const a = adapter({ createGroup: async (arg) => {
      calls++; return inner(arg);
    } });
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), [key]: "x" }),
      code("invalid_request"), String(key));
    assert.equal(calls, 0, String(key));
  }
  // Compound variant on a library result is unavailable,
  // no half-created group.
  const b = adapter({ createGroup: async () => ({ epoch: 0,
    commit: blob("c0"), welcomes: [], initSecret: "x" }) });
  await assert.rejects(b.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) }), code("unavailable"));
  assert.throws(() => b.state(uuid(1)), code("unavailable"));
  // Plain encrypt/decrypt still work; a compound alias
  // beside encrypt's exact plaintext is still refused.
  const d = adapter();
  await d.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) });
  await assert.rejects(d.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi",
    plainTextBytes: "x" }), code("invalid_request"));
  const sealed = await d.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi" });
  const opened = await d.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0,
    ciphertext: sealed.ciphertext });
  assert.equal(opened.plaintext, "hello");
});
