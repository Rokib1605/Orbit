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
import { createHash } from "node:crypto";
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
export const OBJECT_STORE_MAX_BYTES = 25 * 1024 * 1024;

export function syntheticObjectStore(options = {}) {
  // B47-C: snapshot options once; unreadable options get the
  // same synthetic-store refusal, never a raw getter crash.
  let mode, syntheticAck, maxTotalBytes, maxBlobs;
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
      blobsOpt = o.maxBlobs;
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
  const blobs = new Map(); // `${accountId}:${blobRef}` -> {sha256, bytes}
  const keyOf = (accountId, blobRef) => accountId + ":" + blobRef;
  let total = 0;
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
        blobs.size < maxBlobs, "rate_limited");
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
      const existing = blobs.get(keyOf(accountId, blobRef));
      if (!existing) return { removed: false };
      total -= existing.bytes.length;
      blobs.delete(keyOf(accountId, blobRef));
      return { removed: true };
    },
  };
}
