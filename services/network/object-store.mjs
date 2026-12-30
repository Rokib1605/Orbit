// REV-03 attachment object-store adapter boundary (synthetic only).
//
// Real byte storage needs an owner-supplied object-store provider
// (S3-compatible bucket + credentials); none is invented here. This
// module pins the adapter contract the future provider must meet:
// - blobs are addressed by (accountId, blobRef): the manifest
//   UNIQUE is per-account, so keying by blobRef alone let one
//   account squat/conflict another's ref and leak its existence
//   (B1-B adversarial, reproduced). This matches the P04 byte
//   prototype's storageKeyOf(accountId, blobRef). blobRef is
//   never a client-chosen path and never a capability;
// - every put/get is bound to the manifest SHA-256 digest
//   (base64url) and verified server-side; a digest mismatch fails
//   closed and never returns bytes;
// - bytes are ciphertext produced by clients. The server holds no
//   plaintext key and this adapter never sees one;
// - size is capped at the manifest limit (25 MiB) AND must equal
//   the manifest-declared sizeBytes the caller passes (B1-B: put
//   previously had no declared-size parameter, so a 1-byte
//   manifest could store 25 MiB and bypass declared-size quota);
//   identical re-put is idempotent, conflicting overwrite is
//   id_conflict;
// - access still requires the one-time, device-bound, roster-checked
//   grant from attachments.redeemGrant() before get() is called by
//   the (future) byte endpoint. This adapter alone grants nothing.
//
// The in-memory synthetic implementation is for lab tests and
// synthetic-ack staging only. It refuses production outright so it
// can never silently become the real store.
import { createHash, randomBytes } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const blobRefOk = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(v);
const accountOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[0-9a-f]{12}$/.test(v);
// Canonical digest encoding only (see attachments.mjs digestOk).
const digestOk = (v) => typeof v === "string" &&
  /^[A-Za-z0-9_-]{43}$/.test(v) &&
  Buffer.from(v, "base64url").length === 32 &&
  Buffer.from(v, "base64url").toString("base64url") === v;
const digestOf = (bytes) => createHash("sha256").update(bytes).digest("base64url");
// B85-A: single canonical per-attachment cap. attachments.mjs
// (reserve/authorizeMedia), media-grants.mjs (mint) and this
// store previously each spelled 25 MiB independently; they now
// share this constant so the caps cannot drift apart.
// (transfer.mjs MAX_OBJECT_BYTES is a separate lab prototype
// with the same value; not wired to this path.)
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const OBJECT_STORE_MAX_BYTES = ATTACHMENT_MAX_BYTES;
// B85-A streaming bounds: one chunk in flight is at most 1 MiB,
// downloads slice at 64 KiB by default, staged (resumable)
// uploads expire so abandoned bytes are orphan-cleanable.
export const MEDIA_CHUNK_MAX_BYTES = 1024 * 1024;
export const MEDIA_STREAM_CHUNK_BYTES = 64 * 1024;
export const STAGED_UPLOAD_TTL_MS = 15 * 60_000;
const hashOf = (v) => createHash("sha256").update(v).digest("base64url");
// Intrinsic byte snapshot (BC1 parity): subclass getters and
// Proxies must not lie about length/buffer. Returns a copy.
const snapshotBytes = (bytes) => {
  check(bytes instanceof Uint8Array);
  const typedArray = Object.getPrototypeOf(Uint8Array).prototype;
  const intrinsic = (name) => Function.prototype.call.call(
    Object.getOwnPropertyDescriptor(typedArray, name).get, bytes);
  let copy;
  try {
    const byteLength = intrinsic("byteLength");
    copy = Buffer.from(new Uint8Array(intrinsic("buffer"),
      intrinsic("byteOffset"), byteLength));
    check(copy.length === byteLength);
  } catch (e) { if (e?.code) throw e; check(false); }
  return copy;
};
const signalOk = (signal) => signal === undefined || (signal &&
  typeof signal === "object" && typeof signal.aborted === "boolean");
const throwIfAborted = (signal) => {
  let aborted = false;
  try { aborted = signal?.aborted === true; } catch { aborted = true; }
  check(!aborted, "unavailable");
};

export function syntheticObjectStore(options = {}) {
  // B47-C: snapshot options once; unreadable options get the
  // same synthetic-store refusal, never a raw getter crash.
  let mode, syntheticAck, maxTotalBytes, maxBlobs, clock, stagedTtlMs;
  try {
    // B49-C: array/shapeless options carrying mode:"lab"
    // minted the synthetic store; only a plain options object
    // may construct it (same refusal as production).
    if (!options || typeof options !== "object" ||
        Array.isArray(options))
      throw new Error(
        "synthetic object store refused outside lab/synthetic-ack staging");
    const o = options;
    mode = o.mode;
    // B53-C: exactly one read per option (getter flip).
    const ackOpt = o.syntheticAck, totalOpt = o.maxTotalBytes,
      blobsOpt = o.maxBlobs, clockOpt = o.clock,
      ttlOpt = o.stagedTtlMs;
    clock = clockOpt === undefined ? Date.now : clockOpt;
    stagedTtlMs = ttlOpt === undefined ? STAGED_UPLOAD_TTL_MS : ttlOpt;
    syntheticAck = ackOpt === undefined ? false : ackOpt;
    maxTotalBytes = totalOpt === undefined
      ? 256 * 1024 * 1024 : totalOpt;
    maxBlobs = blobsOpt === undefined ? 10000 : blobsOpt;
  } catch {
    throw new Error(
      "synthetic object store refused outside lab/synthetic-ack staging");
  }
  // REV-12 adversarial: unknown/case/null mode and truthy
  // non-boolean syntheticAck ("false", 1) previously fell
  // through both arms and minted the synthetic store. Only
  // lab, or staging with exact-true ack, may construct it.
  // REV-13 adversarial: mode defaulted to "lab", so a caller
  // that forgot to thread its mode (syntheticObjectStore())
  // minted the synthetic store in any deployment. Mode is
  // required and explicit now; null/non-object options refuse
  // with the same error instead of a destructuring TypeError.
  if (!(mode === "lab" || (mode === "staging" && syntheticAck === true)))
    throw new Error("synthetic object store refused outside lab/synthetic-ack staging");
  // B49-C: the byte cap was unbounded (maxBlobs was already
  // capped); a configuration typo could disable the memory
  // bound of this in-memory synthetic store entirely.
  check(Number.isSafeInteger(maxTotalBytes) && maxTotalBytes > 0 &&
    maxTotalBytes <= 1024 * 1024 * 1024);
  // B8-B AD4: the byte cap alone did not bound memory -- each
  // 1-byte blob costs a Map entry + key + Buffer far larger
  // than its accounted byte, so 5000 tiny blobs stored under
  // a 100 KB cap (verified; 256 MiB cap admits ~268M entries).
  // Bound the entry count too; identical re-put stays
  // idempotent at cap, remove() frees a slot.
  check(Number.isSafeInteger(maxBlobs) && maxBlobs > 0 &&
    maxBlobs <= 100000);
  check(typeof clock === "function");
  check(Number.isSafeInteger(stagedTtlMs) && stagedTtlMs >= 1000 &&
    stagedTtlMs <= 3600_000);
  const blobs = new Map(); // `${accountId}:${blobRef}` -> {sha256, bytes}
  // B85-A staged (resumable) uploads: uploadIdHash -> staged.
  // Staged bytes are private (never gettable), count against
  // the same byte/blob caps as committed blobs, and expire.
  const staged = new Map();
  const keyOf = (accountId, blobRef) => accountId + ":" + blobRef;
  let total = 0; // committed + staged bytes
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { check(false, "unavailable"); }
    check(Number.isSafeInteger(now) && now >= 0, "unavailable");
    return now;
  };
  const dropStaged = (key, entry) => {
    if (staged.delete(key)) total -= entry.received;
  };
  const liveStaged = (uploadId) => {
    check(typeof uploadId === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(uploadId));
    const key = hashOf(uploadId);
    const entry = staged.get(key);
    check(entry, "unavailable");
    if (entry.expiresAt <= nowMs()) {
      dropStaged(key, entry);
      check(false, "unavailable");
    }
    return [key, entry];
  };
  const snapArgs = (args, keys) => {
    check(args && typeof args === "object" && !Array.isArray(args));
    try { return Object.fromEntries(keys.map((k) => [k, args[k]])); }
    catch { check(false); }
  };
  return {
    synthetic: true,
    async put(args = {}) {
      // B34-B BD3: put(null)/get(null)/remove("x") destructured-
      // threw TypeError, and a Proxy around a Uint8Array passed
      // instanceof then threw out of the intrinsic getter.
      // Shapeless args/bytes are the pinned invalid_request.
      check(args && typeof args === "object" && !Array.isArray(args));
      let accountId, blobRef, sha256, sizeBytes, bytes;
      try {
        accountId = args.accountId; blobRef = args.blobRef;
        sha256 = args.sha256; sizeBytes = args.sizeBytes;
        bytes = args.bytes;
      } catch { check(false); }
      check(accountOk(accountId) && blobRefOk(blobRef) &&
        digestOk(sha256) && (bytes instanceof Uint8Array));
      // B33-B BC1: bytes.length was read on every check and again
      // for total accounting, so a Uint8Array subclass with a
      // lying length getter stored 4 bytes charged as 1 and fit
      // a second blob under the byte cap (verified). Snapshot
      // once through the intrinsic TypedArray accessors (a
      // subclass getter cannot override those) and charge,
      // digest and store only the copied Buffer.
      const typedArray = Object.getPrototypeOf(Uint8Array).prototype;
      // B53-C: intrinsic call -- the accessor's own .call
      // must not substitute the length/buffer read.
      const intrinsic = (name) =>
        Function.prototype.call.call(
          Object.getOwnPropertyDescriptor(typedArray, name).get, bytes);
      let byteLength;
      try { byteLength = intrinsic("byteLength"); }
      catch { check(false); }
      check(byteLength > 0 && byteLength <= OBJECT_STORE_MAX_BYTES &&
        Number.isSafeInteger(sizeBytes) && sizeBytes === byteLength);
      let copy;
      try {
        copy = Buffer.from(new Uint8Array(intrinsic("buffer"),
          intrinsic("byteOffset"), byteLength));
      } catch { check(false); }
      check(copy.length === byteLength);
      check(digestOf(copy) === sha256, "id_conflict");
      const existing = blobs.get(keyOf(accountId, blobRef));
      if (existing) {
        check(existing.sha256 === sha256, "id_conflict");
        return { accountId, blobRef, sha256,
          sizeBytes: existing.bytes.length, duplicate: true };
      }
      check(total + copy.length <= maxTotalBytes &&
        blobs.size + staged.size < maxBlobs, "rate_limited");
      blobs.set(keyOf(accountId, blobRef), { sha256, bytes: copy });
      total += copy.length;
      return { accountId, blobRef, sha256,
        sizeBytes: copy.length, duplicate: false };
    },
    async get(args = {}) {
      check(args && typeof args === "object" && !Array.isArray(args));
      let accountId, blobRef, sha256;
      try {
        accountId = args.accountId; blobRef = args.blobRef;
        sha256 = args.sha256;
      } catch { check(false); }
      check(accountOk(accountId) && blobRefOk(blobRef) && digestOk(sha256));
      const existing = blobs.get(keyOf(accountId, blobRef));
      check(existing && existing.sha256 === sha256, "unavailable");
      // Re-verify on read: corrupted storage must fail closed.
      check(digestOf(existing.bytes) === sha256, "unavailable");
      return Buffer.from(existing.bytes);
    },
    async remove(args = {}) {
      check(args && typeof args === "object" && !Array.isArray(args));
      let accountId, blobRef;
      try { accountId = args.accountId; blobRef = args.blobRef; }
      catch { check(false); }
      check(accountOk(accountId) && blobRefOk(blobRef));
      // B85-A: delete also kills in-flight staged uploads for
      // this blob, so bytes authorized before a manifest delete
      // cannot complete afterwards and orphan ciphertext.
      let removed = false;
      for (const [key, entry] of staged)
        if (entry.accountId === accountId &&
            entry.blobRef === blobRef) {
          dropStaged(key, entry); removed = true;
        }
      const existing = blobs.get(keyOf(accountId, blobRef));
      if (existing) {
        total -= existing.bytes.length;
        blobs.delete(keyOf(accountId, blobRef));
        removed = true;
      }
      return { removed };
    },
    // B85-A streaming put: incremental digest, exact declared
    // size, early abort the moment the cap/declared size is
    // exceeded (source is not drained), AbortSignal
    // cancellation. Nothing is stored on any failure; the
    // whole blob is never required from the caller at once
    // (this synthetic store still retains committed bytes in
    // memory -- a real provider streams to its backend).
    async putStream(args = {}) {
      const a = snapArgs(args, ["accountId", "blobRef", "sha256",
        "sizeBytes", "source", "signal"]);
      check(accountOk(a.accountId) && blobRefOk(a.blobRef) &&
        digestOk(a.sha256) && Number.isSafeInteger(a.sizeBytes) &&
        a.sizeBytes > 0 && a.sizeBytes <= ATTACHMENT_MAX_BYTES &&
        signalOk(a.signal));
      check(a.source && (typeof a.source[Symbol.asyncIterator] ===
        "function" || typeof a.source[Symbol.iterator] ===
        "function"));
      throwIfAborted(a.signal);
      const hash = createHash("sha256");
      const parts = [];
      let received = 0;
      try {
        for await (const raw of a.source) {
          throwIfAborted(a.signal);
          const chunk = snapshotBytes(raw);
          check(chunk.length > 0 &&
            chunk.length <= MEDIA_CHUNK_MAX_BYTES);
          received += chunk.length;
          // Early abort: never pull further once over size.
          check(received <= a.sizeBytes);
          hash.update(chunk);
          parts.push(chunk);
        }
      } catch (e) {
        if (e?.code) throw e;
        check(false, "unavailable");
      }
      throwIfAborted(a.signal);
      check(received === a.sizeBytes);
      check(hash.digest("base64url") === a.sha256, "id_conflict");
      const existing = blobs.get(keyOf(a.accountId, a.blobRef));
      if (existing) {
        check(existing.sha256 === a.sha256, "id_conflict");
        return { accountId: a.accountId, blobRef: a.blobRef,
          sha256: a.sha256, sizeBytes: existing.bytes.length,
          duplicate: true };
      }
      check(total + received <= maxTotalBytes &&
        blobs.size + staged.size < maxBlobs, "rate_limited");
      blobs.set(keyOf(a.accountId, a.blobRef),
        { sha256: a.sha256, bytes: Buffer.concat(parts, received) });
      total += received;
      return { accountId: a.accountId, blobRef: a.blobRef,
        sha256: a.sha256, sizeBytes: received, duplicate: false };
    },
    // B85-A streaming get: private by default (account+blobRef+
    // digest must all match before any byte is yielded),
    // bounded chunk slices (copies), incremental digest
    // re-verification -- a corrupted store throws `unavailable`
    // at end of stream and the consumer must discard partial
    // bytes. AbortSignal checked between chunks.
    async getStream(args = {}) {
      const a = snapArgs(args, ["accountId", "blobRef", "sha256",
        "signal", "chunkBytes"]);
      const chunkBytes = a.chunkBytes === undefined
        ? MEDIA_STREAM_CHUNK_BYTES : a.chunkBytes;
      check(accountOk(a.accountId) && blobRefOk(a.blobRef) &&
        digestOk(a.sha256) && signalOk(a.signal) &&
        Number.isSafeInteger(chunkBytes) && chunkBytes > 0 &&
        chunkBytes <= MEDIA_CHUNK_MAX_BYTES);
      const existing = blobs.get(keyOf(a.accountId, a.blobRef));
      check(existing && existing.sha256 === a.sha256, "unavailable");
      throwIfAborted(a.signal);
      const bytes = existing.bytes, sha256 = a.sha256,
        signal = a.signal;
      return (async function* () {
        const hash = createHash("sha256");
        for (let i = 0; i < bytes.length; i += chunkBytes) {
          throwIfAborted(signal);
          const slice = Buffer.from(
            bytes.subarray(i, i + chunkBytes));
          hash.update(slice);
          yield slice;
        }
        check(hash.digest("base64url") === sha256, "unavailable");
      })();
    },
    // B85-A resumable staged upload. The uploadId is a random
    // 256-bit server-side handle (stored hashed, never a
    // capability for reads: staged bytes are not gettable).
    // Chunks append at exact offsets; an identical lost-ack
    // retry is idempotent, conflicting bytes at a received
    // offset are id_conflict, gaps are refused. Complete
    // verifies exact size + digest before committing
    // atomically; any failure drops the staged bytes.
    async beginUpload(args = {}) {
      const a = snapArgs(args, ["accountId", "blobRef", "sha256",
        "sizeBytes"]);
      check(accountOk(a.accountId) && blobRefOk(a.blobRef) &&
        digestOk(a.sha256) && Number.isSafeInteger(a.sizeBytes) &&
        a.sizeBytes > 0 && a.sizeBytes <= ATTACHMENT_MAX_BYTES);
      check(blobs.size + staged.size < maxBlobs, "rate_limited");
      const uploadId = randomBytes(32).toString("base64url");
      const expiresAt = nowMs() + stagedTtlMs;
      staged.set(hashOf(uploadId), { accountId: a.accountId,
        blobRef: a.blobRef, sha256: a.sha256,
        sizeBytes: a.sizeBytes, parts: [], received: 0, expiresAt });
      return { uploadId, receivedBytes: 0,
        sizeBytes: a.sizeBytes, expiresAt: new Date(expiresAt) };
    },
    async writeUploadChunk(args = {}) {
      const a = snapArgs(args, ["uploadId", "offset", "chunk"]);
      const [key, entry] = liveStaged(a.uploadId);
      check(Number.isSafeInteger(a.offset) && a.offset >= 0);
      const chunk = snapshotBytes(a.chunk);
      check(chunk.length > 0 && chunk.length <= MEDIA_CHUNK_MAX_BYTES);
      if (a.offset < entry.received) {
        // Lost-ack retry: identical bytes already received.
        check(a.offset + chunk.length <= entry.received,
          "invalid_request");
        const prior = Buffer.concat(entry.parts, entry.received)
          .subarray(a.offset, a.offset + chunk.length);
        check(prior.equals(chunk), "id_conflict");
        return { receivedBytes: entry.received,
          sizeBytes: entry.sizeBytes, duplicate: true };
      }
      check(a.offset === entry.received);
      check(entry.received + chunk.length <= entry.sizeBytes);
      check(total + chunk.length <= maxTotalBytes, "rate_limited");
      entry.parts.push(chunk);
      entry.received += chunk.length;
      total += chunk.length;
      return { receivedBytes: entry.received,
        sizeBytes: entry.sizeBytes, duplicate: false };
    },
    async uploadStatus(args = {}) {
      const a = snapArgs(args, ["uploadId"]);
      const [, entry] = liveStaged(a.uploadId);
      return { receivedBytes: entry.received,
        sizeBytes: entry.sizeBytes,
        expiresAt: new Date(entry.expiresAt) };
    },
    async completeUpload(args = {}) {
      const a = snapArgs(args, ["uploadId"]);
      const [key, entry] = liveStaged(a.uploadId);
      check(entry.received === entry.sizeBytes);
      const hash = createHash("sha256");
      for (const part of entry.parts) hash.update(part);
      const digestOkNow = hash.digest("base64url") === entry.sha256;
      const existing = blobs.get(keyOf(entry.accountId, entry.blobRef));
      if (!digestOkNow ||
          (existing && existing.sha256 !== entry.sha256)) {
        dropStaged(key, entry);
        check(false, "id_conflict");
      }
      const sizeBytes = entry.received;
      if (existing) {
        dropStaged(key, entry);
        return { accountId: entry.accountId, blobRef: entry.blobRef,
          sha256: entry.sha256, sizeBytes, duplicate: true };
      }
      // Accounting transfers staged -> committed (no double
      // count): remove staged entry without freeing bytes.
      staged.delete(key);
      blobs.set(keyOf(entry.accountId, entry.blobRef),
        { sha256: entry.sha256,
          bytes: Buffer.concat(entry.parts, sizeBytes) });
      return { accountId: entry.accountId, blobRef: entry.blobRef,
        sha256: entry.sha256, sizeBytes, duplicate: false };
    },
    async abortUpload(args = {}) {
      const a = snapArgs(args, ["uploadId"]);
      check(typeof a.uploadId === "string" &&
        /^[A-Za-z0-9_-]{43}$/.test(a.uploadId));
      const key = hashOf(a.uploadId);
      const entry = staged.get(key);
      if (!entry) return { aborted: false };
      dropStaged(key, entry);
      return { aborted: true };
    },
    // B85-A orphan cleanup: expired staged uploads (abandoned
    // resumable sessions) are dropped and their cap freed.
    // Committed blobs are never swept here -- manifest expiry
    // deletion stays attachments.remove / provider lifecycle.
    async sweepOrphans() {
      const now = nowMs();
      let removed = 0, bytesFreed = 0;
      for (const [key, entry] of staged)
        if (entry.expiresAt <= now) {
          bytesFreed += entry.received;
          dropStaged(key, entry);
          removed++;
        }
      return { removed, bytesFreed };
    },
  };
}
