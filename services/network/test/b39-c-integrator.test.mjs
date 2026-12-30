// B39-C integrator seam: single construction point for the
// B37-C slices. All providers here are labelled test doubles;
// no real OpenMLS library, object store, FCM/KMS or TURN relay
// is claimed, and no gate is enabled by default (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { createB37Integrator, B37_SEAM_FLAGS }
  from "../b37-integrator.mjs";
import { syntheticObjectStore } from "../object-store.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const unavailable = (fn) =>
  assert.rejects(fn, (e) => e.code === "unavailable");
const KINDS = ["mls", "media", "push", "calling"];
const ALL_ON = Object.values(B37_SEAM_FLAGS)
  .map((n) => `${n}:on`).join(",");

function fakeLibrary(calls = []) {
  // Test double for the injected-library contract ONLY; no crypto.
  return {
    name: "test-double", version: "0.0.0", ciphersuite: 1,
    createGroup: async ({ memberDeviceIds }) => {
      calls.push("createGroup");
      return { epoch: 0, commit: blob("commit0"),
        welcomes: memberDeviceIds.map((d) =>
          ({ deviceId: d, welcome: blob("welcome-" + d) })) };
    },
    addMembers: async ({ epoch, deviceIds }) => ({ epoch: epoch + 1,
      commit: blob("commit-add"),
      welcomes: deviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
    removeMembers: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("commit-remove"), welcomes: [] }),
    update: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("commit-update"), welcomes: [] }),
    processWelcome: async ({ deviceId }) =>
      ({ epoch: 3, roster: [deviceId, uuid(9)] }),
    encrypt: async ({ epoch }) =>
      ({ epoch, ciphertext: blob("ciphertext-bytes") }),
    decrypt: async () => ({ plaintext: "hello" }),
  };
}
function providers(calls = []) {
  return {
    mlsLibrary: fakeLibrary(calls),
    mediaObjectStore: syntheticObjectStore({ mode: "lab" }),
    mediaAuthorize: async () => { calls.push("authorize"); return true; },
    pushVaultKey: randomBytes(32),
  };
}

test("flag-off default: every access refuses, provider never touched", async () => {
  for (const mode of ["lab", "staging", "production", "bogus"]) {
    const calls = [];
    const seam = createB37Integrator({
      flags: featureFlags("", mode, true), mode, syntheticAck: true,
      providers: providers(calls) });
    for (const kind of KINDS) await unavailable(() => seam[kind]());
    assert.deepEqual(calls, []);
    const status = seam.status();
    assert.equal(status.production, false);
    for (const kind of KINDS) {
      assert.equal(status.kinds[kind].gateOpen, false);
      assert.equal(status.kinds[kind].constructed, false);
    }
  }
});

test("truthy/throwing/missing flag probes and prod/unknown refuse", async () => {
  for (const flags of [{ enabled: () => "true" },
      { enabled: () => 1 },
      { enabled: () => { throw new Error("boom"); } },
      {}, null, undefined]) {
    const seam = createB37Integrator(
      { flags, mode: "lab", providers: providers() });
    for (const kind of KINDS) await unavailable(() => seam[kind]());
  }
  // Even a flags object claiming on cannot open production,
  // unknown mode, or staging without the exact synthetic ack.
  for (const opts of [{ mode: "production", syntheticAck: true },
      { mode: "bogus", syntheticAck: true },
      { mode: "staging", syntheticAck: false },
      { mode: "staging", syntheticAck: "1" },
      { mode: undefined, syntheticAck: true }]) {
    const seam = createB37Integrator({ flags: { enabled: () => true },
      providers: providers(), ...opts });
    for (const kind of KINDS) await unavailable(() => seam[kind]());
  }
});

test("flag on but provider absent/invalid: unavailable, no fallback", async () => {
  const flags = featureFlags(ALL_ON, "lab");
  const bare = createB37Integrator({ flags, mode: "lab" });
  await unavailable(() => bare.mls());
  await unavailable(() => bare.media());
  await unavailable(() => bare.push());
  // Calling validators are provider-free but still flag-gated;
  // TURN minting is not exposed by the seam at all.
  const calling = await bare.calling();
  assert.equal(calling.synthetic, true);
  assert.equal("turnConfigContract" in calling, false);
  const bad = createB37Integrator({ flags, mode: "lab", providers: {
    mlsLibrary: { ...fakeLibrary(), ciphersuite: 2 },
    mediaObjectStore: {}, mediaAuthorize: async () => true,
    pushVaultKey: randomBytes(16) } });
  await unavailable(() => bad.mls());
  await unavailable(() => bad.media());
  await unavailable(() => bad.push());
  // Failed construction does not poison the cache or status.
  assert.equal(bare.status().kinds.mls.constructed, false);
});

test("lab opt-in with injected doubles: all four slices work", async () => {
  const seam = createB37Integrator({
    flags: featureFlags(ALL_ON, "lab"), mode: "lab",
    providers: providers() });
  const mls = await seam.mls();
  assert.equal(mls.status().enabled, true);
  assert.equal(mls.status().plaintextFallback, false);
  const created = await mls.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] });
  assert.equal(created.epoch, 0);

  const media = await seam.media();
  const bytes = Buffer.from("client-ciphertext-bytes");
  const manifest = { roomId: uuid(1), ownerAccountId: uuid(2),
    blobRef: "blobref123", kind: "image", sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("base64url"),
    encryption: { clientEncrypted: true, scheme: "mls-exporter-aead",
      keyId: "keyref1234", nonce: "nonce12345" } };
  const owner = { accountId: uuid(2), deviceId: uuid(3) };
  const up = await media.createUploadSession(owner, manifest);
  assert.equal((await media.upload(owner, up.token, bytes)).duplicate,
    false);

  const push = await seam.push();
  push.register({ accountId: uuid(2), deviceId: uuid(3),
    provider: "fcm", token: "fcm-token-1234567890" });
  assert.equal(push.has({ deviceId: uuid(3), provider: "fcm" }), true);
  assert.equal("send" in push, false); // dispatch stays unwired

  const calling = await seam.calling();
  assert.equal(calling.validateIceCandidate(
    "candidate:1 1 udp 2130706431 8.8.8.8 51234 typ host generation 0")
    .addressClass, "public");
  assert.throws(() => calling.validateIceCandidate(
    "candidate:2 1 udp 2130706431 192.168.1.5 51234 typ host"),
    (e) => e.code === "invalid_request");

  // Same facade on re-access and under concurrency; frozen.
  assert.equal(await seam.mls(), mls);
  const [a, b] = await Promise.all([seam.push(), seam.push()]);
  assert.equal(a, b);
  assert.equal(Object.isFrozen(mls), true);
  assert.equal(seam.status().kinds.mls.constructed, true);
});

test("staging opt-in needs synthetic ack; per-kind flags independent", async () => {
  const staging = createB37Integrator({
    flags: featureFlags(ALL_ON, "staging", true), mode: "staging",
    syntheticAck: true, providers: providers() });
  assert.equal((await staging.mls()).status().enabled, true);
  const one = createB37Integrator({
    flags: featureFlags("b37_push_vault:on", "lab"), mode: "lab",
    providers: providers() });
  await unavailable(() => one.mls());
  await unavailable(() => one.media());
  await unavailable(() => one.calling());
  assert.equal((await one.push()).synthetic, true);
});

test("flag flip off kills facade calls and re-access; flip on is fresh", async () => {
  let on = true;
  const seam = createB37Integrator({
    flags: { enabled: () => on }, mode: "lab",
    providers: providers() });
  const push = await seam.push();
  push.register({ accountId: uuid(2), deviceId: uuid(3),
    provider: "fcm", token: "fcm-token-1234567890" });
  const calling = await seam.calling();
  on = false;
  assert.throws(() => push.has({ deviceId: uuid(3), provider: "fcm" }),
    (e) => e.code === "unavailable");
  assert.throws(() => calling.validateIceCandidate(
    "candidate:1 1 udp 1 8.8.8.8 51234 typ host"),
    (e) => e.code === "unavailable");
  await unavailable(() => seam.push());
  on = true;
  const fresh = await seam.push();
  assert.notEqual(fresh, push);
  // Restart semantics: in-memory rows do not survive a flip.
  assert.equal(fresh.has({ deviceId: uuid(3), provider: "fcm" }), false);
});

test("provider snapshot: post-construction mutation cannot swap in", async () => {
  const injected = providers();
  const seam = createB37Integrator({
    flags: featureFlags(ALL_ON, "lab"), mode: "lab",
    providers: injected });
  injected.mlsLibrary = { ...fakeLibrary(), name: "swapped" };
  injected.pushVaultKey = null;
  assert.equal((await seam.mls()).status().library.name, "test-double");
  assert.equal((await seam.push()).synthetic, true);
  // status never leaks provider objects or key material
  const text = JSON.stringify(seam.status());
  assert.ok(!text.includes("test-double"));
  assert.equal(seam.status().kinds.push.providerPresent, true);
});

test("config: b37 :on startup-refused in prod/staging-no-ack only", () => {
  const deployed = {
    DATABASE_URL: "postgres://u:p@db.internal:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "adda", OIDC_CLIENT_SECRET: "x".repeat(32),
    OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  };
  for (const name of Object.values(B37_SEAM_FLAGS)) {
    assert.throws(() => loadConfig({ ...deployed,
      ADDA_MODE: "production", ADDA_FLAGS: `${name}:on` }),
      (e) => e.code === "invalid_config" &&
        e.errors.some((m) => m.includes(name)));
    assert.throws(() => loadConfig({ ...deployed,
      ADDA_MODE: "staging", ADDA_FLAGS: `${name}:on` }),
      (e) => e.code === "invalid_config" &&
        e.errors.some((m) => m.includes(name)));
    assert.equal(loadConfig({ ADDA_FLAGS: `${name}:on` }).mode, "lab");
    assert.equal(loadConfig({ ...deployed, ADDA_MODE: "staging",
      ADDA_SYNTHETIC_DATA: "1", ADDA_FLAGS: `${name}:on` }).mode,
      "staging");
  }
});
