// B68-A adversarial residual slice (promotion transformed
// cross-kind reuse + derived/template hashes, config DB
// placeholder parity + secret derived from public values,
// auth/provider B67-B parity, MLS nested/compound forbidden
// keys). Fixtures synthetic; flags OFF, 0/56, production 48.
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

const sha = (s) => createHash("sha256").update(s).digest("hex");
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
const manifest = (fn) => ({
  version: 1, commit: COMMIT, generatedAt: ISO,
  evidence: PROMOTION_FEATURES.flatMap((feature) =>
    PROMOTION_EVIDENCE_KINDS.map((kind) => ({
      feature, kind, result: "pass", commit: COMMIT,
      artifactSha256: fn ? fn(feature, kind) : HASH[kind],
      capturedAt: ISO, environment: ENV[kind],
      synthetic: false }))) });
const providerHash = (fn) => manifest(
  (f, k) => k === "provider" ? fn(f, k) : HASH[k]);
const clean56 = () => {
  const r = evaluatePromotion(manifest(), { now: NOW });
  assert.equal(r.eligibleCount, 56);
  assert.equal(r.promotedCount, 0);
};

test("BA68-1 transformed cross-kind artifact reuse poisons both kinds", () => {
  clean56();
  // B67-B refused exact/near-duplicate cross-kind hashes;
  // the same copied CI hash reversed, byte-reversed,
  // nibble-swapped or rotated, claiming provider proof,
  // was eligible 56.
  const rev = [...HASH.ci].reverse().join("");
  const byteRev = HASH.ci.match(/../g).reverse().join("");
  const nib = HASH.ci.replace(/(.)(.)/g, "$2$1");
  const rot = (n) => HASH.ci.slice(n) + HASH.ci.slice(0, n);
  for (const h of [rev, byteRev, nib, rot(1), rot(32)]) {
    const r = evaluatePromotion(providerHash(() => h),
      { now: NOW });
    assert.equal(r.eligibleCount, 0, h);
    assert.ok(r.blockers.F01.includes(
      "artifact_reuse_provider"), h);
    assert.ok(r.blockers.F01.includes("artifact_reuse_ci"), h);
  }
});

test("BA68-2 derived/template artifact hashes beyond B67 forms", () => {
  clean56();
  // Hashes anyone can derive from the manifest itself in
  // other join orders / from its timestamps, a double
  // hash of the commit, and a one-digit tweak of a
  // derived hash were eligible 56.
  const tweak = (h) => (h[0] === "0" ? "1" : "0") + h.slice(1);
  for (const fn of [
      (f, k) => sha(`${k}:${f}`),
      (f, k) => sha(f + k),
      (f, k) => sha(`${COMMIT}:${k}`),
      (f) => sha(COMMIT + f),
      () => sha(ISO),
      () => sha(sha(COMMIT)),
      () => tweak(sha(COMMIT)),
      () => sha("hello"),
      () => sha("secret"),
      () => sha("evidence"),
    ]) {
    const r = evaluatePromotion(providerHash(fn), { now: NOW });
    assert.equal(r.eligibleCount, 0);
    assert.ok(r.blockers.F01.includes("artifact_hash_provider"));
  }
  // A truncated template hash as the commit likewise.
  const c = sha("hello").slice(0, 40);
  const m = manifest();
  m.commit = c;
  for (const e of m.evidence) e.commit = c;
  assert.equal(evaluatePromotion(m, { now: NOW })
    .eligibleCount, 0);
  assert.equal(emptyPromotionManifest(c).commit, null);
});

const PROD = {
  ADDA_MODE: "production",
  DATABASE_URL:
    "postgres://adda:DbPass-9f3kQ7xZ2m@db.adda-app.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-app.com",
  OIDC_CLIENT_ID: "adda-client-7f3",
  OIDC_CLIENT_SECRET: "Xk9Qm2Zp7Lw4Rt8Nv3Hs6Yb1",
  OIDC_REDIRECT_URI: "https://app.adda-app.com/callback",
  ADDA_IDP: "zitadel",
  ADDA_APP_LINK_HOST: "app.adda-app.com",
  ADDA_REGISTRATION: "closed",
};
const refused = (env) => {
  try { loadConfig(env); return false; }
  catch (e) { return e.code === "invalid_config"; }
};

test("BA68-3 config DATABASE_URL full placeholder parity", () => {
  assert.equal(refused(PROD), false);
  // B67-B gave the database a narrower placeholder rule
  // than the OIDC credentials: squashed-weak, keyboard/
  // descending-sequence, example-UUID and my-/demo-
  // passwords, bare-public-suffix and non-DNS hosts, and
  // template users validated in production.
  for (const pw of ["let-me-in-123456", "1qaz2wsx3edc4rfv",
      "zyxwvutsrqponmlk",
      "123e4567-e89b-12d3-a456-426614174000",
      "my-password-12345", "demo-password-123",
      "placeholder123456", "qwertyuiopasdfgh"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      `postgres://adda:${pw}@db.adda-app.com:5432/adda?sslmode=verify-full` }),
      true, pw);
  for (const host of ["github.io", "co.uk", "appspot.com",
      "db.onion", "db.bit", "db.eth"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      `postgres://adda:DbPass-9f3kQ7xZ2m@${host}:5432/adda?sslmode=verify-full` }),
      true, host);
  for (const user of ["your-user", "placeholder", "example",
      "my-user"])
    assert.equal(refused({ ...PROD, DATABASE_URL:
      `postgres://${user}:DbPass-9f3kQ7xZ2m@db.adda-app.com:5432/adda?sslmode=verify-full` }),
      true, user);
  // Private DB host and disposable-staging synthetic
  // fixtures stay accepted (B67-B scope preserved).
  assert.equal(refused({ ...PROD, DATABASE_URL:
    "postgres://adda:DbPass-9f3kQ7xZ2m@db.internal:5432/adda?sslmode=verify-full" }),
    false);
  assert.equal(refused({
    ADDA_MODE: "staging",
    DATABASE_URL:
      "postgres://adda:synthetic@db.example.invalid:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
  }), false);
});

test("BA68-4 config secret derived from public client id / host", () => {
  assert.equal(refused(PROD), false);
  // B67-A/B refused raw containment and squashed
  // equality/prefix+digits; a separator-resquashed client
  // id embedded mid-secret, its reverse, or the public
  // issuer/App-Link host as the secret passed production.
  for (const secret of ["zz-addaclient7f3-zz99",
      "3f7-tneilc-adda-123456",
      "id.adda-app.com-1234",
      "app.adda-app.com-9876"])
    assert.equal(refused({ ...PROD,
      OIDC_CLIENT_SECRET: secret }), true, secret);
});

const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b68-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "Xk9Qm2Zp7Lw4Rt8Nv3Hs6Yb1",
  OIDC_REDIRECT_URI:
    "https://app.adda-b68-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b68-synthetic.com",
};

test("BA68-5 auth/provider B67-B parity (template hosts, credentials)", async () => {
  assert.equal(validateAuthContract(REAL).ok, true);
  // B67-B hardened config.mjs only; the auth contract
  // re-check and direct provider() copies still accepted
  // template/public-suffix hosts and example-UUID/my-/
  // demo-/descending/containment credentials non-lab,
  // reaching discovery.
  for (const host of ["auth.yourdomain.com",
      "id.placeholder.com",
      "example.adda-b68-synthetic.com", "co.uk", "github.io",
      "id.example.gov.uk"])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: `https://${host}` }).ok, false, host);
  assert.equal(validateAuthContract({ ...REAL,
    OIDC_REDIRECT_URI: "https://app.yourdomain.com/auth/callback",
    ADDA_APP_LINK_HOST: "app.yourdomain.com" }).ok, false);
  for (const secret of [
      "123e4567-e89b-12d3-a456-426614174000",
      "my-secret-value-1234", "demo-secret-123456",
      "zyxwvutsrqponmlk1234", "zz-addaandroid-zz99",
      "xx-adda-android-yy99"])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_CLIENT_SECRET: secret }).ok, false, secret);
  // Lab synthetic preserved.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "synthetic-secret-123456",
    OIDC_REDIRECT_URI: "https://app.adda.test/auth/callback",
  }).ok, true);
  // provider(): local missing_config before discovery
  // (port 9 + 50 ms guard bound any pre-fix attempt).
  const opts = { discoveryGuard: { timeoutMs: 50 } };
  const base = { ADDA_MODE: "production",
    OIDC_ISSUER: "https://id.adda-b68-synthetic.com:9",
    OIDC_CLIENT_ID: "adda-android",
    OIDC_CLIENT_SECRET: "Xk9Qm2Zp7Lw4Rt8Nv3Hs6Yb1" };
  for (const bad of [
      { OIDC_ISSUER: "https://auth.yourdomain.com:9" },
      { OIDC_ISSUER: "https://github.io:9" },
      { OIDC_CLIENT_SECRET:
        "123e4567-e89b-12d3-a456-426614174000" },
      { OIDC_CLIENT_SECRET: "zyxwvutsrqponmlk1234" },
      { OIDC_CLIENT_SECRET: "xx-adda-android-yy99" },
    ])
    await assert.rejects(provider(false, { ...base, ...bad },
      opts), { message: "missing_config" },
      JSON.stringify(Object.keys(bad)));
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
  addMembers: async ({ epoch, deviceIds }) => ({
    epoch: epoch + 1, commit: blob("ca"),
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

test("BA68-6 adapter forbidden keys: nested + compound stems", async () => {
  // B67-A/C judged top-level names only: key material
  // nested in a meta object/list, and compounds embedding
  // signing/session/api/mnemonic stems, crossed silently.
  for (const extra of [{ mySigningKey: "x" },
      { apiKeyValue: "x" }, { mnemonicPhrase: "x" },
      { sessionKeyBytes: "x" }, { seed: "x" },
      { meta: { privateKey: "x" } },
      { meta: { nested: { secret: "x" } } },
      { list: [{ privateKey: "x" }] }]) {
    let calls = 0;
    const inner = fakeLibrary().createGroup;
    const a = adapter({ createGroup: async (arg) => {
      calls++; return inner(arg);
    } });
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), ...extra }),
      code("invalid_request"), JSON.stringify(extra));
    assert.equal(calls, 0, JSON.stringify(extra));
  }
  // Nested on a library result: unavailable, no group.
  const b = adapter({ createGroup: async () => ({ epoch: 0,
    commit: blob("c0"), welcomes: [],
    meta: { privateKey: "x" } }) });
  await assert.rejects(b.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) }), code("unavailable"));
  assert.throws(() => b.state(uuid(1)), code("unavailable"));
  // Nested in a key-package entry likewise.
  const d = adapter();
  await d.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2) });
  await assert.rejects(d.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp"),
      meta: { privateKey: "x" } }] }),
    code("invalid_request"));
  // Plain encrypt/decrypt still work.
  const sealed = await d.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi" });
  const opened = await d.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0,
    ciphertext: sealed.ciphertext });
  assert.equal(opened.plaintext, "hello");
});
