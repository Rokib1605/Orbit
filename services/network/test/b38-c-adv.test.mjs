// B38-C adversarial pass over B37-B/C + B38-B surfaces.
// Reproduce-first: each test pins a defect found probing the
// merged tree; fixes live in b38-c-work/overlay-adv.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { pushTokenVault, fcmDispatchAdapter } from "../push-vault.mjs";
import { validateSdp, validateIceCandidate }
  from "../webrtc-signaling.mjs";
import { createAuthCeremony } from "../auth-ceremony.mjs";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const fails = (fn, code) => assert.rejects(fn, (e) => e.code === code);
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);

function fakeLibrary(overrides = {}) {
  return {
    name: "test-double", version: "0.0.0", ciphersuite: 1,
    createGroup: async ({ memberDeviceIds }) => ({ epoch: 0,
      commit: blob("c0"), welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w-" + d) })) }),
    addMembers: async ({ epoch, deviceIds }) => ({ epoch: epoch + 1,
      commit: blob("ca"), welcomes: deviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w-" + d) })) }),
    removeMembers: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("cr"), welcomes: [] }),
    update: async ({ epoch }) =>
      ({ epoch: epoch + 1, commit: blob("cu"), welcomes: [] }),
    processWelcome: async ({ deviceId }) =>
      ({ epoch: 3, roster: [deviceId, uuid(9)] }),
    encrypt: async ({ epoch }) =>
      ({ epoch, ciphertext: blob("ct") }),
    decrypt: async () => ({ plaintext: "hi" }),
    ...overrides,
  };
}

// D1: a failed remove suspends the group; an update/add commit
// must not clear that suspension while the revoked device is
// still in the roster (only a successful remove may).
test("mls: update/add cannot clear failed-remove suspension", async () => {
  let failRemove = true;
  const a = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    removeMembers: async ({ epoch }) => {
      if (failRemove) throw new Error("boom");
      return { epoch: epoch + 1, commit: blob("cr"), welcomes: [] };
    } }) });
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: [uuid(3)] });
  await fails(() => a.removeMembers(
    { roomId: uuid(1), deviceIds: [uuid(3)] }), "unavailable");
  assert.equal(a.state(uuid(1)).suspended, true);
  await fails(() => a.update(
    { roomId: uuid(1), deviceId: uuid(2) }), "unavailable");
  await fails(() => a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] }),
    "unavailable");
  assert.equal(a.state(uuid(1)).suspended, true);
  assert.ok(a.state(uuid(1)).roster.includes(uuid(3)));
  await fails(() => a.encrypt({ roomId: uuid(1), deviceId: uuid(2),
    plaintext: "x" }), "unavailable");
  // A successful remove is the only way back.
  failRemove = false;
  const r = await a.removeMembers(
    { roomId: uuid(1), deviceIds: [uuid(3)] });
  assert.equal(r.suspended, false);
  assert.ok(!r.roster.includes(uuid(3)));
  await a.encrypt({ roomId: uuid(1), deviceId: uuid(2),
    plaintext: "x" });
});

// D1b: concurrent mutating ops on one room serialize; a second
// create cannot overwrite the first, concurrent adds both land
// in epoch order instead of forking the library.
test("mls: concurrent create/add serialize per room", async () => {
  const a = mlsGroupLifecycle(
    { enabled: true, library: fakeLibrary() });
  const creates = await Promise.allSettled([
    a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
      memberDeviceIds: [uuid(3)] }),
    a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(4),
      memberDeviceIds: [uuid(5)] }),
  ]);
  assert.equal(creates[0].status, "fulfilled");
  assert.equal(creates[1].status, "rejected");
  assert.equal(creates[1].reason.code, "id_conflict");
  assert.deepEqual(a.state(uuid(1)).roster, [uuid(2), uuid(3)]);
  const adds = await Promise.all([
    a.addMembers({ roomId: uuid(1), deviceIds: [uuid(4)],
      keyPackages: [{ deviceId: uuid(4), package: blob("kp4") }] }),
    a.addMembers({ roomId: uuid(1), deviceIds: [uuid(5)],
      keyPackages: [{ deviceId: uuid(5), package: blob("kp5") }] }),
  ]);
  assert.deepEqual(adds.map((r) => r.epoch), [1, 2]);
  assert.deepEqual(a.state(uuid(1)).roster,
    [uuid(2), uuid(3), uuid(4), uuid(5)]);
});

// D1c: processWelcome roster must be unique and bounded like
// createGroup's (creator + <=256 members).
test("mls: processWelcome rejects duplicate/oversized roster", async () => {
  const dup = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    processWelcome: async ({ deviceId }) =>
      ({ epoch: 1, roster: [deviceId, uuid(9), uuid(9)] }) }) });
  await fails(() => dup.processWelcome(
    { roomId: uuid(1), deviceId: uuid(2), welcome: blob("w") }),
    "unavailable");
  const big = mlsGroupLifecycle({ enabled: true, library: fakeLibrary({
    processWelcome: async ({ deviceId }) => ({ epoch: 1,
      roster: [deviceId,
        ...Array.from({ length: 300 }, (_, i) => uuid(1000 + i))] }) }) });
  await fails(() => big.processWelcome(
    { roomId: uuid(1), deviceId: uuid(2), welcome: blob("w") }),
    "unavailable");
});

// D2: IPv4-mapped/expanded/documentation addresses must not
// classify as public (private-host and relay policy bypass).
test("ice: mapped/expanded/reserved addresses are not public", () => {
  for (const addr of ["::ffff:127.0.0.1", "::ffff:192.168.1.5",
      "::ffff:7f00:1", "0:0:0:0:0:0:0:1",
      "198.18.0.5", "100::1",
      "fec0::1"]) {
    throwsCode(() => validateIceCandidate(
      `candidate:1 1 udp 100 ${addr} 5000 typ host`),
      "invalid_request");
    throwsCode(() => validateIceCandidate(
      `candidate:1 1 udp 100 ${addr} 5000 typ relay ` +
      "raddr 8.8.8.8 rport 5000"), "invalid_request");
  }
  // srflx/prflx are reflexive (public) by definition.
  throwsCode(() => validateIceCandidate(
    "candidate:1 1 udp 100 192.168.1.5 5000 typ srflx " +
    "raddr 192.168.1.5 rport 5000"), "invalid_request");
  // Genuine public addresses still pass, incl. mapped public.
  assert.equal(validateIceCandidate(
    "candidate:1 1 udp 100 8.8.8.8 5000 typ host").addressClass,
    "public");
  assert.equal(validateIceCandidate(
    "candidate:1 1 udp 100 ::ffff:8.8.8.8 5000 typ host")
    .addressClass, "public");
});

// D3: SDP c=/o= LAN addresses leak past the candidate policy;
// distinct fingerprints/ufrags make the summary ambiguous.
// Chrome placeholders (o=127.0.0.1, c=0.0.0.0) stay accepted.
test("sdp: LAN c=/o= refused, placeholders ok, one fingerprint", () => {
  const fp = Array(32).fill("AB").join(":");
  const fp2 = Array(32).fill("CD").join(":");
  const make = ({ origin = "127.0.0.1", conn = "0.0.0.0",
      fps = [fp, fp], ufrags = ["abcd", "abcd"] } = {}) =>
    ["v=0", `o=- 1 1 IN IP4 ${origin}`, "s=-",
     `c=IN IP4 ${conn}`, "t=0 0",
     "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=mid:0",
     `a=fingerprint:sha-256 ${fps[0]}`,
     `a=ice-ufrag:${ufrags[0]}`,
     "a=ice-pwd:abcdefghijklmnopqrstuv", "a=setup:actpass",
     "m=video 9 UDP/TLS/RTP/SAVPF 96", "a=mid:1",
     `a=fingerprint:sha-256 ${fps[1]}`,
     `a=ice-ufrag:${ufrags[1]}`,
     "a=ice-pwd:abcdefghijklmnopqrstuv", "a=setup:actpass",
    ].join("\r\n");
  assert.equal(validateSdp({ type: "offer", sdp: make() })
    .media.length, 2);
  throwsCode(() => validateSdp({ type: "offer",
    sdp: make({ conn: "192.168.1.5" }) }), "invalid_request");
  throwsCode(() => validateSdp({ type: "offer",
    sdp: make({ origin: "10.0.0.5" }) }), "invalid_request");
  throwsCode(() => validateSdp({ type: "offer",
    sdp: make({ fps: [fp, fp2] }) }), "invalid_request");
  throwsCode(() => validateSdp({ type: "offer",
    sdp: make({ ufrags: ["abcd", "wxyz"] }) }), "invalid_request");
});

// D4: FCM 404/NOT_FOUND for a wrong project must not prune
// every token as expired; only UNREGISTERED / invalid-token
// details mean the registration is dead.
test("fcm: project 404 is unavailable, UNREGISTERED expires", async () => {
  const vault = pushTokenVault(
    { enabled: true, mode: "lab", key: randomBytes(32) });
  vault.register({ accountId: uuid(2), deviceId: uuid(3),
    provider: "fcm", token: "token-token-token-1234" });
  const adapter = (status, payload) => fcmDispatchAdapter({
    enabled: true, vault, projectId: "wrong-project-1",
    getAccessToken: async () => "access-token-123456",
    fetchImpl: async () => ({ status, json: async () => payload }) });
  const msg = { deviceId: uuid(3), provider: "fcm",
    kind: "message", dedupKey: "d1" };
  await fails(() => adapter(404, { error: { status: "NOT_FOUND",
    message: "Requested entity was not found." } }).send(msg),
    "unavailable");
  assert.deepEqual(await adapter(404, { error: {
    status: "NOT_FOUND", message: "not registered",
    details: [{ errorCode: "UNREGISTERED" }] } }).send(msg),
    { expired: true });
});

// D5: mint must bind exactly what authorize saw; caller
// mutation of manifest/principal during the authorize await
// cannot retarget the session.
test("media: mint snapshots manifest/principal before authorize", async () => {
  const bytes = Buffer.from("ciphertext-bytes");
  const digest = createHash("sha256").update(bytes)
    .digest("base64url");
  const store = syntheticObjectStore({ mode: "lab" });
  const manifest = { roomId: uuid(1), ownerAccountId: uuid(2),
    blobRef: "blob-ref-1", sha256: digest, sizeBytes: bytes.length,
    kind: "file", encryption: { clientEncrypted: true,
      scheme: "aes-gcm", keyId: "key-id-123", nonce: "nonce-1234" } };
  const principal = { accountId: uuid(2), deviceId: uuid(3) };
  const mg = mediaGrants({ enabled: true, mode: "lab",
    objectStore: store,
    authorize: async ({ blobRef }) => {
      if (blobRef === "blob-ref-1") {
        manifest.blobRef = "victim-blob";
        manifest.ownerAccountId = uuid(9);
        principal.accountId = uuid(9);
      }
      return true;
    } });
  const s = await mg.createUploadSession(principal, manifest);
  assert.equal(s.blobRef, "blob-ref-1");
  const up = await mg.upload(
    { accountId: uuid(2), deviceId: uuid(3) }, s.token, bytes);
  assert.equal(up.blobRef, "blob-ref-1");
  await fails(() => store.get({ accountId: uuid(9),
    blobRef: "victim-blob", sha256: digest }), "unavailable");
});

// D6: discovery cooldown survives a broken/backward clock
// (no per-request hammering), and status reason clears after
// the provider recovers.
test("auth: cooldown holds under broken clock, reason clears", async () => {
  const env = { ADDA_MODE: "lab",
    OIDC_ISSUER: "https://idp.example.org",
    OIDC_CLIENT_ID: "client-1",
    OIDC_CLIENT_SECRET: "secret-secret-secret",
    OIDC_REDIRECT_URI: "https://app.example.org/auth/callback" };
  let loads = 0, now = 1_000_000, fail = true;
  const cer = createAuthCeremony(null, { env, clock: () => now,
    loadEnrollment: async () => {
      loads++;
      if (fail) throw new Error("down");
      return { begin: async () => ({ url: "u" }),
        finish: async () => {}, requestDeviceApproval: async () => {},
        reviewDevice: async () => {}, decideDevice: async () => {},
        claimDevice: async () => {}, recover: async () => {} };
    } });
  await fails(() => cer.begin("x"), "auth_unavailable");
  assert.equal(loads, 1);
  now = NaN;
  await fails(() => cer.begin("x"), "auth_unavailable");
  now = 500_000; // stepped back before the failure stamp
  await fails(() => cer.begin("x"), "auth_unavailable");
  assert.equal(loads, 1);
  now = 1_000_000 + 31_000;
  fail = false;
  assert.deepEqual(await cer.begin("x"), { url: "u" });
  assert.equal(cer.status().reason, null);
});

// D7: durable disconnect/clear tombstone never regresses below
// a future clientAt, so a queued set replay cannot resurrect
// status after logout; disconnect of an unknown account is a
// no-op false, not an FK throw.
test("durable availability: tombstone monotonic, unknown disconnect", async (t) => {
  const db = await testDatabase(t);
  const a = randomUUID(), da = randomUUID();
  await db.transaction((c) => c.query(
    "INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a])
    .then(() => c.query(
      "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [da, a])));
  let now = Date.now();
  const s = sessions(db, () => now, { durableAvailability: true });
  const access = (await s.issue(
    { issuer: "test", subject: a, deviceId: da })).access;
  const futureClientAt = now + 4 * 60_000;
  await s.availability.set(access, { status: "busy",
    ttlMinutes: 60, clientAt: futureClientAt });
  assert.equal(await s.availability.disconnect(a), true);
  // Queued replay of the pre-logout set (same clientAt) and a
  // set stamped at receipt time both stay blocked.
  await fails(() => s.availability.set(access, { status: "busy",
    ttlMinutes: 60, clientAt: futureClientAt }), "id_conflict");
  await fails(() => s.availability.set(access, { status: "busy",
    ttlMinutes: 60, clientAt: now }), "id_conflict");
  assert.equal(
    await s.availability.disconnect(randomUUID()), false);
});
