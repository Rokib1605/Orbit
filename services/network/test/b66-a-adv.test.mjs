// B66-A adversarial residual over the B65 surfaces:
// promotion sentinel-hex completion (period > 16,
// empty-string hashes, commit embedded in an artifact
// hash), canonical provider hosts (reserved TLDs,
// digit/hyphen/single-char TLD, label/host length),
// placeholder credentials (long-period repeats,
// placeholder word + digit suffix), MLS adapter
// forbidden-key name variants, and mls.mjs inherited
// extra keys. Fixtures synthetic; flags OFF, 0/56
// promoted, production 48 unchanged, no real
// PG/CI/device/provider/crypto claim.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePromotion, emptyPromotionManifest,
  PROMOTION_FEATURES, PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";
import { loadConfig } from "../config.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { mlsService } from "../mls.mjs";

const NOW = Date.UTC(2026, 11, 29);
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
const manifest = (commit = COMMIT, hash = HASH) => ({
  version: 1, commit, generatedAt: ISO,
  evidence: PROMOTION_FEATURES.flatMap((feature) =>
    PROMOTION_EVIDENCE_KINDS.map((kind) => ({
      feature, kind, result: "pass", commit,
      artifactSha256: hash[kind], capturedAt: ISO,
      environment: ENV[kind], synthetic: false }))) });
const CLI = fileURLToPath(new URL(
  "../../../scripts/promotion-evidence-check.mjs",
  import.meta.url));

test("BA66-1 promotion sentinel: long period, empty hash, embedded commit", () => {
  const clean = evaluatePromotion(manifest(),
    { now: NOW, expectedCommit: COMMIT });
  assert.equal(clean.verdict, "eligible_for_owner_promotion");
  assert.equal(clean.eligibleCount, 56);
  assert.equal(clean.promotedCount, 0);
  // B65-B capped the period scan at 16: a 20-hex chunk
  // repeated as the commit, or a 32-hex half repeated
  // as an artifact hash, was still eligible 56.
  const c20 = "4672c18a88586bc74d45".repeat(2);
  assert.equal(evaluatePromotion(manifest(c20),
    { now: NOW }).eligibleCount, 0);
  assert.equal(emptyPromotionManifest(c20).commit, null);
  const h32 = "111966f3307173a69adf5faef29a843b".repeat(2);
  const hr = evaluatePromotion(
    manifest(COMMIT, { ...HASH, provider: h32 }),
    { now: NOW });
  assert.equal(hr.eligibleCount, 0);
  assert.ok(hr.blockers.F01.includes("artifact_hash_provider"));
  // The canonical empty-string hashes are template
  // sentinels exactly like all-zero.
  const emptySha1 = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
  assert.equal(evaluatePromotion(manifest(emptySha1),
    { now: NOW }).eligibleCount, 0);
  assert.equal(emptyPromotionManifest(emptySha1).commit, null);
  const emptySha256 =
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  assert.equal(evaluatePromotion(manifest(COMMIT,
    { ...HASH, provider: emptySha256 }),
    { now: NOW }).eligibleCount, 0);
  // B65-B refused an artifact hash starting with the
  // commit; the commit embedded at an offset (or
  // reversed) is the same derived placeholder.
  for (const derived of [
      "abcd" + COMMIT + "1234567890abcdef1234",
      [...COMMIT].reverse().join("") +
        "1234567890abcdef12345678"]) {
    assert.equal(derived.length, 64);
    const r = evaluatePromotion(manifest(COMMIT,
      { ...HASH, device: derived }), { now: NOW });
    assert.equal(r.eligibleCount, 0, derived);
    assert.ok(r.blockers.F01.includes("artifact_hash_device"));
  }
  // The CLI pin inherits the sentinel refusal.
  const dir = mkdtempSync(join(tmpdir(), "b66a-"));
  const file = join(dir, "manifest.json");
  const m = manifest();
  const nowIso = new Date().toISOString();
  m.generatedAt = nowIso;
  for (const e of m.evidence) e.capturedAt = nowIso;
  writeFileSync(file, JSON.stringify(m));
  const run = (pin) => spawnSync(process.execPath,
    [CLI, file, "--commit", pin],
    { encoding: "utf8", timeout: 10_000 }).status;
  assert.equal(run(c20), 2);
  assert.equal(run(emptySha1), 2);
  assert.equal(run(COMMIT), 0);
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

test("BA66-2 provider hosts: reserved TLD, TLD shape, label/host length", () => {
  assert.equal(refused(PROD), false);
  // Reserved/special-use TLDs are not real provider
  // hosts: phones cannot resolve them as a public IdP
  // or App Link (B65-B canonical-host class).
  for (const issuer of [
      "https://id.adda-app.local",
      "https://id.corp.internal",
      "https://id.adda-app.onion",
      "https://id.adda-app.home",
      "https://id.adda-app.lan",
      "https://id.adda-app.corp",
      "https://id.adda-app.intranet",
      "https://id.adda-app.alt",
      "https://id.adda-app.arpa",
      // A real TLD is alpha-only (or xn--): digit,
      // hyphen or single-char final labels cannot be one.
      "https://id.adda-app.c0m",
      "https://id.adda-app.c-m",
      "https://id.adda-app.c",
      // DNS label/host length limits.
      `https://${"a".repeat(64)}.adda-app.com`,
      `https://${"b".repeat(63)}.${"c".repeat(63)}` +
        `.${"d".repeat(63)}.${"e".repeat(63)}.com`,
    ]) {
    assert.equal(refused({ ...PROD, OIDC_ISSUER: issuer }),
      true, issuer);
  }
  for (const host of ["app.adda-app.local",
      "app.adda-app.internal", "app.adda-app.c0m",
      "app.adda-app.c-m",
      `${"a".repeat(64)}.adda-app.com`]) {
    assert.equal(refused({ ...PROD,
      ADDA_APP_LINK_HOST: host,
      OIDC_REDIRECT_URI: `https://${host}/callback` }),
      true, host);
  }
  // Disposable staging without a named IdP keeps its
  // synthetic fixtures, and a private DB host is not a
  // provider host (placeholder rule scope unchanged).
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

test("BA66-3 placeholder credentials: long period, word+digit suffix", () => {
  assert.equal(refused(PROD), false);
  // B65-B capped the credential period scan at 8.
  for (const secret of ["password123password123",
      "letmein123letmein123", "qwerty123qwerty123"]) {
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret.length);
  }
  // A known placeholder word with only a digit/
  // separator suffix is the same template shape.
  for (const patch of [
      { OIDC_CLIENT_SECRET: "placeholder123456" },
      { OIDC_CLIENT_SECRET: "password12345678" },
      { OIDC_CLIENT_ID: "test-123456" },
      { OIDC_CLIENT_ID: "placeholder-1" },
      { OIDC_CLIENT_ID: "your-client-id-1" },
    ]) {
    assert.equal(refused({ ...PROD, ...patch }), true,
      JSON.stringify(Object.keys(patch)));
  }
  // A real-shaped secret merely containing a word is
  // not refused.
  assert.equal(refused({ ...PROD,
    OIDC_CLIENT_SECRET: "secretary-bird-42-random" }), false);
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

test("BA66-4 adapter forbidden keys: name variants refused", async () => {
  // B65-C refused the exact documented names; case,
  // separator and suffix variants of the same
  // plaintext/key-material fields were accepted and
  // silently ignored at the boundary.
  for (const key of ["PrivateKey", "private_key",
      "PLAIN_TEXT", "secret", "exporter_secret",
      "keyMaterial2", "sharedSecret"]) {
    let calls = 0;
    const inner = fakeLibrary().createGroup;
    const a = adapter({ createGroup: async (arg) => {
      calls++; return inner(arg);
    } });
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), [key]: "secret" }),
      code("invalid_request"), key);
    assert.equal(calls, 0, key);
  }
  // Inherited variant on args, and a variant on a
  // library result / welcome entry.
  const inherited = Object.create({ private_key: "secret" });
  Object.assign(inherited,
    { roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(adapter().createGroup(inherited),
    code("invalid_request"));
  const b = adapter({ createGroup: async () => ({ epoch: 0,
    commit: blob("c0"), welcomes: [], private_key: "secret" }) });
  await assert.rejects(b.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) }), code("unavailable"));
  const c = adapter({ createGroup: async () => ({ epoch: 0,
    commit: blob("c0"),
    welcomes: [{ deviceId: uuid(3), welcome: blob("w"),
      PlainText: "secret" }] }) });
  await assert.rejects(c.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
    code("unavailable"));
  // encrypt's exact plaintext stays the one intended
  // input; an alias beside it is still refused.
  const d = adapter();
  await d.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) });
  await assert.rejects(d.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi", plain_text: "x" }),
    code("invalid_request"));
  const sealed = await d.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi" });
  assert.equal(sealed.ciphertext, blob("ct-bytes"));
  const opened = await d.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0,
    ciphertext: sealed.ciphertext });
  assert.equal(opened.plaintext, "hello");
});

test("BA66-5 mls exact shape: inherited extras refused", async () => {
  // B65-C made allowed-keys exact over own keys
  // (non-enumerable/symbol); an extra inherited from
  // the prototype still laundered past the shape check
  // and reached the transaction.
  let tx = 0;
  const svc = mlsService(
    { transaction: async () => { tx++; return "TX"; } },
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }),
    () => 1_700_000_000_000);
  const pkg = { package: blob("key-package"), ttlMinutes: 60,
    credentialThumbprint: "a".repeat(43) };
  const inherited = Object.create({ plaintext: "secret" });
  Object.assign(inherited, pkg);
  await assert.rejects(
    svc.registerKeyPackage("access", inherited),
    code("invalid_request"));
  const inheritedSymbol = Object.create({ [Symbol("x")]: 1 });
  Object.assign(inheritedSymbol, pkg);
  await assert.rejects(
    svc.registerKeyPackage("access", inheritedSymbol),
    code("invalid_request"));
  assert.equal(tx, 0, "shapeless data reached transaction");
  assert.equal(await svc.registerKeyPackage("access", pkg),
    "TX");
  assert.equal(tx, 1);
});
