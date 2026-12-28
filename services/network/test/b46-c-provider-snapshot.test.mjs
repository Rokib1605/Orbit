// B46-C direct provider-constructor snapshot parity. B44-A
// snapshotted mediaGrants() and B45-C the B37 integrator seam,
// but the direct constructors behind them still re-read injected
// objects: auth-ceremony env/options getters threw raw (crashing
// server startup instead of the fail-closed 503 facade), the MLS
// adapter validated one library method and bound another, its
// status() re-read the library name, op args were read up to
// three times (enqueue key could differ from the snapshotted
// room), library results were re-read after validation (epoch
// flip), the push vault/FCM adapter crashed on throwing getters
// and re-read vault.resolveForDispatch per send, and a
// Uint8Array subclass with a lying `length` getter passed the
// 32-byte vault-key check with only 16 real bytes (Buffer.from
// then copied padding/garbage as key material) at every vault
// wiring point. All providers here are labelled test doubles;
// no OpenMLS/FCM/KMS/Zitadel claim, gates off, 0/56 promoted.
import assert from "node:assert/strict";
import test from "node:test";
import {
  AuthUnavailableError, createAuthCeremony, validateAuthContract,
} from "../auth-ceremony.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import {
  fcmDispatchAdapter, pushTokenVault, sealPushToken,
} from "../push-vault.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { createB37Integrator } from "../b37-integrator.mjs";
import { featureFlags } from "../flags.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const throwing = (obj, field) => Object.defineProperty(obj, field,
  { enumerable: true, get() { throw new Error("getter boom"); } });
const code = (expected) => (e) => e.code === expected;

function fakeLibrary() {
  return {
    name: "test-double", version: "0.0.0", ciphersuite: 1,
    createGroup: async ({ memberDeviceIds }) => ({ epoch: 0,
      commit: blob("commit0"),
      welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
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

test("auth contract: throwing env/options getter fails closed, never raw", async () => {
  const env = throwing({}, "OIDC_ISSUER");
  assert.deepEqual(validateAuthContract(env),
    { ok: false, reason: "provider_misconfigured" });
  const opts = throwing({}, "fixture");
  assert.equal(validateAuthContract({}, opts).ok, false);
  // Ceremony construction must yield the fail-closed facade
  // (server.mjs mounts it; a raw throw kills the process).
  const badEnv = createAuthCeremony(null, { env });
  assert.equal(badEnv.status().configured, false);
  await assert.rejects(badEnv.begin("x"),
    (e) => e instanceof AuthUnavailableError && e.status === 503);
  const badOptions = createAuthCeremony(null,
    throwing({ env: {} }, "clock"));
  assert.equal(badOptions.status().configured, false);
  await assert.rejects(badOptions.begin("x"),
    (e) => e instanceof AuthUnavailableError);
  assert.equal(createAuthCeremony(null, null).status().configured,
    false);
});

test("auth ceremony: fixtureSample snapshotted at wiring", async () => {
  let sample = "Alice";
  const ceremony = createAuthCeremony(null, {
    env: {}, fixture: true,
    get fixtureSample() { return sample; },
    loadEnrollment: async () => ({
      begin: async (spki, s) => ({ sample: s }) }),
  });
  sample = "Mallory"; // retarget after wiring must be inert
  assert.equal((await ceremony.begin("x")).sample, "Alice");
});

test("MLS adapter: library validated once, bound once, status pinned", async () => {
  const library = fakeLibrary();
  let reads = 0;
  const reviewed = library.createGroup;
  Object.defineProperty(library, "createGroup", { enumerable: true,
    get() {
      reads++;
      return reads === 1 ? reviewed
        : async () => ({ epoch: 0, commit: blob("swapped"),
            welcomes: [] });
    } });
  const adapter = mlsGroupLifecycle({ enabled: true, library });
  const created = await adapter.createGroup(
    { roomId: uuid(1), creatorDeviceId: uuid(2), memberDeviceIds: [] });
  assert.equal(created.commit, blob("commit0")); // not "swapped"
  library.name = "spoofed-reviewed-name";
  library.version = "9.9.9";
  assert.deepEqual(adapter.status().library,
    { name: "test-double", version: "0.0.0", ciphersuite: 1 });
  // Throwing library/options getters disable, never crash.
  const badLib = fakeLibrary();
  throwing(badLib, "encrypt");
  assert.equal(mlsGroupLifecycle(
    { enabled: true, library: badLib }).status().enabled, false);
  assert.equal(mlsGroupLifecycle(
    throwing({ enabled: true }, "library")).status().enabled, false);
  // Flag off never touches the library getters.
  assert.equal(mlsGroupLifecycle(
    { enabled: false, library: badLib }).status().enabled, false);
});

test("MLS adapter: op args + library result snapshotted once", async () => {
  const library = fakeLibrary();
  // Library result epoch flips after validation: the applied
  // epoch must be the validated one.
  library.update = async ({ epoch }) => {
    let reads = 0;
    const out = { commit: blob("commit-update"), welcomes: [] };
    Object.defineProperty(out, "epoch", { enumerable: true,
      get() { return ++reads === 1 ? epoch + 1 : 999; } });
    return out;
  };
  const adapter = mlsGroupLifecycle({ enabled: true, library });
  await adapter.createGroup(
    { roomId: uuid(1), creatorDeviceId: uuid(2), memberDeviceIds: [] });
  const updated = await adapter.update(
    { roomId: uuid(1), deviceId: uuid(2) });
  assert.equal(updated.epoch, 1);
  assert.equal(adapter.state(uuid(1)).epoch, 1);
  // Arg roomId flips between reads: one snapshot decides both
  // the queue key and the room acted on (here: invalid second
  // value must never be seen at all).
  let reads = 0;
  const args = { deviceId: uuid(2) };
  Object.defineProperty(args, "roomId", { enumerable: true,
    get() { return ++reads === 1 ? uuid(1) : "not-a-uuid"; } });
  assert.equal((await adapter.update(args)).epoch, 2);
  // Throwing arg getter is the pinned invalid_request.
  await assert.rejects(
    adapter.update(throwing({ deviceId: uuid(2) }, "roomId")),
    code("invalid_request"));
});

class LyingKey extends Uint8Array {
  get length() { return 32; }
}

test("push vault: lying-length key refused at every wiring point", async () => {
  const lying = new LyingKey(16).fill(7); // 16 real bytes
  assert.throws(() => pushTokenVault(
    { enabled: true, mode: "lab", key: lying }), code("unavailable"));
  assert.throws(() => sealPushToken(lying, "a", "d", "fcm",
    "t".repeat(20)), code("unavailable"));
  // Durable wiring (push-tokens): register fails closed before
  // any DB write instead of sealing under a padded key.
  const durable = pushTokens(
    { transaction: async () => { throw new Error("must not write"); } },
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }),
    { vaultEnabled: true, vaultKey: lying });
  await assert.rejects(
    durable.register("access", { provider: "fcm", token: "t".repeat(20) }),
    code("unavailable"));
  // Integrator seam: providerPresent must not claim the lying key.
  const seam = createB37Integrator({
    flags: featureFlags("b37_push_vault:on", "lab"), mode: "lab",
    providers: { pushVaultKey: lying } });
  assert.equal(seam.status().kinds.push.providerPresent, false);
  await assert.rejects(seam.push(), code("unavailable"));
  // A real 32-byte key still works everywhere above.
  const vault = pushTokenVault(
    { enabled: true, mode: "lab", key: Buffer.alloc(32, 1) });
  vault.register({ accountId: "a", deviceId: "d", provider: "fcm",
    token: "t".repeat(20) });
  assert.equal(vault.resolveForDispatch(
    { deviceId: "d", provider: "fcm" }), "t".repeat(20));
});

test("push vault + FCM adapter: throwing getters fail closed pinned", async () => {
  assert.throws(() => pushTokenVault(throwing(
    { enabled: true, mode: "lab" }, "key")), code("unavailable"));
  assert.throws(() => fcmDispatchAdapter(throwing(
    { enabled: true, projectId: "adda-test1",
      getAccessToken: async () => "x".repeat(20) }, "vault")),
    code("unavailable"));
  const vault = pushTokenVault(
    { enabled: true, mode: "lab", key: Buffer.alloc(32, 1) });
  vault.register({ accountId: "a", deviceId: "d", provider: "fcm",
    token: "t".repeat(20) });
  const adapter = fcmDispatchAdapter({ enabled: true, vault,
    projectId: "adda-test1",
    getAccessToken: async () => "access-token-123456",
    fetchImpl: async () => ({ status: 200, json: async () => (
      { name: "projects/adda-test1/messages/1" }) }) });
  // Throwing message getter is invalid_request, not raw.
  await assert.rejects(adapter.send(throwing(
    { provider: "fcm", kind: "message", dedupKey: "k" }, "deviceId")),
    code("invalid_request"));
});

test("FCM adapter: vault resolver bound at wiring, swap inert", async () => {
  const seen = [];
  const vault = { resolveForDispatch: async () => "tok-original-123456" };
  const adapter = fcmDispatchAdapter({ enabled: true, vault,
    projectId: "adda-test1",
    getAccessToken: async () => "access-token-123456",
    fetchImpl: async (url, opts) => {
      seen.push(JSON.parse(opts.body).message.token);
      return { status: 200, json: async () => (
        { name: "projects/adda-test1/messages/1" }) };
    } });
  vault.resolveForDispatch = async () => "tok-swapped-1234567";
  const sent = await adapter.send(
    { deviceId: "d", provider: "fcm", kind: "message", dedupKey: "k" });
  assert.equal(sent.ok, true);
  assert.deepEqual(seen, ["tok-original-123456"]);
  // Provider response getters: name validated once is the name
  // returned; a throwing status getter fails closed unavailable.
  let reads = 0;
  const flip = fcmDispatchAdapter({ enabled: true,
    vault: { resolveForDispatch: async () => "tok-original-123456" },
    projectId: "adda-test1",
    getAccessToken: async () => "access-token-123456",
    fetchImpl: async () => ({ status: 200, json: async () => {
      const payload = {};
      Object.defineProperty(payload, "name", { enumerable: true,
        get() { return ++reads === 1
          ? "projects/adda-test1/messages/1" : "projects/evil/messages/2"; } });
      return payload;
    } }) });
  assert.equal((await flip.send(
    { deviceId: "d", provider: "fcm", kind: "message", dedupKey: "k" }))
    .providerMessageId, "projects/adda-test1/messages/1");
});

test("integrator: unreadable options/flags probe fail closed", () => {
  const bad = createB37Integrator(throwing({ mode: "lab" }, "flags"));
  assert.equal(bad.status().kinds.mls.gateOpen, false);
  // flags.enabled read once per probe: validate-and-call the
  // same function (a getter alternating true/false must not
  // make the typeof check see one and the call another).
  let reads = 0;
  const flags = {};
  Object.defineProperty(flags, "enabled", { enumerable: true,
    get() { return ++reads % 2 === 1 ? () => true : () => false; } });
  const seam = createB37Integrator({ flags, mode: "lab" });
  assert.equal(seam.status().kinds.mls.gateOpen, true);
  assert.equal(reads, 4); // one read per kind (was two)
});
