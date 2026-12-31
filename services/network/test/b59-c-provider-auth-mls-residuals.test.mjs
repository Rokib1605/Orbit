// B59-C: snapshot-once / intrinsic-bind / fail-closed
// residuals on provider/auth/MLS/media/push/calling surfaces
// not covered by B50-C..B58-C. Direct construction only;
// integrated wiring passes frozen facades/plain objects, but
// the direct facade must pin/snapshot too (parity with the
// earlier slices). Test doubles only; no provider, credential
// or crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { audit } from "../audit.mjs";
import { redactForLog, safeLogLine, scanForSecrets,
  scrubString } from "../log-redaction.mjs";
import { validateSdp, validateIceServers }
  from "../webrtc-signaling.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";

const code = (c) => (e) => e?.code === c;
const A = "123e4567-e89b-42d3-a456-426614174000";
const B = "123e4567-e89b-42d3-a456-426614174001";
const DEV = "123e4567-e89b-42d3-a456-426614174002";
const ROOM = "123e4567-e89b-42d3-a456-426614174004";
const arrayWith = (fields) => Object.assign([], fields);

test("audit: guard row snapshotted once, flip cannot drop row", async () => {
  // rows[0] was read three times (truthy, typeof, .present),
  // so a flipping element validated as table-present and
  // then read present:null, silently dropping the audit row
  // while the protected action committed (verified).
  let reads = 0, inserts = 0;
  const rows = [];
  Object.defineProperty(rows, "0", { get() {
    reads++;
    return reads < 3 ? { present: "orbit_security_audit" }
      : { present: null };
  } });
  const db = { query: async (sql) => {
    if (sql.includes("to_regclass")) return { rows };
    inserts++;
    return { rows: [] };
  } };
  await audit(db, "logout_all", A);
  assert.equal(inserts, 1);
  assert.equal(reads, 1);
  // A throwing present getter / array row is the pinned
  // audit_table_check_failed, never a raw crash or a drop.
  const throwing = { query: async () => ({ rows: [
    Object.defineProperty({}, "present",
      { get() { throw new Error("RAW"); } })] }) };
  await assert.rejects(audit(throwing, "logout_all", A),
    /audit_table_check_failed/);
  const arrayRow = { query: async () => ({ rows: [
    arrayWith({ present: null })] }) };
  await assert.rejects(audit(arrayRow, "logout_all", A),
    /audit_table_check_failed/);
  // Genuine pre-029 absent table still returns without insert.
  const absent = { query: async () => ({ rows: [{ present: null }] }) };
  await audit(absent, "logout_all", A);
});

test("log-redaction: options/secrets read once, never throws raw", () => {
  // options.secrets was read twice (Array.isArray + value)
  // outside the guard, so a flipping/throwing getter crashed
  // the logger raw (verified); safeLogLine destructured
  // options unguarded and accepted array options carrying
  // secrets/ts; scanForSecrets/scrubString threw raw on
  // unreadable input instead of failing closed.
  let reads = 0;
  const flipping = {};
  Object.defineProperty(flipping, "secrets", { get() {
    reads++;
    if (reads > 1) throw new Error("RAW");
    return ["hunter2secret"];
  } });
  assert.equal(redactForLog("x hunter2secret y", flipping),
    "x [redacted] y");
  assert.equal(reads, 1);
  const throwing = Object.defineProperty({}, "secrets",
    { get() { throw new Error("RAW"); } });
  assert.equal(typeof safeLogLine("info", "evt", {}, throwing),
    "string");
  const line = JSON.parse(safeLogLine("info", "evt",
    { a: "hunter2secret" },
    arrayWith({ secrets: ["hunter2secret"],
      ts: "2026-01-01T00:00:00Z" })));
  assert.notEqual(line.ts, "2026-01-01T00:00:00Z");
  assert.equal(scrubString({ toString() {
    throw new Error("RAW"); } }), "[redacted]");
  const labelled = { good: "hunter2secret" };
  Object.defineProperty(labelled, "bad",
    { enumerable: true, get() { throw new Error("RAW"); } });
  assert.deepEqual(scanForSecrets("clean", labelled), ["bad"]);
  assert.deepEqual(scanForSecrets(
    { toString() { throw new Error("RAW"); } },
    { good: "hunter2secret" }), ["good"]);
  // Plain wiring still scrubs exactly as before.
  assert.equal(safeLogLine("info", "evt",
    { a: "hunter2secret" }, { secrets: ["hunter2secret"] })
    .includes("hunter2secret"), false);
});

test("webrtc: array args/options are shapeless, not validated", () => {
  // validateSdp destructured an array carrying type/sdp and
  // validated it; validateIceServers accepted array/null
  // options carrying now (privateHostAllowed parity missed).
  const sdp = ["v=0", "o=- 1 1 IN IP4 203.0.113.1", "s=-",
    "t=0 0",
    "a=fingerprint:sha-256 " + Array(32).fill("AB").join(":"),
    "a=ice-ufrag:abcd", "a=ice-pwd:" + "a".repeat(22),
    "a=setup:actpass", "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "a=mid:0"].join("\r\n");
  assert.equal(validateSdp({ type: "offer", sdp }).type, "offer");
  assert.throws(() => validateSdp(arrayWith({ type: "offer", sdp })),
    code("invalid_request"));
  const stun = [{ urls: ["stun:stun.example.com"] }];
  assert.equal(validateIceServers(stun).ok, true);
  assert.throws(() => validateIceServers(stun,
    arrayWith({ now: Date.now() })), code("invalid_request"));
  assert.throws(() => validateIceServers(stun, null),
    code("invalid_request"));
});

test("media-grants: nested array descriptor/store laundered by spread", async () => {
  // B58-C rejected array options/principal/manifest, but the
  // nested encryption descriptor was spread-snapshotted, so
  // an array carrying the fields became a plain object and
  // minted a session (verified); an array objectStore
  // carrying put/get likewise wired the facade, and an array
  // store result carrying sizeBytes/duplicate was served.
  const sha = createHash("sha256").update("x").digest("base64url");
  const manifest = (encryption) => ({ roomId: ROOM,
    ownerAccountId: A, blobRef: "blobref123", sha256: sha,
    sizeBytes: 1, kind: "file", encryption });
  const enc = { clientEncrypted: true, scheme: "aes-gcm",
    keyId: "keyid123", nonce: "nonce123" };
  const store = { put: async () => ({ sizeBytes: 1,
      duplicate: false }),
    get: async () => Buffer.from("x") };
  const mg = mediaGrants({ enabled: true, mode: "lab",
    objectStore: store, authorize: async () => true });
  await assert.rejects(mg.createUploadSession(
    { accountId: A, deviceId: DEV }, manifest(arrayWith(enc))),
    code("invalid_request"));
  assert.throws(() => mediaGrants({ enabled: true, mode: "lab",
    objectStore: arrayWith(store), authorize: async () => true }),
    code("unavailable"));
  const up = await mg.createUploadSession(
    { accountId: A, deviceId: DEV }, manifest(enc));
  const lying = mediaGrants({ enabled: true, mode: "lab",
    objectStore: { put: async () => arrayWith(
        { sizeBytes: 1, duplicate: false }),
      get: async () => Buffer.from("x") },
    authorize: async () => true });
  const up2 = await lying.createUploadSession(
    { accountId: A, deviceId: DEV }, manifest(enc));
  await assert.rejects(lying.upload(
    { accountId: A, deviceId: DEV }, up2.token, Buffer.from("x")),
    code("unavailable"));
  assert.ok(up.token);
});

test("mls-adapter: array wiring/entries are shapeless", async () => {
  // Array options/library carrying enabled+methods minted a
  // ready adapter, and array key-package/welcome entries
  // were spread-laundered into plain objects and accepted
  // (verified), defeating noForbidden's array refusal.
  const lib = { name: "x", version: "1", ciphersuite: 1,
    createGroup: async () => ({ epoch: 0, commit: "abc",
      welcomes: [] }),
    addMembers: async (a) => ({ epoch: 1, commit: "def",
      welcomes: a.deviceIds.map((d) =>
        ({ deviceId: d, welcome: "wel" })) }),
    removeMembers: async () => ({ epoch: 2, commit: "g",
      welcomes: [] }),
    update: async () => ({ epoch: 1, commit: "g", welcomes: [] }),
    processWelcome: async () => ({ epoch: 0, roster: [A] }),
    encrypt: async () => ({ epoch: 0, ciphertext: "ct" }),
    decrypt: async () => ({ plaintext: "pt" }) };
  const arrayWiring = mlsGroupLifecycle(arrayWith(
    { enabled: true, library: arrayWith(lib) }));
  assert.equal(arrayWiring.status().enabled, false);
  await assert.rejects(arrayWiring.createGroup(
    { roomId: ROOM, creatorDeviceId: A, memberDeviceIds: [] }),
    code("unavailable"));
  const ad = mlsGroupLifecycle({ enabled: true, library: lib });
  await ad.createGroup({ roomId: ROOM, creatorDeviceId: A,
    memberDeviceIds: [] });
  await assert.rejects(ad.addMembers({ roomId: ROOM,
    deviceIds: [B],
    keyPackages: [arrayWith({ deviceId: B, package: "pkg123" })] }),
    code("invalid_request"));
  // Welcome entry array from the library fails closed too.
  const badWelcome = mlsGroupLifecycle({ enabled: true,
    library: { ...lib,
      createGroup: async () => ({ epoch: 0, commit: "abc",
        welcomes: [arrayWith({ deviceId: B, welcome: "wel" })] }) } });
  await assert.rejects(badWelcome.createGroup(
    { roomId: ROOM, creatorDeviceId: A, memberDeviceIds: [B] }),
    code("unavailable"));
});
