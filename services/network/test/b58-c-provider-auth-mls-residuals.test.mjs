// B58-C: snapshot-once / intrinsic-bind / principal-flip
// residuals on provider/auth/MLS/media/push/calling surfaces
// not covered by B50-C..B57-C. Direct construction only;
// integrated wiring passes frozen facades/plain principals,
// but the direct facade must pin/snapshot too (parity with
// the earlier slices). Test doubles only; no provider,
// credential or crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { attachments } from "../attachments.mjs";
import { privacyService, exportPreview } from "../privacy.mjs";
import { teleportService } from "../teleport.mjs";
import { pushTokenVault, fcmDispatchAdapter,
  mockFcmAdapter } from "../push-vault.mjs";
import { mediaGrants } from "../media-grants.mjs";

const code = (c) => (e) => e?.code === c;
const A = "123e4567-e89b-42d3-a456-426614174000";
const B = "123e4567-e89b-42d3-a456-426614174001";
const DEV = "123e4567-e89b-42d3-a456-426614174002";
const ATT = "123e4567-e89b-42d3-a456-426614174003";
const ROOM = "123e4567-e89b-42d3-a456-426614174004";
const NOW = 1_800_000_000_000;
const resolveA = async () => ({ accountId: A, deviceId: DEV });
const throwing = (field) => Object.defineProperty({}, field,
  { get() { throw new Error("RAW"); } });
const recordingDb = () => {
  const calls = { good: 0, evil: 0 };
  const db = { transaction: async () => { calls.good++; return "GOOD"; } };
  const swap = () => {
    db.transaction = async () => { calls.evil++; return "EVIL"; };
  };
  return { db, calls, swap };
};
const runningDb = (query = async () => ({ rows: [] })) => ({
  transaction: async (fn) => fn({ query }),
});

test("attachments: principal snapshotted once, shapeless sign_in",
  async () => {
    // Flipping accountId: the UPDATE deletes A's manifest,
    // the returned accountId (byte-store deletion key) was
    // re-read as B, deleting B's bytes for A's manifest.
    const removed = [];
    const store = { get: async () => null,
      remove: async (args) => { removed.push(args); } };
    const query = async (sql) => sql.includes("UPDATE orbit_attachments")
      ? { rows: [{ id: ATT, room_id: ROOM, size_bytes: 3,
          kind: "file", status: "deleted",
          expires_at: new Date(NOW), blob_ref: "blobref123" }] }
      : { rows: [] };
    let reads = 0;
    const flipping = async () => ({
      get accountId() { reads++; return reads === 1 ? A : B; },
      deviceId: DEV });
    const att = attachments(runningDb(query), flipping, () => NOW,
      { mediaEnabled: true, mediaObjectStore: store });
    await att.remove("access", { id: ATT });
    assert.deepEqual(removed, [{ accountId: A, blobRef: "blobref123" }]);
    // Shapeless / unreadable / non-uuid principal: pinned
    // sign_in, never raw and never reaching the UPDATE.
    for (const bad of [async () => null,
        async () => throwing("accountId"),
        async () => ({ accountId: "x", deviceId: DEV }),
        async () => ({ accountId: A, deviceId: "x" })]) {
      const svc = attachments(runningDb(query), bad, () => NOW);
      await assert.rejects(svc.remove("access", { id: ATT }),
        code("sign_in"));
    }
  });

test("privacy: transaction/query pinned, wiring fail-closed",
  async () => {
    const { db, calls, swap } = recordingDb();
    const svc = privacyService(db, resolveA, () => NOW);
    swap();
    assert.equal(await svc.exportPreview("access"), "GOOD");
    assert.deepEqual(calls, { good: 1, evil: 0 });
    // Shapeless database/resolve and a throwing clock:
    // pinned unavailable, never raw.
    for (const bad of [null, {}, "x", throwing("transaction")])
      await assert.rejects(
        privacyService(bad, resolveA, () => NOW).exportPreview("a"),
        code("unavailable"));
    await assert.rejects(
      privacyService(runningDb(), null, () => NOW).exportPreview("a"),
      code("unavailable"));
    await assert.rejects(
      privacyService(runningDb(), resolveA,
        () => { throw new Error("RAW"); }).exportPreview("a"),
      code("unavailable"));
    // Shapeless principal: pinned sign_in, never raw.
    for (const bad of [async () => null,
        async () => throwing("accountId"),
        async () => ({ accountId: "x" })])
      await assert.rejects(
        privacyService(runningDb(), bad, () => NOW).exportPreview("a"),
        code("sign_in"));
    // counts(): db.query was shape-checked then re-read, so a
    // flipping getter validated a benign query and ran an
    // evil one with the account id.
    let reads = 0, evil = 0;
    const client = { get query() {
      reads++;
      return reads === 1
        ? async () => ({ rows: [{ account: 1 }] })
        : async () => { evil++; return { rows: [{ account: 1 }] }; };
    } };
    // Row shape is incomplete, so counts refuses unavailable
    // either way; which query ran is the assertion.
    await assert.rejects(exportPreview(client, A, NOW),
      code("unavailable"));
    assert.equal(evil, 0);
    assert.equal(reads, 1);
  });

test("teleport: transaction pinned, callsApi read once",
  async () => {
    const { db, calls, swap } = recordingDb();
    const svc = teleportService(db, resolveA, () => NOW, null);
    swap();
    assert.equal(await svc.pending("access"), "GOOD");
    assert.deepEqual(calls, { good: 1, evil: 0 });
    // callsApi methods were read twice (typeof check + bind),
    // so a flipping getter validated the benign binding and
    // bound the evil one.
    let bindingReads = 0, moveReads = 0;
    const callsApi = {
      get teleportBinding() {
        bindingReads++;
        return bindingReads === 1
          ? () => ({ device: DEV }) : () => ({ device: B });
      },
      get moveDevice() {
        moveReads++;
        return moveReads === 1 ? () => true : () => false;
      },
    };
    const query = async (sql) => {
      if (sql.includes("INSERT INTO orbit_teleport_handovers"))
        return { rows: [{ id: ATT,
          expires_at: new Date(NOW + 60_000) }] };
      if (sql.includes("FROM orbit_devices"))
        return { rows: [{ ok: 1 }] };
      return { rows: [] };
    };
    const offer = teleportService(runningDb(query), resolveA,
      () => NOW, callsApi);
    const out = await offer.offer("access",
      { call: ROOM, targetDevice: B, clientId: ATT });
    assert.equal(typeof out.token, "string");
    assert.equal(bindingReads, 1);
    assert.equal(moveReads, 1);
    // Shapeless database/resolve: pinned, never raw.
    for (const bad of [null, {}, throwing("transaction")])
      await assert.rejects(
        teleportService(bad, resolveA, () => NOW, null)
          .pending("a"), code("unavailable"));
    await assert.rejects(
      teleportService(runningDb(), null, () => NOW, null)
        .pending("a"), code("sign_in"));
  });

test("push vault: array options/args are shapeless", async () => {
  const key = new Uint8Array(32).fill(7);
  const arr = (fields) => Object.assign([], fields);
  assert.throws(() => pushTokenVault(arr(
    { enabled: true, mode: "lab", key })), code("unavailable"));
  assert.throws(() => fcmDispatchAdapter(arr(
    { enabled: true, projectId: "adda-test",
      getAccessToken: async () => "x".repeat(20),
      vault: { resolveForDispatch: async () => "t".repeat(20) } })),
    code("unavailable"));
  assert.throws(() => mockFcmAdapter(arr(
    { expiredDevices: [], maxLog: 10 })), code("invalid_request"));
  const vault = pushTokenVault({ enabled: true, mode: "lab", key });
  const reg = arr({ accountId: "acct1", deviceId: "dev1",
    provider: "fcm", token: "t".repeat(20) });
  assert.throws(() => vault.register(reg), code("invalid_request"));
  assert.throws(() => vault.unregister(arr(
    { deviceId: "dev1", provider: "fcm" })), code("invalid_request"));
  assert.throws(() => vault.resolveForDispatch(arr(
    { deviceId: "dev1", provider: "fcm" })), code("invalid_request"));
  assert.equal(vault.has(arr(
    { deviceId: "dev1", provider: "fcm" })), false);
  assert.equal(vault.size(), 0);
});

test("media grants: array options/principal/manifest shapeless",
  async () => {
    const store = { put: async () => ({}), get: async () => null };
    const authorize = async () => true;
    const arr = (fields) => Object.assign([], fields);
    assert.throws(() => mediaGrants(arr(
      { enabled: true, mode: "lab", objectStore: store, authorize })),
      code("unavailable"));
    const svc = mediaGrants({ enabled: true, mode: "lab",
      objectStore: store, authorize, clock: () => NOW });
    const manifest = { roomId: ROOM, ownerAccountId: A,
      blobRef: "blobref123",
      sha256: createHash("sha256").update("abc").digest("base64url"),
      sizeBytes: 3, kind: "file",
      encryption: { clientEncrypted: true, scheme: "aes-gcm",
        keyId: "keyid123", nonce: "nonce123" } };
    await assert.rejects(svc.createUploadSession(
      arr({ accountId: A, deviceId: DEV }), manifest),
      code("invalid_request"));
    await assert.rejects(svc.createUploadSession(
      { accountId: A, deviceId: DEV }, arr(manifest)),
      code("invalid_request"));
  });
