// MB04 provider-independent attachment transfer + notification queue.
//
// Synthetic in-memory reference implementation of the interfaces a
// real object-store / push provider must satisfy. Content is opaque
// (encrypted by clients once CP02 passes); this layer validates size,
// chunking, authorization hooks, expiry, cancellation and orphan
// cleanup. Real media stays disabled until CP02 + provider selection.
// B1-B: this store is OWNER-only (range/status/cancel all require
// the uploading owner) -- it is an upload-staging prototype, NOT a
// recipient download path. Recipient fetch must go through the
// grant-authorized P04 byte endpoint (per-fetch re-authorization),
// never by handing a recipient this handle or the object id.
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
// B55-C: options were destructured in the signatures below,
  // so a throwing getter / null options crashed construction
  // raw instead of the pinned invalid_request quota refusal
  // (verified), and a throwing clock crashed sweep/enqueue/
  // drain raw (verified; drain already failed closed [] on a
  // non-finite clock). Snapshot each option exactly once;
  // unreadable/shapeless wiring is the pinned refusal, a
  // broken clock is unavailable / empty drain.
const snapOptions = (options, fields) => {
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) check(false);
    const out = {};
    for (const [name, dflt] of fields) {
      const value = options[name];
      out[name] = value === undefined ? dflt : value;
    }
    return out;
  } catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
const readClock = (clock) => {
  let now;
  try { now = clock(); } catch { return NaN; }
  return now;
};
export const MAX_OBJECT_BYTES = 25 * 1024 * 1024;
export const CHUNK_BYTES = 256 * 1024;

// Bind a handle to the account resolved by the service, never a request
// field. Only the service receives the global cleanup capability.
export function memoryObjectStore(options = {}) {
  // B1-B: default per-owner byte quota (16 MiB) was below the
  // manifest/object maximum (25 MiB), so a max-size attachment
  // could never begin with defaults. One max object per owner.
  // B1-B: completed-object retention, separate from the <=1 h
  // incomplete-upload TTL (see complete()).
  const { clock, maxObjects, maxBytes, maxObjectsPerOwner,
    maxBytesPerOwner, completedTtlMs } = snapOptions(options, [
    ["clock", Date.now], ["maxObjects", 128],
    ["maxBytes", 64 * 1024 * 1024], ["maxObjectsPerOwner", 16],
    ["maxBytesPerOwner", MAX_OBJECT_BYTES],
    ["completedTtlMs", 30 * 24 * 3600_000]]);
  // REV-16 adversarial: the per-owner quotas were unvalidated,
  // so Infinity/"999" silently bypassed the per-owner cap
  // (verified: 20 begins past the default 16; the global caps
  // still bounded the store). Validate all four quotas.
  check(Number.isSafeInteger(maxObjects) && maxObjects > 0 &&
    Number.isSafeInteger(maxBytes) && maxBytes > 0 &&
    Number.isSafeInteger(maxObjectsPerOwner) && maxObjectsPerOwner > 0 &&
    Number.isSafeInteger(maxBytesPerOwner) && maxBytesPerOwner > 0 &&
    Number.isSafeInteger(completedTtlMs) && completedTtlMs > 0 &&
    completedTtlMs <= 30 * 24 * 3600_000 &&
    typeof clock === "function");
  // B1-B: a NaN clock made expiresAt NaN -- lookup always failed
  // yet sweep never freed the reserved bytes (permanent quota
  // leak, reproduced). Fail closed on a non-finite clock read.
  const nowMs = () => {
    const now = readClock(clock);
    check(Number.isFinite(now), "unavailable");
    return now;
  };
  const objects = new Map();
  // B22-B AR2: bounded tombstones of cancelled own objects so
  // an exact cancel retry can return false (desired state)
  // while foreign/unknown ids keep the pinned unavailable
  // (transfer.test.mjs owner isolation). Server-minted ids
  // only; oldest evicted past 1000.
  const cancelled = new Map(); // id -> owner
  let reserved = 0;
  function discard(id, object) {
    reserved -= object.sizeBytes;
    return objects.delete(id);
  }
  // B7-B AC5: an object begun while the clock was stepped
  // forward carried a far-future expiresAt; after correction
  // it stayed readable and held its quota for years (verified:
  // a 60 s incomplete upload survived correction and sweep,
  // bricking a maxObjectsPerOwner=1 owner with rate_limited).
  // An expiry further out than the object's whole possible
  // lifetime (+60 s skew) is a broken clock, not retention:
  // incomplete uploads live <=1 h, completed ones at most
  // max(completedTtlMs, the incomplete hour they may retain).
  const live = (object, now) => {
    const bound = (object.body
      ? Math.max(completedTtlMs, 3600_000) : 3600_000) + 60_000;
    return object.expiresAt > now && object.expiresAt - now <= bound;
  };
  function sweep(at) {
    const now = at === undefined ? nowMs() : at;
    let removed = 0;
    for (const [id, object] of objects) {
      if (!live(object, now) && discard(id, object)) removed++;
    }
    return removed;
  }
  function forOwner(owner) {
    check(typeof owner === "string" && owner.length > 0 && owner.length <= 128);
    function lookup(id, at) {
      const object = objects.get(id);
      check(object && object.owner === owner &&
        live(object, at === undefined ? nowMs() : at), "unavailable");
      return object;
    }
    return {
      begin(args) {
        // B55-C: destructured in the signature, a throwing
        // sizeBytes getter crashed raw (verified); snapshot
        // once, unreadable/shapeless is invalid_request.
        const { sizeBytes, ttlMs } = snapOptions(args, [
          ["sizeBytes", undefined], ["ttlMs", 3600_000]]);
        check(Number.isSafeInteger(sizeBytes) && sizeBytes > 0 &&
          sizeBytes <= MAX_OBJECT_BYTES, "unavailable");
        // C-F7: incomplete uploads expire within 1h; per-owner
        // object/byte quotas stop one owner reserving the whole
        // shared store by beginning uploads and sending nothing.
        check(Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= 3600_000);
        // B55-C: one clock reading per begin -- sweep and
        // expiry previously read separately, so a flipping
        // clock minted an already-dead object holding quota.
        const now = nowMs();
        sweep(now);
        const mine = [...objects.values()].filter(o => o.owner === owner);
        const myBytes = mine.reduce((n, o) => n + o.sizeBytes, 0);
        check(mine.length < maxObjectsPerOwner &&
          sizeBytes <= maxBytesPerOwner - myBytes, "rate_limited");
        check(objects.size < maxObjects && sizeBytes <= maxBytes - reserved, "rate_limited");
        const id = randomUUID();
        const total = Math.ceil(sizeBytes / CHUNK_BYTES);
        objects.set(id, { owner, sizeBytes, total, chunks: new Map(),
          body: null, downloaded: 0, expiresAt: now + ttlMs });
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
          total: o.total, missing, expiresAt: o.expiresAt };
      },
      complete(id, expectedSha256) {
        const now = nowMs();
        const o = lookup(id, now);
        if (!o.body) {
          check(o.chunks.size === o.total, "unavailable");
          const body = Buffer.concat(Array.from({ length: o.total }, (_, i) => o.chunks.get(i)));
          const digest = createHash("sha256").update(body).digest("base64url");
          check(digest === expectedSha256, "id_conflict");
          o.digest = digest;
          o.body = body;
          o.chunks.clear();
          // B1-B adversarial: ttlMs is the INCOMPLETE-upload TTL
          // (<=1 h), but a completed object kept that expiry, so
          // a finished voice note vanished <=1 h after begin --
          // vs the manifest's 30-day life. Completion extends
          // retention (never shortens it).
          o.expiresAt = Math.max(o.expiresAt, now + completedTtlMs);
        } else {
          check(o.digest === expectedSha256, "id_conflict");
        }
        return { id, sizeBytes: o.sizeBytes, expiresAt: o.expiresAt };
      },
      range(id, start, end) {
        const o = lookup(id);
        check(o.body, "unavailable");
        check(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
          start >= 0 && end >= start && end < o.sizeBytes);
        // C-F7: download budget 4x object size (resume-friendly,
        // not an unbounded re-read oracle).
        // AUTONOMOUS-NEXT2-A: check before charging -- a
        // rejected over-budget range previously burned budget
        // for bytes never returned, permanently denying a
        // later in-budget resume range.
        check(o.downloaded + (end - start + 1) <= o.sizeBytes * 4,
          "rate_limited");
        o.downloaded += end - start + 1;
        return Buffer.from(o.body.subarray(start, end + 1));
      },
      // B22-B AR2: cancel was not desired-state -- an exact
      // lost-response retry threw unavailable, and an
      // expired-but-unswept object could not be cancelled by
      // its owner to free the quota slot (lookup's live
      // check). Deleting one's own object can only lower
      // state: own object (live or expired) discards and
      // returns true, its exact retry returns false via the
      // bounded tombstone above; foreign/unknown ids keep
      // the pinned unavailable, indistinguishable as before.
      cancel(id) {
        const object = objects.get(id);
        if (!object || object.owner !== owner) {
          check(cancelled.get(id) === owner, "unavailable");
          return false;
        }
        const removed = discard(id, object);
        if (cancelled.size >= 1000)
          cancelled.delete(cancelled.keys().next().value);
        cancelled.set(id, owner);
        return removed;
      },
    };
  }
  return { forOwner, sweep };
}

// Content-free notification queue: wake-up only, deduplicated by key,
// revoked devices dropped at dispatch time by the caller's target list.
export function notificationQueue(options = {}) {
  const { maxPerAccount, maxAccounts, ttlMs, clock } =
    snapOptions(options, [["maxPerAccount", 100],
      ["maxAccounts", 10000], ["ttlMs", 24 * 3600_000],
      ["clock", Date.now]]);
  // REV-16 adversarial: maxPerAccount:Infinity made the
  // per-account queue unbounded (verified 150 enqueues past
  // the default 100); validate like the quotas above.
  // AUTONOMOUS-NEXT2-A: the account map itself was unbounded
  // and accountId/dedupKey shape unchecked (empty and 100k-char
  // account ids accepted; 20k distinct accounts retained).
  // Cap distinct accounts; existing accounts keep enqueueing.
  check(Number.isSafeInteger(maxPerAccount) && maxPerAccount > 0 &&
    Number.isSafeInteger(maxAccounts) && maxAccounts > 0 &&
    Number.isSafeInteger(ttlMs) && ttlMs > 0 &&
    ttlMs <= 7 * 24 * 3600_000 && typeof clock === "function");
  const queues = new Map(); // accountId -> Map(dedupKey -> item)
  // B4-B Z5: queued wake-ups never expired, so maxAccounts
  // distinct accounts that never drained permanently bricked
  // enqueue for every new account (rate_limited forever) and
  // stale wake-ups were delivered arbitrarily late. Items now
  // expire after ttlMs (default 24 h); a future/non-finite
  // stamp (clock stepped) expires too, fail-closed like
  // presence. The target account is swept on every enqueue/
  // drain; all accounts are swept only when a new account
  // needs a slot at capacity, so the common path stays O(1)
  // in distinct accounts.
  const sweepAccount = (accountId, now) => {
    const q = queues.get(accountId);
    if (!q) return;
    for (const [key, item] of q)
      if (!Number.isFinite(item.at) || item.at > now ||
          item.at <= now - ttlMs) q.delete(key);
    if (q.size === 0) queues.delete(accountId);
  };
  return {
    enqueue(accountId, dedupKey, kind) {
      check(typeof accountId === "string" && accountId.length >= 1 &&
        accountId.length <= 128 && typeof dedupKey === "string" &&
        dedupKey.length >= 1 && dedupKey.length <= 128 &&
        ["message", "call", "reminder", "meetup"].includes(kind));
      const now = readClock(clock);
      check(Number.isFinite(now), "unavailable");
      sweepAccount(accountId, now);
      if (!queues.has(accountId)) {
        if (queues.size >= maxAccounts)
          for (const id of [...queues.keys()]) sweepAccount(id, now);
        check(queues.size < maxAccounts, "rate_limited");
        queues.set(accountId, new Map());
      }
      const q = queues.get(accountId);
      // B25-B AU5: dedup was key-alone, so a message wake-up
      // silently swallowed a call wake-up with the same key.
      // The dispatcher dedups per account+kind (B-F7); match it.
      const queueKey = JSON.stringify([kind, dedupKey]);
      if (q.has(queueKey)) return { queued: false, duplicate: true };
      check(q.size < maxPerAccount, "rate_limited");
      // No title/body/content fields by construction.
      q.set(queueKey, { dedupKey, kind, at: now });
      return { queued: true, duplicate: false };
    },
    drain(accountId) {
      const now = readClock(clock);
      if (!Number.isFinite(now)) return [];
      sweepAccount(accountId, now);
      const q = queues.get(accountId);
      if (!q) return [];
      const items = [...q.values()].map((v) =>
        ({ dedupKey: v.dedupKey, kind: v.kind }));
      queues.delete(accountId);
      return items;
    },
    revoke(accountId) { return queues.delete(accountId); },
  };
}
