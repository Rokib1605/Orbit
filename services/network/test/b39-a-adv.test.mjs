// B39-A adversarial pass over the B38-C merged tree.
// Reproduce-first: each test pins a defect found probing the
// exact B38 checkpoint tree (261 files, bb018f45).
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { pushTokenVault, fcmDispatchAdapter } from "../push-vault.mjs";
import { validateSdp, validateIceCandidate }
  from "../webrtc-signaling.mjs";
import { availabilityService } from "../availability.mjs";
import { durableAvailabilityService }
  from "../availability-durable.mjs";
import { testDatabase } from "./database-fixture.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const fails = (fn, code) => assert.rejects(fn, (e) => e.code === code);
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);

// D1: the candidate address policy checked the main address
// (and SDP c=/o=) but not the ICE related address: a relay/
// srflx candidate with raddr 192.168.x.x relayed the LAN
// address to the peer verbatim, and a host candidate could
// carry a private raddr extension. SDP a=rtcp IN IP4 <lan>
// leaked the same way past the c=/o= check.
test("ice/sdp: private raddr and a=rtcp LAN address refused", () => {
  for (const cand of [
    "candidate:1 1 udp 100 203.0.113.7 3478 typ relay " +
      "raddr 192.168.1.5 rport 51234",
    "candidate:1 1 udp 100 203.0.113.7 51234 typ srflx " +
      "raddr 10.0.0.5 rport 51234",
    "candidate:1 1 udp 100 8.8.8.8 51234 typ host " +
      "raddr 172.16.0.5 rport 51234",
    "candidate:1 1 udp 100 203.0.113.7 3478 typ relay " +
      "raddr ::ffff:192.168.1.5 rport 51234",
    "candidate:1 1 udp 100 203.0.113.7 3478 typ relay " +
      "raddr 127.0.0.1 rport 51234",
  ]) throwsCode(() => validateIceCandidate(cand), "invalid_request");
  // Public raddr and explicit private-host opt-in still pass.
  assert.equal(validateIceCandidate(
    "candidate:1 1 udp 100 203.0.113.7 3478 typ relay " +
    "raddr 198.51.100.5 rport 51234").type, "relay");
  assert.equal(validateIceCandidate(
    "candidate:1 1 udp 100 203.0.113.7 3478 typ relay " +
    "raddr 192.168.1.5 rport 51234",
    { allowPrivateHost: true }).type, "relay");

  const fp = Array(32).fill("AB").join(":");
  const make = (extra) => ["v=0", "o=- 1 1 IN IP4 127.0.0.1",
    "s=-", "c=IN IP4 0.0.0.0", "t=0 0",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=mid:0",
    `a=fingerprint:sha-256 ${fp}`, "a=ice-ufrag:abcd",
    "a=ice-pwd:abcdefghijklmnopqrstuv", "a=setup:actpass",
    extra].join("\r\n");
  throwsCode(() => validateSdp({ type: "offer",
    sdp: make("a=rtcp:9 IN IP4 192.168.1.5") }), "invalid_request");
  throwsCode(() => validateSdp({ type: "offer",
    sdp: make("a=rtcp:9 IN IP6 fe80::1") }), "invalid_request");
  assert.equal(validateSdp({ type: "offer",
    sdp: make("a=rtcp:9 IN IP4 0.0.0.0") }).media.length, 1);
  assert.equal(validateSdp({ type: "offer",
    sdp: make("a=rtcp-mux") }).media.length, 1);
});

// D2: media mint snapshot the caller objects (B38-C) but the
// snapshot principal object itself was handed to authorize,
// so an authorizer mutating it retargeted the binding; and
// redeem passed the caller's live principal object to the
// re-authorizer, so caller mutation after consume changed
// who the re-authorization was evaluated for.
test("media: authorize cannot retarget, redeem principal bound", async () => {
  const bytes = Buffer.from("ciphertext-bytes");
  const digest = createHash("sha256").update(bytes)
    .digest("base64url");
  const manifest = () => ({ roomId: uuid(1),
    ownerAccountId: uuid(2), blobRef: "blob-ref-1",
    sha256: digest, sizeBytes: bytes.length, kind: "file",
    encryption: { clientEncrypted: true, scheme: "aes-gcm",
      keyId: "key-id-123", nonce: "nonce-1234" } });

  // Authorizer mutates the principal it was handed at mint.
  const mg1 = mediaGrants({ enabled: true, mode: "lab",
    objectStore: syntheticObjectStore({ mode: "lab" }),
    authorize: async ({ principal }) => {
      principal.accountId = uuid(9);
      principal.deviceId = uuid(9);
      return true;
    } });
  const s1 = await mg1.createUploadSession(
    { accountId: uuid(2), deviceId: uuid(3) }, manifest());
  const up1 = await mg1.upload(
    { accountId: uuid(2), deviceId: uuid(3) }, s1.token, bytes);
  assert.equal(up1.blobRef, "blob-ref-1");

  // Caller mutates its principal object after presenting the
  // token; the re-authorizer must still see the bound account.
  const seen = [];
  const mg2 = mediaGrants({ enabled: true, mode: "lab",
    objectStore: syntheticObjectStore({ mode: "lab" }),
    authorize: async ({ principal }) => {
      await new Promise((r) => setImmediate(r));
      seen.push(principal.accountId);
      return principal.accountId === uuid(2);
    } });
  const s2 = await mg2.createUploadSession(
    { accountId: uuid(2), deviceId: uuid(3) }, manifest());
  const caller = { accountId: uuid(2), deviceId: uuid(3) };
  const pending = mg2.upload(caller, s2.token, bytes);
  caller.accountId = uuid(9);
  caller.deviceId = uuid(9);
  const up2 = await pending;
  assert.equal(up2.blobRef, "blob-ref-1");
  assert.deepEqual(seen, [uuid(2), uuid(2), uuid(2)]); // B85 post-put re-auth
});

// D3: availability set validated data.* up front, then read
// status/ttlMinutes/quiet window again inside the transaction
// after the resolve await -- caller mutation during that
// await bypassed validation (unbounded ttl, invalid status /
// quiet window) on both the process-local and durable paths.
test("availability: set snapshots data before resolve await", async (t) => {
  const now = Date.now();
  const data = { status: "busy", ttlMinutes: 60,
    clientAt: now };
  const local = availabilityService(
    { transaction: async (fn) => fn({}) },
    async () => {
      data.status = "quiet";
      data.ttlMinutes = 60 * 24 * 365;
      data.quietStart = 99999;
      data.quietEnd = -5;
      return { accountId: uuid(2) };
    }, () => now);
  const r = await local.set("access", data);
  assert.equal(r.status, "busy");
  assert.equal(r.expiresAt.getTime(), now + 60 * 60000);

  const db = await testDatabase(t);
  const a = randomUUID();
  await db.transaction((c) => c.query(
    "INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]));
  const data2 = { status: "busy", ttlMinutes: 60,
    clientAt: now };
  const durable = durableAvailabilityService(db, async () => {
    data2.status = "quiet";
    data2.ttlMinutes = 60 * 24 * 365;
    data2.quietStart = 99999;
    data2.quietEnd = -5;
    return { accountId: a };
  }, () => now);
  const r2 = await durable.set("access", data2);
  assert.equal(r2.status, "busy");
  assert.equal(r2.expiresAt.getTime(), now + 60 * 60000);
});

// D4: createGroup caps the roster at creator+256 and
// processWelcome at 257, but addMembers had no cap, so the
// roster (and every rosterHash/view) grew without bound.
test("mls: addMembers cannot grow roster past 257", async () => {
  const library = {
    name: "test-double", version: "0.0.0", ciphersuite: 1,
    // B73-A: per-device Welcome blobs (B72-C refuses
    // one Welcome blob shared by two devices; the
    // shared blob("w") fixture was stale).
    createGroup: async ({ memberDeviceIds }) => ({ epoch: 0,
      commit: blob("c0"), welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w" + d) })) }),
    addMembers: async ({ epoch, deviceIds }) =>
      ({ epoch: epoch + 1, commit: blob("ca"),
        welcomes: deviceIds.map((d) =>
          ({ deviceId: d, welcome: blob("w" + d) })) }),
    removeMembers: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("cr"), welcomes: [] }),
    update: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("cu"), welcomes: [] }),
    processWelcome: async ({ deviceId }) =>
      ({ epoch: 1, roster: [deviceId] }),
    encrypt: async ({ epoch }) => ({ epoch, ciphertext: blob("ct") }),
    decrypt: async () => ({ plaintext: "hi" }),
  };
  const a = mlsGroupLifecycle({ enabled: true, library });
  const members = Array.from({ length: 255 },
    (_, i) => uuid(1000 + i));
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: members });
  const filled = await a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(2000)],
    keyPackages: [{ deviceId: uuid(2000), package: blob("kp") }] });
  assert.equal(filled.roster.length, 257);
  await fails(() => a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(2001)],
    keyPackages: [{ deviceId: uuid(2001), package: blob("kp") }] }),
    "invalid_request");
  assert.equal(a.state(uuid(1)).roster.length, 257);
});

// D5: a malformed FCM error payload (details not an array, or
// find not a function) threw an uncaught TypeError instead of
// the fail-closed unavailable the dispatcher contract expects.
test("fcm: malformed error details fail closed unavailable", async () => {
  const vault = pushTokenVault(
    { enabled: true, mode: "lab", key: randomBytes(32) });
  vault.register({ accountId: uuid(2), deviceId: uuid(3),
    provider: "fcm", token: "token-token-token-1234" });
  const adapter = (payload) => fcmDispatchAdapter({
    enabled: true, vault, projectId: "wrong-project-1",
    getAccessToken: async () => "access-token-123456",
    fetchImpl: async () => ({ status: 400,
      json: async () => payload }) });
  const msg = { deviceId: uuid(3), provider: "fcm",
    kind: "message", dedupKey: "d1" };
  await fails(() => adapter({ error: { status: "INVALID_ARGUMENT",
    message: "bad token", details: { find: "nope" } } }).send(msg),
    "unavailable");
  await fails(() => adapter({ error: { status: "INVALID_ARGUMENT",
    message: "bad token", details: "UNREGISTERED" } }).send(msg),
    "unavailable");
  await fails(() => adapter({ error: "boom" }).send(msg),
    "unavailable");
});
