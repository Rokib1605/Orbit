// B37-C adapter slices: MLS lifecycle boundary, encrypted media
// grants, push vault + FCM adapter, WebRTC signaling hardening.
// All doubles here are labelled test doubles; no real MLS library,
// FCM delivery, object-store provider or TURN relay is claimed.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { featureFlags } from "../flags.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { pushTokenVault, fcmDispatchAdapter, mockFcmAdapter }
  from "../push-vault.mjs";
import { validateSdp, validateIceCandidate, validateSignalPayload,
  turnConfigContract, validateIceServers } from "../webrtc-signaling.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const fails = async (fn, code) =>
  assert.rejects(fn, (e) => e.code === code);
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);

// ---------- flags ----------
test("b37 flags default off everywhere; lab/staging-synthetic opt-in only", () => {
  const names = ["b37_mls_adapter", "b37_media_grants", "b37_push_vault",
    "b37_webrtc_hardening"];
  for (const mode of ["lab", "staging", "production", "bogus"])
    for (const n of names)
      assert.equal(featureFlags("", mode, true).enabled(n), false);
  const on = names.map((n) => `${n}:on`).join(",");
  for (const n of names) {
    assert.equal(featureFlags(on, "lab").enabled(n), true);
    assert.equal(featureFlags(on, "staging", true).enabled(n), true);
    assert.equal(featureFlags(on, "staging", false).enabled(n), false);
    assert.equal(featureFlags(on, "production", true).enabled(n), false);
  }
});

// ---------- MLS adapter ----------
function fakeLibrary(overrides = {}) {
  // Test double for the injected-library contract ONLY. It performs
  // no cryptography and must never be mistaken for OpenMLS.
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
    ...overrides,
  };
}

test("mls adapter fails closed without gate or library, no fallback", async () => {
  for (const opts of [{}, { enabled: true },
    { library: fakeLibrary() },
    { enabled: "true", library: fakeLibrary() },
    { enabled: true, library: fakeLibrary({ ciphersuite: 2 }) },
    { enabled: true, library: fakeLibrary({ encrypt: undefined }) }]) {
    const a = mlsGroupLifecycle(opts);
    assert.equal(a.status().enabled, false);
    assert.equal(a.status().plaintextFallback, false);
    await fails(() => a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2) }), "unavailable");
    await fails(() => a.encrypt({ roomId: uuid(1), deviceId: uuid(2),
      plaintext: "secret" }), "unavailable");
  }
});

test("mls lifecycle: create/add/update/remove advance epoch by one", async () => {
  const a = mlsGroupLifecycle({ enabled: true, library: fakeLibrary() });
  const created = await a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] });
  assert.equal(created.epoch, 0);
  assert.equal(created.welcomes.length, 1);
  assert.match(created.rosterHash, /^[A-Za-z0-9_-]{43}$/);
  const added = await a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] });
  assert.equal(added.epoch, 1);
  assert.deepEqual(added.roster, [uuid(2), uuid(3), uuid(4)]);
  const sealed = await a.encrypt({ roomId: uuid(1), deviceId: uuid(2),
    plaintext: "hello" });
  assert.notEqual(sealed.ciphertext, "hello");
  assert.equal((await a.decrypt({ roomId: uuid(1), deviceId: uuid(3),
    epoch: 1, ciphertext: sealed.ciphertext })).plaintext, "hello");
  const removed = await a.removeMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)] });
  assert.equal(removed.epoch, 2);
  assert.equal(removed.suspended, false);
  assert.equal(a.assertSendAllowed(uuid(1)), true);
});

test("mls adapter rejects epoch skips, welcome mismatch, plaintext leaks", async () => {
  const skip = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    update: async ({ epoch }) => ({ epoch: epoch + 2,
      commit: blob("c"), welcomes: [] }) }) });
  await skip.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await fails(() => skip.update({ roomId: uuid(1), deviceId: uuid(2) }),
    "unavailable");
  assert.equal(skip.state(uuid(1)).epoch, 0); // state untouched

  const badWelcome = mlsGroupLifecycle({ enabled: true,
    library: fakeLibrary({ addMembers: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("c"),
        welcomes: [{ deviceId: uuid(99), welcome: blob("w") }] }) }) });
  await badWelcome.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await fails(() => badWelcome.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] }),
    "unavailable");
  assert.deepEqual(badWelcome.state(uuid(1)).roster, [uuid(2)]);

  const leaky = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    encrypt: async ({ epoch, plaintext }) =>
      ({ epoch, ciphertext: blob("x"), plaintext }) }) });
  await leaky.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await fails(() => leaky.encrypt({ roomId: uuid(1), deviceId: uuid(2),
    plaintext: "secret" }), "unavailable");

  const echo = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    encrypt: async ({ epoch, plaintext }) =>
      ({ epoch, ciphertext: plaintext }) }) });
  await echo.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await fails(() => echo.encrypt({ roomId: uuid(1), deviceId: uuid(2),
    plaintext: blob("secret") }), "unavailable");
});

test("failed mls remove suspends group; sends fail closed", async () => {
  const a = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    removeMembers: async () => { throw new Error("lib boom with secret"); },
  }) });
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: [uuid(3)] });
  await fails(() => a.removeMembers({ roomId: uuid(1),
    deviceIds: [uuid(3)] }), "unavailable");
  assert.equal(a.state(uuid(1)).suspended, true);
  throwsCode(() => a.assertSendAllowed(uuid(1)), "unavailable");
  await fails(() => a.encrypt({ roomId: uuid(1), deviceId: uuid(2),
    plaintext: "hi" }), "unavailable");
});

// ---------- media grants ----------
function mediaSetup({ authorize = async () => true, clock } = {}) {
  const store = syntheticObjectStore({ mode: "lab" });
  const grants = mediaGrants({ enabled: true, mode: "lab",
    objectStore: store, authorize, ...(clock ? { clock } : {}) });
  const bytes = Buffer.from("client-ciphertext-bytes");
  const manifest = { roomId: uuid(1), ownerAccountId: uuid(2),
    blobRef: "blobref123", kind: "image", sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("base64url"),
    encryption: { clientEncrypted: true, scheme: "mls-exporter-aead",
      keyId: "keyref1234", nonce: "nonce12345" } };
  return { store, grants, bytes, manifest,
    owner: { accountId: uuid(2), deviceId: uuid(3) },
    peer: { accountId: uuid(4), deviceId: uuid(5) } };
}

test("media grants fail closed without gate/store/authorizer; prod refused", () => {
  const store = syntheticObjectStore({ mode: "lab" });
  for (const opts of [{}, { enabled: true, mode: "lab" },
    { enabled: true, mode: "production", objectStore: store,
      authorize: async () => true },
    { enabled: true, mode: "lab", objectStore: store }])
    throwsCode(() => mediaGrants(opts), "unavailable");
});

test("media upload session + download grant round-trip ciphertext", async () => {
  const { grants, bytes, manifest, owner, peer } = mediaSetup();
  const up = await grants.createUploadSession(owner, manifest);
  const stored = await grants.upload(owner, up.token, bytes);
  assert.equal(stored.duplicate, false);
  assert.equal(stored.encryption.clientEncrypted, true);
  // single-use
  await fails(() => grants.upload(owner, up.token, bytes), "unavailable");
  const down = await grants.createDownloadGrant(peer, manifest);
  const got = await grants.download(peer, down.token);
  assert.deepEqual(got.bytes, bytes);
  await fails(() => grants.download(peer, down.token), "unavailable");
});

test("media sessions are device-bound, expiring, authorizer re-checked", async () => {
  let now = 1_700_000_000_000;
  let allowed = true;
  const { grants, bytes, manifest, owner, peer } = mediaSetup({
    authorize: async () => allowed, clock: () => now });
  const up = await grants.createUploadSession(owner, manifest);
  await fails(() => grants.upload(
    { accountId: owner.accountId, deviceId: uuid(8) }, up.token, bytes),
    "unavailable");
  // roster move between mint and redeem revokes
  const down = await grants.createDownloadGrant(peer, manifest);
  allowed = false;
  await fails(() => grants.download(peer, down.token), "unavailable");
  allowed = true;
  const up2 = await grants.createUploadSession(owner, manifest);
  now += 6 * 60_000;
  await fails(() => grants.upload(owner, up2.token, bytes), "unavailable");
  // non-owner cannot mint upload; plaintext/key material refused
  await fails(() => grants.createUploadSession(peer, manifest),
    "unavailable");
  await fails(() => grants.createUploadSession(owner,
    { ...manifest, encryption: { clientEncrypted: false,
      scheme: "none", keyId: "keyref1234", nonce: "nonce12345" } }),
    "invalid_request");
  await fails(() => grants.createUploadSession(owner,
    { ...manifest, encryption: { ...manifest.encryption,
      keyMaterial: "abc" } }), "invalid_request");
  // digest mismatch never stores
  const up3 = await grants.createUploadSession(owner, manifest);
  await fails(() => grants.upload(owner, up3.token,
    Buffer.from("x".repeat(bytes.length))), "id_conflict");
});

// ---------- push vault + FCM ----------
test("push vault seals tokens, binds AAD, rotates keys, fails closed", () => {
  const key = randomBytes(32);
  for (const opts of [{}, { enabled: true, mode: "lab" },
    { enabled: true, mode: "production", key },
    { enabled: true, mode: "lab", key: randomBytes(16) }])
    throwsCode(() => pushTokenVault(opts), "unavailable");
  const vault = pushTokenVault({ enabled: true, mode: "lab", key });
  vault.register({ accountId: uuid(2), deviceId: uuid(3),
    provider: "fcm", token: "fcm-token-1234567890" });
  assert.equal(vault.resolveForDispatch(
    { deviceId: uuid(3), provider: "fcm" }), "fcm-token-1234567890");
  // token move: same token on another device removes the old row
  vault.register({ accountId: uuid(4), deviceId: uuid(5),
    provider: "fcm", token: "fcm-token-1234567890" });
  assert.equal(vault.has({ deviceId: uuid(3), provider: "fcm" }), false);
  assert.equal(vault.size(), 1);
  const newKey = randomBytes(32);
  assert.equal(vault.rewrap(newKey).rewrapped, 1);
  assert.equal(vault.resolveForDispatch(
    { deviceId: uuid(5), provider: "fcm" }), "fcm-token-1234567890");
  vault.unregister({ deviceId: uuid(5), provider: "fcm" });
  throwsCode(() => vault.resolveForDispatch(
    { deviceId: uuid(5), provider: "fcm" }), "unavailable");
});

function fcmSetup(fetchImpl) {
  const vault = pushTokenVault({ enabled: true, mode: "lab",
    key: randomBytes(32) });
  vault.register({ accountId: uuid(2), deviceId: uuid(3),
    provider: "fcm", token: "fcm-token-1234567890" });
  return fcmDispatchAdapter({ enabled: true, vault,
    projectId: "adda-test-project",
    getAccessToken: async () => "access-token-1234567890", fetchImpl });
}
const wake = { deviceId: uuid(3), provider: "fcm", kind: "message",
  dedupKey: "evt-1" };

test("fcm adapter: wake-up only payload, delivery only on provider 200", async () => {
  let seen;
  const ok = fcmSetup(async (url, init) => {
    seen = { url, init };
    return { status: 200, json: async () =>
      ({ name: "projects/adda-test-project/messages/abc" }) };
  });
  const res = await ok.send(wake);
  assert.equal(res.ok, true);
  assert.equal(res.delivered, "provider_accepted");
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(Object.keys(body.message.data).sort(),
    ["dedupKey", "kind"]);
  assert.equal(body.message.token, "fcm-token-1234567890");
  assert.ok(!JSON.stringify(body).includes("title"));
  await fails(() => ok.send({ ...wake, body: "secret" }),
    "invalid_request");
  await fails(() => ok.send({ ...wake, provider: "apns" }),
    "invalid_request");
});

test("fcm adapter: expired mapping, transient throws, no fake delivery", async () => {
  const unregistered = fcmSetup(async () => ({ status: 404,
    json: async () => ({ error: { status: "NOT_FOUND", details: [
      { errorCode: "UNREGISTERED" }] } }) }));
  assert.deepEqual(await unregistered.send(wake), { expired: true });
  const throttled = fcmSetup(async () => ({ status: 429,
    json: async () => ({ error: { status: "RESOURCE_EXHAUSTED" } }) }));
  await fails(() => throttled.send(wake), "rate_limited");
  const down = fcmSetup(async () => { throw new Error("net"); });
  await fails(() => down.send(wake), "unavailable");
  const weird200 = fcmSetup(async () => ({ status: 200,
    json: async () => ({}) }));
  await fails(() => weird200.send(wake), "unavailable");
  // construction fails closed without credentials/gate
  throwsCode(() => fcmDispatchAdapter({ enabled: true }),
    "unavailable");
  throwsCode(() => fcmDispatchAdapter({ vault: {}, projectId: "x",
    getAccessToken: async () => "t" }), "unavailable");
});

test("mock fcm is labelled synthetic and never claims delivery", async () => {
  const mock = mockFcmAdapter({ expiredDevices: [uuid(9)] });
  assert.equal(mock.synthetic, true);
  assert.deepEqual(await mock.send(wake),
    { ok: true, synthetic: true, delivered: false });
  assert.deepEqual(await mock.send({ ...wake, deviceId: uuid(9) }),
    { expired: true, synthetic: true, delivered: false });
});

// ---------- WebRTC signaling ----------
const FP = Array.from({ length: 32 }, () => "AB").join(":");
const sdp = (type = "offer", extra = []) => [
  "v=0", "o=- 4611733050430602911 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
  "a=group:BUNDLE 0", "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "c=IN IP4 0.0.0.0", "a=mid:0", "a=ice-ufrag:abcd1234",
  "a=ice-pwd:abcdefghijklmnopqrstuvwx",
  `a=fingerprint:sha-256 ${FP}`,
  type === "offer" ? "a=setup:actpass" : "a=setup:active",
  "a=rtcp-mux", ...extra, "",
].join("\r\n");

test("sdp validation accepts DTLS offer/answer, summarises only", () => {
  const o = validateSdp({ type: "offer", sdp: sdp("offer") });
  assert.deepEqual(o.media, ["audio"]);
  assert.equal(o.setup, "actpass");
  assert.equal(o.fingerprint, FP);
  assert.ok(!("sdp" in o));
  assert.equal(validateSdp({ type: "answer", sdp: sdp("answer") }).setup,
    "active");
});

test("sdp validation refuses SDES, plaintext RTP, missing fingerprint", () => {
  throwsCode(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:x"]) }),
    "invalid_request");
  throwsCode(() => validateSdp({ type: "offer",
    sdp: sdp("offer").replace("UDP/TLS/RTP/SAVPF", "RTP/AVP") }),
    "invalid_request");
  throwsCode(() => validateSdp({ type: "offer",
    sdp: sdp("offer").replace(`a=fingerprint:sha-256 ${FP}\r\n`, "") }),
    "invalid_request");
  throwsCode(() => validateSdp({ type: "answer", sdp: sdp("offer") }),
    "invalid_request"); // answer must not be actpass
  throwsCode(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=x-url:https://evil.example/steal"]) }),
    "invalid_request");
  throwsCode(() => validateSdp({ type: "offer", sdp: "v=0\r\n" }),
    "invalid_request");
});

test("ice candidate grammar, address policy, end-of-candidates", () => {
  // B39-A: raddr obeys the private-host policy too (a private
  // raddr relayed the LAN address to the peer); fixture uses a
  // documentation-range public raddr. Private-raddr refusal is
  // pinned in b39-a-adv.test.mjs.
  const relay = "candidate:1 1 udp 16777215 203.0.113.7 3478 typ relay " +
    "raddr 198.51.100.5 rport 51234 generation 0 ufrag abcd1234";
  assert.equal(validateIceCandidate(relay).type, "relay");
  const hostPrivate =
    "candidate:2 1 udp 2130706431 192.168.1.5 51234 typ host generation 0";
  throwsCode(() => validateIceCandidate(hostPrivate), "invalid_request");
  assert.equal(validateIceCandidate(hostPrivate,
    { allowPrivateHost: true }).addressClass, "private");
  throwsCode(() => validateIceCandidate(
    "candidate:3 1 udp 1 host.local 51234 typ host"), "invalid_request");
  throwsCode(() => validateIceCandidate(
    "candidate:3 1 udp 1 224.0.0.1 51234 typ host"), "invalid_request");
  throwsCode(() => validateIceCandidate(
    "candidate:3 1 tcp 1 203.0.113.7 9 typ host"), "invalid_request");
  const payload = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  assert.equal(validateSignalPayload("ice",
    payload({ candidate: null })).endOfCandidates, true);
  assert.equal(validateSignalPayload("ice",
    payload({ candidate: relay, sdpMid: "0", sdpMLineIndex: 0 }))
    .candidate.type, "relay");
  assert.equal(validateSignalPayload("offer",
    payload({ type: "offer", sdp: sdp("offer") })).sdp.setup, "actpass");
  throwsCode(() => validateSignalPayload("offer",
    payload({ type: "answer", sdp: sdp("answer") })), "invalid_request");
  throwsCode(() => validateSignalPayload("ice", "!!!not-base64!!!"),
    "invalid_request");
});

test("turn contract: relay-required, short-lived creds, static refused", () => {
  const secret = "s".repeat(40);
  throwsCode(() => turnConfigContract({ urls: ["turn:turn.example.com"],
    secret, accountId: uuid(2) }), "unavailable"); // gate off
  throwsCode(() => turnConfigContract({ enabled: true,
    urls: ["stun:stun.example.com"], secret, accountId: uuid(2) }),
    "unavailable"); // stun-only under relay-required
  const cfg = turnConfigContract({ enabled: true,
    urls: ["turn:turn.example.com:3478?transport=udp",
      "turns:turn.example.com:5349?transport=tcp"],
    secret, accountId: uuid(2), ttlSeconds: 600 });
  assert.equal(cfg.relayRequired, true);
  assert.equal(validateIceServers(cfg.iceServers).ok, true);
  throwsCode(() => validateIceServers([{ urls: ["turn:turn.example.com"],
    username: "static-user", credential: "static-password-123" }]),
    "unavailable");
  throwsCode(() => turnConfigContract({ enabled: true,
    urls: ["turn:turn.example.com"], secret: "short",
    accountId: uuid(2) }), "unavailable");
});
