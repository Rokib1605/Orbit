// REV-03 attachment object-store adapter boundary (synthetic only).
//
// Real byte storage needs an owner-supplied object-store provider
// (S3-compatible bucket + credentials); none is invented here. This
// module pins the adapter contract the future provider must meet:
// - blobs are addressed by the opaque blobRef from the attachment
//   manifest (attachments.mjs), never by a client-chosen path;
// - every put/get is bound to the manifest SHA-256 digest
//   (base64url) and verified server-side; a digest mismatch fails
//   closed and never returns bytes;
// - bytes are ciphertext produced by clients. The server holds no
//   plaintext key and this adapter never sees one;
// - size is capped at the manifest limit (25 MiB); identical re-put
//   is idempotent, conflicting overwrite is id_conflict;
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
const digestOk = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
const digestOf = (bytes) => createHash("sha256").update(bytes).digest("base64url");
export const OBJECT_STORE_MAX_BYTES = 25 * 1024 * 1024;

export function syntheticObjectStore({ mode = "lab", syntheticAck = false,
  maxTotalBytes = 256 * 1024 * 1024 } = {}) {
  if (mode === "production" || (mode === "staging" && !syntheticAck))
    throw new Error("synthetic object store refused outside lab/synthetic-ack staging");
  check(Number.isSafeInteger(maxTotalBytes) && maxTotalBytes > 0);
  const blobs = new Map(); // blobRef -> {sha256, bytes}
  let total = 0;
  return {
    synthetic: true,
    async put({ blobRef, sha256, bytes } = {}) {
      check(blobRefOk(blobRef) && digestOk(sha256) &&
        (bytes instanceof Uint8Array) && bytes.length > 0 &&
        bytes.length <= OBJECT_STORE_MAX_BYTES);
      check(digestOf(bytes) === sha256, "id_conflict");
      const existing = blobs.get(blobRef);
      if (existing) {
        check(existing.sha256 === sha256, "id_conflict");
        return { blobRef, sha256, sizeBytes: existing.bytes.length, duplicate: true };
      }
      check(total + bytes.length <= maxTotalBytes, "rate_limited");
      blobs.set(blobRef, { sha256, bytes: Buffer.from(bytes) });
      total += bytes.length;
      return { blobRef, sha256, sizeBytes: bytes.length, duplicate: false };
    },
    async get({ blobRef, sha256 } = {}) {
      check(blobRefOk(blobRef) && digestOk(sha256));
      const existing = blobs.get(blobRef);
      check(existing && existing.sha256 === sha256, "unavailable");
      // Re-verify on read: corrupted storage must fail closed.
      check(digestOf(existing.bytes) === sha256, "unavailable");
      return Buffer.from(existing.bytes);
    },
    async remove({ blobRef } = {}) {
      check(blobRefOk(blobRef));
      const existing = blobs.get(blobRef);
      if (!existing) return { removed: false };
      total -= existing.bytes.length;
      blobs.delete(blobRef);
      return { removed: true };
    },
  };
}
