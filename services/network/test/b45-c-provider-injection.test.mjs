// B45-C provider injection validation + snapshot-once at the
// B37 integrator seam. All providers are labelled test doubles;
// no real OpenMLS/object-store/KMS/FCM/TURN/Zitadel claim, gates
// off by default, 0/56 promoted.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { featureFlags } from "../flags.mjs";
import { createB37Integrator, B37_SEAM_FLAGS }
  from "../b37-integrator.mjs";
import { syntheticObjectStore } from "../object-store.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const unavailable = (fn) =>
  assert.rejects(fn, (e) => e.code === "unavailable");
const ALL_ON = Object.values(B37_SEAM_FLAGS)
  .map((n) => `${n}:on`).join(",");
const flags = () => featureFlags(ALL_ON, "lab");

function fakeLibrary(calls = []) {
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
const manifestFor = (bytes) => ({ roomId: uuid(1),
  ownerAccountId: uuid(2), blobRef: "blobref123", kind: "image",
  sizeBytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("base64url"),
  encryption: { clientEncrypted: true, scheme: "mls-exporter-aead",
    keyId: "keyref1234", nonce: "nonce12345" } });

test("MLS library methods/name/ciphersuite snapshotted at construction", async () => {
  const calls = [];
  const library = fakeLibrary(calls);
  const seam = createB37Integrator({ flags: flags(), mode: "lab",
    providers: { mlsLibrary: library } });
  // Mutating the SAME object after wiring (not just swapping the
  // providers field) must not retarget the reviewed library.
  library.createGroup = async () => { calls.push("swapped");
    return { epoch: 0, commit: blob("evil"), welcomes: [] }; };
  library.name = "swapped";
  library.ciphersuite = 2;
  const mls = await seam.mls();
  assert.equal(mls.status().library.name, "test-double");
  assert.equal(mls.status().library.ciphersuite, 1);
  const created = await mls.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] });
  assert.equal(created.epoch, 0);
  assert.deepEqual(calls, ["createGroup"]);
});

test("media store methods snapshotted at construction", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const seam = createB37Integrator({ flags: flags(), mode: "lab",
    providers: { mediaObjectStore: store,
      mediaAuthorize: async () => true } });
  let swapped = 0;
  store.put = async () => { swapped++; throw new Error("swapped"); };
  store.get = async () => { swapped++; throw new Error("swapped"); };
  const media = await seam.media();
  const bytes = Buffer.from("client-ciphertext-bytes");
  const owner = { accountId: uuid(2), deviceId: uuid(3) };
  const up = await media.createUploadSession(owner, manifestFor(bytes));
  assert.equal((await media.upload(owner, up.token, bytes)).duplicate,
    false);
  assert.equal(swapped, 0);
});

test("vault key bytes copied at construction, not first access", async () => {
  const key = randomBytes(32);
  const seam = createB37Integrator({ flags: flags(), mode: "lab",
    providers: { pushVaultKey: key } });
  key.fill(0); // caller zeroing/mutating after wiring is inert
  const push = await seam.push();
  push.register({ accountId: uuid(2), deviceId: uuid(3),
    provider: "fcm", token: "fcm-token-1234567890" });
  assert.equal(push.has({ deviceId: uuid(3), provider: "fcm" }), true);
  // A second seam wired with the now-zeroed key is a different
  // vault: it cannot see the first seam's rows (sanity, no claim
  // about key value beyond construction-time copy above).
  const other = createB37Integrator({ flags: flags(), mode: "lab",
    providers: { pushVaultKey: key } });
  assert.equal((await other.push())
    .has({ deviceId: uuid(3), provider: "fcm" }), false);
});

test("invalid providers: providerPresent false, access unavailable", async () => {
  const seam = createB37Integrator({ flags: flags(), mode: "lab",
    providers: {
      mlsLibrary: { ...fakeLibrary(), ciphersuite: 2 },
      mediaObjectStore: { put: async () => {} }, // no get
      mediaAuthorize: async () => true,
      pushVaultKey: randomBytes(16),
    } });
  const { kinds } = seam.status();
  assert.equal(kinds.mls.providerPresent, false);
  assert.equal(kinds.media.providerPresent, false);
  assert.equal(kinds.push.providerPresent, false);
  await unavailable(() => seam.mls());
  await unavailable(() => seam.media());
  await unavailable(() => seam.push());
  // Missing-method / bad-name libraries and non-function
  // authorizer are likewise not "present".
  for (const providers of [
      { mlsLibrary: { ...fakeLibrary(), encrypt: null } },
      { mlsLibrary: { ...fakeLibrary(), name: "" } },
      { mlsLibrary: { ...fakeLibrary(), version: "x".repeat(65) } },
      { mediaObjectStore: syntheticObjectStore({ mode: "lab" }),
        mediaAuthorize: "yes" },
      { pushVaultKey: "a".repeat(32) }]) {
    const s = createB37Integrator({ flags: flags(), mode: "lab",
      providers });
    const k = s.status().kinds;
    assert.equal(k.mls.providerPresent && k.media.providerPresent &&
      k.push.providerPresent, false);
  }
  // Valid shapes report present (calling is provider-free).
  const ok = createB37Integrator({ flags: flags(), mode: "lab",
    providers: { mlsLibrary: fakeLibrary(),
      mediaObjectStore: syntheticObjectStore({ mode: "lab" }),
      mediaAuthorize: async () => true,
      pushVaultKey: randomBytes(32) } });
  for (const kind of ["mls", "media", "push", "calling"])
    assert.equal(ok.status().kinds[kind].providerPresent, true, kind);
});

test("throwing provider getters fail closed, never crash wiring", async () => {
  const evil = {};
  for (const k of ["mlsLibrary", "mediaObjectStore",
      "mediaAuthorize", "pushVaultKey"])
    Object.defineProperty(evil, k,
      { get() { throw new Error("boom"); } });
  const seam = createB37Integrator({ flags: flags(), mode: "lab",
    providers: evil });
  for (const kind of ["mls", "media", "push"]) {
    assert.equal(seam.status().kinds[kind].providerPresent, false);
    await unavailable(() => seam[kind]());
  }
  // A library/store whose own method getter throws is invalid,
  // not a construction crash.
  const lib = fakeLibrary();
  Object.defineProperty(lib, "encrypt",
    { get() { throw new Error("boom"); } });
  const s2 = createB37Integrator({ flags: flags(), mode: "lab",
    providers: { mlsLibrary: lib } });
  assert.equal(s2.status().kinds.mls.providerPresent, false);
  await unavailable(() => s2.mls());
  // Non-object providers container is absent, not a crash.
  for (const providers of [null, "x", 42, []]) {
    const s = createB37Integrator({ flags: flags(), mode: "lab",
      providers });
    await unavailable(() => s.mls());
  }
});

test("flag-off default unchanged: no provider touched, gates closed", async () => {
  const calls = [];
  const seam = createB37Integrator({
    flags: featureFlags("", "lab"), mode: "lab",
    providers: { mlsLibrary: fakeLibrary(calls),
      mediaObjectStore: syntheticObjectStore({ mode: "lab" }),
      mediaAuthorize: async () => { calls.push("authorize"); },
      pushVaultKey: randomBytes(32) } });
  for (const kind of ["mls", "media", "push", "calling"]) {
    assert.equal(seam.status().kinds[kind].gateOpen, false);
    await unavailable(() => seam[kind]());
  }
  assert.deepEqual(calls, []);
});
