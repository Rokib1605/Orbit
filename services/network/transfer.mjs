// MB04 provider-independent attachment transfer + notification queue.
//
// Synthetic in-memory reference implementation of the interfaces a
// real object-store / push provider must satisfy. Content is opaque
// (encrypted by clients once CP02 passes); this layer validates size,
// chunking, authorization hooks, expiry, cancellation and orphan
// cleanup. Real media stays disabled until CP02 + provider selection.
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
export const MAX_OBJECT_BYTES = 25 * 1024 * 1024;
export const CHUNK_BYTES = 256 * 1024;

// Bind a handle to the account resolved by the service, never a request
// field. Only the service receives the global cleanup capability.
export function memoryObjectStore({clock = Date.now, maxObjects = 128,
  maxBytes = 64 * 1024 * 1024, maxObjectsPerOwner = 16,
  maxBytesPerOwner = 16 * 1024 * 1024} = {}) {
  check(Number.isSafeInteger(maxObjects) && maxObjects > 0 &&
    Number.isSafeInteger(maxBytes) && maxBytes > 0);
  const objects = new Map();
  let reserved = 0;
  function discard(id, object) {
    reserved -= object.sizeBytes;
    return objects.delete(id);
  }
  function sweep() {
    const now = clock();
    let removed = 0;
    for (const [id, object] of objects) {
      if (object.expiresAt <= now && discard(id, object)) removed++;
    }
    return removed;
  }
  function forOwner(owner) {
    check(typeof owner === "string" && owner.length > 0 && owner.length <= 128);
    function lookup(id) {
      const object = objects.get(id);
      check(object && object.owner === owner && object.expiresAt > clock(), "unavailable");
      return object;
    }
    return {
      begin({ sizeBytes, ttlMs = 3600_000 }) {
        check(Number.isSafeInteger(sizeBytes) && sizeBytes > 0 &&
          sizeBytes <= MAX_OBJECT_BYTES, "unavailable");
        // C-F7: incomplete uploads expire within 1h; per-owner
        // object/byte quotas stop one owner reserving the whole
        // shared store by beginning uploads and sending nothing.
        check(Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= 3600_000);
        sweep();
        const mine = [...objects.values()].filter(o => o.owner === owner);
        const myBytes = mine.reduce((n, o) => n + o.sizeBytes, 0);
        check(mine.length < maxObjectsPerOwner &&
          sizeBytes <= maxBytesPerOwner - myBytes, "rate_limited");
        check(objects.size < maxObjects && sizeBytes <= maxBytes - reserved, "rate_limited");
        const id = randomUUID();
        const total = Math.ceil(sizeBytes / CHUNK_BYTES);
        objects.set(id, { owner, sizeBytes, total, chunks: new Map(),
          body: null, downloaded: 0, expiresAt: clock() + ttlMs });
        reserved += sizeBytes;
        return { id, chunkBytes: CHUNK_BYTES, chunks: total };
      },
      putChunk(id, index, data) {
        const o = lookup(id);
        check(!o.body, "unavailable");
        check(Number.isInteger(index) && index >= 0 && index < o.total);
        const length = Math.min(CHUNK_BYTES, o.sizeBytes - index * CHUNK_BYTES);
        check(data instanceof Uint8Array && data.byteLength === length);
        const previous = o.chunks.get(index);
        if (previous) check(previous.equals(data), "id_conflict");
        else o.chunks.set(index, Buffer.from(data));
        return { received: o.chunks.size, total: o.total };
      },
      status(id) {
        const o = lookup(id);
        const missing = [];
        if (!o.body) {
          for (let i = 0; i < o.total; i++) if (!o.chunks.has(i)) missing.push(i);
        }
        return { complete: Boolean(o.body), received: o.total - missing.length,
          total: o.total, missing };
      },
      complete(id, expectedSha256) {
        const o = lookup(id);
        if (!o.body) {
          check(o.chunks.size === o.total, "unavailable");
          const body = Buffer.concat(Array.from({ length: o.total }, (_, i) => o.chunks.get(i)));
          const digest = createHash("sha256").update(body).digest("base64url");
          check(digest === expectedSha256, "id_conflict");
          o.digest = digest;
          o.body = body;
          o.chunks.clear();
        } else {
          check(o.digest === expectedSha256, "id_conflict");
        }
        return { id, sizeBytes: o.sizeBytes };
      },
      range(id, start, end) {
        const o = lookup(id);
        check(o.body, "unavailable");
        check(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
          start >= 0 && end >= start && end < o.sizeBytes);
        // C-F7: download budget 4x object size (resume-friendly,
        // not an unbounded re-read oracle).
        o.downloaded += end - start + 1;
        check(o.downloaded <= o.sizeBytes * 4, "rate_limited");
        return Buffer.from(o.body.subarray(start, end + 1));
      },
      cancel(id) { return discard(id, lookup(id)); },
    };
  }
  return { forOwner, sweep };
}

// Content-free notification queue: wake-up only, deduplicated by key,
// revoked devices dropped at dispatch time by the caller's target list.
export function notificationQueue({ maxPerAccount = 100 } = {}) {
  const queues = new Map(); // accountId -> Map(dedupKey -> item)
  return {
    enqueue(accountId, dedupKey, kind) {
      check(typeof accountId === "string" && typeof dedupKey === "string" &&
        dedupKey.length <= 128 &&
        ["message", "call", "reminder", "meetup"].includes(kind));
      if (!queues.has(accountId)) queues.set(accountId, new Map());
      const q = queues.get(accountId);
      if (q.has(dedupKey)) return { queued: false, duplicate: true };
      check(q.size < maxPerAccount, "rate_limited");
      // No title/body/content fields by construction.
      q.set(dedupKey, { kind, at: Date.now() });
      return { queued: true, duplicate: false };
    },
    drain(accountId) {
      const q = queues.get(accountId);
      if (!q) return [];
      const items = [...q.entries()].map(([dedupKey, v]) =>
        ({ dedupKey, kind: v.kind }));
      queues.delete(accountId);
      return items;
    },
    revoke(accountId) { return queues.delete(accountId); },
  };
}
