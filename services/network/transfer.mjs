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

export function memoryObjectStore() {
  const objects = new Map(); // id -> {chunks:Map, size, complete, expiresAt, owner}
  return {
    begin({ owner, sizeBytes, ttlMs = 3600_000, now = Date.now() }) {
      check(typeof owner === "string" && owner.length > 0);
      check(Number.isSafeInteger(sizeBytes) && sizeBytes > 0 &&
        sizeBytes <= MAX_OBJECT_BYTES, "unavailable");
      const id = randomUUID();
      objects.set(id, { owner, sizeBytes, chunks: new Map(),
        complete: false, expiresAt: now + ttlMs });
      return { id, chunkBytes: CHUNK_BYTES,
        chunks: Math.ceil(sizeBytes / CHUNK_BYTES) };
    },
    putChunk(id, index, data, now = Date.now()) {
      const o = objects.get(id);
      check(o && !o.complete && o.expiresAt > now, "unavailable");
      const total = Math.ceil(o.sizeBytes / CHUNK_BYTES);
      check(Number.isInteger(index) && index >= 0 && index < total);
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data ?? "");
      const expected = index === total - 1
        ? o.sizeBytes - index * CHUNK_BYTES : CHUNK_BYTES;
      check(buf.length === expected);
      o.chunks.set(index, buf); // idempotent re-upload of same chunk
      return { received: o.chunks.size, total };
    },
    status(id, now = Date.now()) {
      const o = objects.get(id);
      check(o && o.expiresAt > now, "unavailable");
      const total = Math.ceil(o.sizeBytes / CHUNK_BYTES);
      const missing = [];
      for (let i = 0; i < total; i++) if (!o.chunks.has(i)) missing.push(i);
      return { complete: o.complete, received: o.chunks.size, total, missing };
    },
    complete(id, expectedSha256, now = Date.now()) {
      const o = objects.get(id);
      check(o && o.expiresAt > now, "unavailable");
      const total = Math.ceil(o.sizeBytes / CHUNK_BYTES);
      check(o.chunks.size === total, "unavailable");
      const body = Buffer.concat(
        Array.from({ length: total }, (_, i) => o.chunks.get(i)));
      check(body.length === o.sizeBytes);
      if (expectedSha256)
        check(createHash("sha256").update(body).digest("base64url") ===
          expectedSha256, "id_conflict");
      o.complete = true;
      o.body = body;
      o.chunks.clear();
      return { id, sizeBytes: o.sizeBytes };
    },
    // Resumable download: byte range of a completed object.
    range(id, start, end, now = Date.now()) {
      const o = objects.get(id);
      check(o && o.complete && o.expiresAt > now, "unavailable");
      check(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
        start >= 0 && end >= start && end < o.sizeBytes);
      return o.body.subarray(start, end + 1);
    },
    cancel(id) { return objects.delete(id); },
    // Orphan cleanup: expired incomplete uploads and expired objects.
    sweep(now = Date.now()) {
      let removed = 0;
      for (const [id, o] of objects)
        if (o.expiresAt <= now) { objects.delete(id); removed++; }
      return removed;
    },
  };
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
