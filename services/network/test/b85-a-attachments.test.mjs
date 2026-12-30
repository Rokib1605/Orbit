// B85-A: provider-independent attachment storage transport.
// Streaming put/get with incremental digest verification and
// early size-cap abort, resumable staged uploads (offset +
// lost-ack retry), cancellation, orphan cleanup (expiry sweep,
// abort, delete-kills-staged, post-put re-authorization), and
// revocation denying live/in-flight media sessions. Synthetic
// store only; no provider, no invented crypto (SHA-256 digest
// of client ciphertext), flags/gates untouched (default OFF).
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID as uuid } from "node:crypto";
import { syntheticObjectStore, OBJECT_STORE_MAX_BYTES,
  ATTACHMENT_MAX_BYTES, MEDIA_CHUNK_MAX_BYTES }
  from "../object-store.mjs";
import { mediaGrants, MEDIA_SESSION_TTL_MS } from "../media-grants.mjs";
import { attachments } from "../attachments.mjs";

const rejects = (fn, code) => assert.rejects(fn, (e) => e.code === code);
const shaOf = (b) => createHash("sha256").update(b).digest("base64url");
const collect = async (stream) => {
  const parts = [];
  for await (const c of stream) parts.push(Buffer.from(c));
  return Buffer.concat(parts);
};
const ENC = { clientEncrypted: true, scheme: "mls-exporter-aead",
  keyId: "keyref1234", nonce: "nonce12345" };

function mediaFixture({ authorize = () => true, storeOpts = {},
  clock } = {}) {
  const store = syntheticObjectStore({ mode: "lab", ...storeOpts });
  const owner = { accountId: uuid(), deviceId: uuid() };
  const peer = { accountId: uuid(), deviceId: uuid() };
  const roomId = uuid();
  const media = mediaGrants({ enabled: true, mode: "lab",
    objectStore: store, authorize, ...(clock ? { clock } : {}) });
  const manifest = (bytes, over = {}) => ({ roomId,
    ownerAccountId: owner.accountId, blobRef: "blob_b85_1",
    kind: "file", sizeBytes: bytes.length, sha256: shaOf(bytes),
    encryption: { ...ENC }, ...over });
  return { store, owner, peer, roomId, media, manifest };
}

test("size caps reconciled: one canonical 25 MiB cap everywhere", async () => {
  assert.equal(ATTACHMENT_MAX_BYTES, 25 * 1024 * 1024);
  assert.equal(OBJECT_STORE_MAX_BYTES, ATTACHMENT_MAX_BYTES);
  assert.ok(MEDIA_CHUNK_MAX_BYTES > 0 &&
    MEDIA_CHUNK_MAX_BYTES <= ATTACHMENT_MAX_BYTES);
  const f = mediaFixture();
  const atCap = f.manifest(Buffer.from("x"),
    { sizeBytes: ATTACHMENT_MAX_BYTES });
  assert.ok((await f.media.createUploadSession(f.owner, atCap)).token);
  await rejects(() => f.media.createUploadSession(f.owner,
    { ...atCap, blobRef: "blob_b85_2",
      sizeBytes: ATTACHMENT_MAX_BYTES + 1 }), "invalid_request");
});

test("putStream/getStream roundtrip, chunked, digest-verified", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const accountId = uuid(), bytes = randomBytes(200_000);
  const args = { accountId, blobRef: "blob_stream1",
    sha256: shaOf(bytes), sizeBytes: bytes.length };
  async function* source() {
    for (let i = 0; i < bytes.length; i += 50_000)
      yield bytes.subarray(i, i + 50_000);
  }
  const put = await store.putStream({ ...args, source: source() });
  assert.equal(put.duplicate, false);
  assert.equal(put.sizeBytes, bytes.length);
  const stream = await store.getStream({ accountId,
    blobRef: args.blobRef, sha256: args.sha256, chunkBytes: 65_536 });
  const parts = [];
  for await (const c of stream) {
    assert.ok(c.length <= 65_536);
    parts.push(c);
  }
  assert.deepEqual(Buffer.concat(parts), bytes);
  // Identical re-put via stream is the idempotent duplicate.
  assert.equal((await store.putStream({ ...args, source: source() }))
    .duplicate, true);
});

test("putStream fails closed: overflow stops pulling, mismatch/short store nothing", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const accountId = uuid(), bytes = Buffer.from("0123456789");
  const base = { accountId, blobRef: "blob_stream2",
    sha256: shaOf(bytes), sizeBytes: bytes.length };
  let pulled = 0;
  async function* overflow() {
    pulled++; yield bytes;
    pulled++; yield Buffer.from("extra");
    pulled++; yield Buffer.from("never");
  }
  await rejects(() => store.putStream({ ...base, source: overflow() }),
    "invalid_request");
  assert.equal(pulled, 2); // aborted as soon as cap exceeded
  async function* wrong() { yield Buffer.from("9876543210"); }
  await rejects(() => store.putStream({ ...base, source: wrong() }),
    "id_conflict");
  async function* short() { yield bytes.subarray(0, 4); }
  await rejects(() => store.putStream({ ...base, source: short() }),
    "invalid_request");
  async function* notBytes() { yield "0123456789"; }
  await rejects(() => store.putStream({ ...base, source: notBytes() }),
    "invalid_request");
  await rejects(() => store.get({ accountId, blobRef: base.blobRef,
    sha256: base.sha256 }), "unavailable");
});

test("putStream cancellation via AbortSignal stores nothing", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const accountId = uuid(), bytes = randomBytes(1000);
  const ctl = new AbortController();
  let cleaned = false;
  async function* source() {
    try {
      yield bytes.subarray(0, 500);
      ctl.abort();
      yield bytes.subarray(500);
    } finally { cleaned = true; }
  }
  await rejects(() => store.putStream({ accountId,
    blobRef: "blob_stream3", sha256: shaOf(bytes),
    sizeBytes: bytes.length, source: source(), signal: ctl.signal }),
    "unavailable");
  assert.equal(cleaned, true);
  await rejects(() => store.get({ accountId, blobRef: "blob_stream3",
    sha256: shaOf(bytes) }), "unavailable");
});

test("private by default: wrong account/digest denied, no list/public API", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const accountId = uuid(), bytes = Buffer.from("ciphertext");
  await store.put({ accountId, blobRef: "blob_priv_1",
    sha256: shaOf(bytes), sizeBytes: bytes.length, bytes });
  await rejects(() => store.getStream({ accountId: uuid(),
    blobRef: "blob_priv_1", sha256: shaOf(bytes) }), "unavailable");
  await rejects(() => store.getStream({ accountId,
    blobRef: "blob_priv_1", sha256: shaOf(Buffer.from("other")) }),
    "unavailable");
  for (const k of ["list", "publicUrl", "signedUrl", "url"])
    assert.equal(store[k], undefined, k);
});

test("resumable staged upload: offset, lost-ack retry, conflict, complete once", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const accountId = uuid(), bytes = randomBytes(3000);
  const begin = await store.beginUpload({ accountId,
    blobRef: "blob_stage1", sha256: shaOf(bytes),
    sizeBytes: bytes.length });
  assert.equal(begin.receivedBytes, 0);
  // Staged bytes are not readable before complete (private).
  await rejects(() => store.get({ accountId, blobRef: "blob_stage1",
    sha256: shaOf(bytes) }), "unavailable");
  const w1 = await store.writeUploadChunk({ uploadId: begin.uploadId,
    offset: 0, chunk: bytes.subarray(0, 1000) });
  assert.equal(w1.receivedBytes, 1000);
  // Lost-ack retry of the identical chunk is idempotent.
  const retry = await store.writeUploadChunk({ uploadId: begin.uploadId,
    offset: 0, chunk: bytes.subarray(0, 1000) });
  assert.equal(retry.receivedBytes, 1000);
  assert.equal(retry.duplicate, true);
  // Same offset, different bytes: conflict. Gap offset: refused.
  await rejects(() => store.writeUploadChunk({ uploadId: begin.uploadId,
    offset: 0, chunk: randomBytes(1000) }), "id_conflict");
  await rejects(() => store.writeUploadChunk({ uploadId: begin.uploadId,
    offset: 2000, chunk: bytes.subarray(2000) }), "invalid_request");
  assert.equal((await store.uploadStatus({ uploadId: begin.uploadId }))
    .receivedBytes, 1000);
  await store.writeUploadChunk({ uploadId: begin.uploadId,
    offset: 1000, chunk: bytes.subarray(1000) });
  const done = await store.completeUpload({ uploadId: begin.uploadId });
  assert.equal(done.duplicate, false);
  assert.deepEqual(await store.get({ accountId, blobRef: "blob_stage1",
    sha256: shaOf(bytes) }), bytes);
  // Upload id is single-use: replaying complete/write is denied.
  await rejects(() => store.completeUpload({ uploadId: begin.uploadId }),
    "unavailable");
  await rejects(() => store.writeUploadChunk({ uploadId: begin.uploadId,
    offset: 3000, chunk: Buffer.from("x") }), "unavailable");
});

test("staged expiry + sweepOrphans frees cap; abort and remove kill staged", async () => {
  let now = 1_700_000_000_000;
  const store = syntheticObjectStore({ mode: "lab",
    maxTotalBytes: 1000, clock: () => now, stagedTtlMs: 60_000 });
  const accountId = uuid(), bytes = randomBytes(1000);
  const begin = await store.beginUpload({ accountId,
    blobRef: "blob_stage2", sha256: shaOf(bytes), sizeBytes: 1000 });
  await store.writeUploadChunk({ uploadId: begin.uploadId, offset: 0,
    chunk: bytes });
  now += 61_000; // staged upload is now an orphan
  const swept = await store.sweepOrphans();
  assert.equal(swept.removed, 1);
  assert.equal(swept.bytesFreed, 1000);
  await rejects(() => store.completeUpload({ uploadId: begin.uploadId }),
    "unavailable");
  // Cap freed: a fresh staged upload of the same size fits.
  const again = await store.beginUpload({ accountId,
    blobRef: "blob_stage2", sha256: shaOf(bytes), sizeBytes: 1000 });
  await store.writeUploadChunk({ uploadId: again.uploadId, offset: 0,
    chunk: bytes.subarray(0, 500) });
  // remove() (manifest delete) kills in-flight staged bytes too.
  assert.equal((await store.remove({ accountId,
    blobRef: "blob_stage2" })).removed, true);
  await rejects(() => store.completeUpload({ uploadId: again.uploadId }),
    "unavailable");
  // Explicit abort frees accounting as well.
  const third = await store.beginUpload({ accountId,
    blobRef: "blob_stage3", sha256: shaOf(bytes), sizeBytes: 1000 });
  await store.writeUploadChunk({ uploadId: third.uploadId, offset: 0,
    chunk: bytes });
  assert.equal((await store.abortUpload({ uploadId: third.uploadId }))
    .aborted, true);
  assert.equal((await store.abortUpload({ uploadId: third.uploadId }))
    .aborted, false);
});

test("media uploadStream/downloadStream roundtrip; token replay denied", async () => {
  const f = mediaFixture();
  const bytes = randomBytes(150_000);
  const up = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  async function* source() {
    for (let i = 0; i < bytes.length; i += 40_000)
      yield bytes.subarray(i, i + 40_000);
  }
  assert.equal((await f.media.uploadStream(f.owner, up.token, source()))
    .duplicate, false);
  await rejects(() => f.media.uploadStream(f.owner, up.token, source()),
    "unavailable");
  const down = await f.media.createDownloadGrant(f.peer, f.manifest(bytes));
  const res = await f.media.downloadStream(f.peer, down.token);
  assert.equal(res.sha256, shaOf(bytes));
  assert.deepEqual(await collect(res.stream), bytes);
  await rejects(() => f.media.downloadStream(f.peer, down.token),
    "unavailable");
});

test("media downloadStream: revocation mid-stream and reauth loss deny", async () => {
  const bytes = randomBytes(600_000);
  // Device revocation while streaming.
  const f = mediaFixture();
  const up = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  await f.media.upload(f.owner, up.token, bytes);
  const down = await f.media.createDownloadGrant(f.peer, f.manifest(bytes));
  const res = await f.media.downloadStream(f.peer, down.token);
  const it = res.stream[Symbol.asyncIterator]();
  assert.ok((await it.next()).value.length > 0);
  f.media.revokeDevice(f.peer.accountId, f.peer.deviceId);
  await rejects(async () => { for (;;) {
    const n = await it.next(); if (n.done) break; } }, "unavailable");
  // Authorizer flips false after redeem (roster removal): the
  // periodic re-authorization stops the stream.
  let allowed = true;
  const g = mediaFixture({ authorize: () => allowed });
  const up2 = await g.media.createUploadSession(g.owner, g.manifest(bytes));
  await g.media.upload(g.owner, up2.token, bytes);
  const down2 = await g.media.createDownloadGrant(g.peer, g.manifest(bytes));
  const res2 = await g.media.downloadStream(g.peer, down2.token);
  allowed = false;
  await rejects(() => collect(res2.stream), "unavailable");
});

test("media resumable chunks: retry, wrong device, complete once, abort cleans", async () => {
  const f = mediaFixture();
  const bytes = randomBytes(5000);
  const up = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  const c1 = await f.media.uploadChunk(f.owner, up.token, 0,
    bytes.subarray(0, 2000));
  assert.equal(c1.receivedBytes, 2000);
  assert.equal((await f.media.uploadChunk(f.owner, up.token, 0,
    bytes.subarray(0, 2000))).duplicate, true);
  await rejects(() => f.media.uploadChunk(f.peer, up.token, 2000,
    bytes.subarray(2000)), "unavailable");
  assert.equal((await f.media.uploadStatus(f.owner, up.token))
    .receivedBytes, 2000);
  await f.media.uploadChunk(f.owner, up.token, 2000, bytes.subarray(2000));
  assert.equal((await f.media.completeUpload(f.owner, up.token))
    .duplicate, false);
  await rejects(() => f.media.completeUpload(f.owner, up.token),
    "unavailable");
  await rejects(() => f.media.uploadChunk(f.owner, up.token, 0,
    bytes.subarray(0, 10)), "unavailable");
  const down = await f.media.createDownloadGrant(f.peer, f.manifest(bytes));
  assert.deepEqual((await f.media.download(f.peer, down.token)).bytes, bytes);
  // Abort: token burned, staged bytes gone, nothing downloadable.
  const bytes2 = randomBytes(4000);
  const up2 = await f.media.createUploadSession(f.owner,
    f.manifest(bytes2, { blobRef: "blob_b85_2" }));
  await f.media.uploadChunk(f.owner, up2.token, 0, bytes2.subarray(0, 1000));
  assert.equal((await f.media.abortUpload(f.owner, up2.token)).aborted, true);
  await rejects(() => f.store.get({ accountId: f.owner.accountId,
    blobRef: "blob_b85_2", sha256: shaOf(bytes2) }), "unavailable");
  await rejects(() => f.media.uploadChunk(f.owner, up2.token, 1000,
    bytes2.subarray(1000)), "unavailable");
});

test("authorization lost mid-chunked-upload denies and cleans staged orphan", async () => {
  let allowed = true;
  const bytes = randomBytes(2000);
  const f = mediaFixture({ authorize: () => allowed,
    storeOpts: { maxTotalBytes: 2000 } });
  const up = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  await f.media.uploadChunk(f.owner, up.token, 0, bytes.subarray(0, 2000));
  allowed = false; // manifest deleted / roster moved
  await rejects(() => f.media.completeUpload(f.owner, up.token),
    "unavailable");
  // Staged bytes were cleaned: the whole cap is free again.
  allowed = true;
  const up2 = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  await f.media.uploadChunk(f.owner, up2.token, 0, bytes);
  assert.equal((await f.media.completeUpload(f.owner, up2.token))
    .duplicate, false);
});

test("upload() re-authorizes after put: revocation during put removes bytes", async () => {
  let calls = 0;
  const bytes = Buffer.from("ciphertext-b85");
  // mint + pre-put reauth pass; post-put reauth fails.
  const f = mediaFixture({ authorize: () => ++calls <= 2 });
  const up = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  await rejects(() => f.media.upload(f.owner, up.token, bytes),
    "unavailable");
  await rejects(() => f.store.get({ accountId: f.owner.accountId,
    blobRef: "blob_b85_1", sha256: shaOf(bytes) }), "unavailable");
});

test("revokeBlob denies live sessions; cleanupOrphans sweeps expired staged", async () => {
  let now = 1_700_000_000_000;
  const bytes = randomBytes(2000);
  const f = mediaFixture({ clock: () => now,
    storeOpts: { maxTotalBytes: 2000, clock: () => now } });
  const up = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  await f.media.uploadChunk(f.owner, up.token, 0, bytes.subarray(0, 1000));
  assert.ok(f.media.revokeBlob(f.owner.accountId, "blob_b85_1").revoked >= 1);
  await rejects(() => f.media.uploadChunk(f.owner, up.token, 1000,
    bytes.subarray(1000)), "unavailable");
  await f.media.cleanupOrphans(); // flush staged abort
  // Cap free again after revocation cleanup.
  const up2 = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  await f.media.uploadChunk(f.owner, up2.token, 0, bytes);
  // Session expires with staged bytes held: cleanupOrphans frees them.
  now += MEDIA_SESSION_TTL_MS + 1000;
  const cleaned = await f.media.cleanupOrphans();
  assert.ok(cleaned.sessionsRemoved >= 1);
  const up3 = await f.media.createUploadSession(f.owner, f.manifest(bytes));
  await f.media.uploadChunk(f.owner, up3.token, 0, bytes);
  assert.equal((await f.media.completeUpload(f.owner, up3.token))
    .duplicate, false);
});

test("attachments complete verifies via getStream when store provides it", async () => {
  const owner = { accountId: uuid(), deviceId: uuid() };
  const room = uuid(), attId = uuid();
  const bytes = Buffer.from("streamed-ciphertext-b85");
  const row = { id: attId, account_id: owner.accountId, room_id: room,
    blob_ref: "blob_b85_att", size_bytes: bytes.length, kind: "file",
    status: "pending", expires_at: new Date(Date.now() + 3600_000),
    roster_revision: 1, sha256: shaOf(bytes) };
  const db = { transaction: async (fn) => fn({ query: async (sql) => {
    if (sql.includes("orbit_rooms")) return { rows: [{ revision: 1 }] };
    if (sql.includes("orbit_members")) return { rows: [{ "?column?": 1 }] };
    if (sql.startsWith("\n        UPDATE") || sql.includes("UPDATE orbit_attachments"))
      return { rows: [{ ...row, status: "ready" }] };
    return { rows: [{ ...row }] };
  } }) };
  let streamed = false;
  const store = {
    get: async () => { throw new Error("whole-buffer get must not be used"); },
    getStream: async () => { streamed = true;
      return (async function* () {
        yield bytes.subarray(0, 5); yield bytes.subarray(5); })(); },
    remove: async () => ({ removed: true }),
  };
  const api = attachments(db, async () => owner, Date.now,
    { mediaEnabled: true, mediaObjectStore: store });
  const done = await api.complete("access",
    { id: attId, sha256: shaOf(bytes) });
  assert.equal(done.status, "ready");
  assert.equal(streamed, true);
  // A lying stream (wrong bytes) fails closed.
  const bad = { ...store, getStream: async () =>
    (async function* () { yield Buffer.alloc(bytes.length, 7); })() };
  const api2 = attachments(db, async () => owner, Date.now,
    { mediaEnabled: true, mediaObjectStore: bad });
  await rejects(() => api2.complete("access",
    { id: attId, sha256: shaOf(bytes) }), "unavailable");
});
