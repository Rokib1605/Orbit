// MB04 resumable synthetic transfer + notification dedup.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { memoryObjectStore, notificationQueue, CHUNK_BYTES }
  from "../transfer.mjs";

test("resumable upload, checksum, range download, cancel, sweep", () => {
  let now = 0;
  const root = memoryObjectStore({clock: () => now});
  const store = root.forOwner("a");
  const body = Buffer.alloc(CHUNK_BYTES * 2 + 10, 7);
  const { id, chunks } = store.begin({ sizeBytes: body.length });
  assert.equal(chunks, 3);
  store.putChunk(id, 0, body.subarray(0, CHUNK_BYTES));
  store.putChunk(id, 2, body.subarray(CHUNK_BYTES * 2));
  assert.deepEqual(store.status(id).missing, [1]); // resume point
  assert.throws(() => store.complete(id), (e) => e.code === "unavailable");
  store.putChunk(id, 1, body.subarray(CHUNK_BYTES, CHUNK_BYTES * 2));
  store.putChunk(id, 1, body.subarray(CHUNK_BYTES, CHUNK_BYTES * 2)); // retry
  const sha = createHash("sha256").update(body).digest("base64url");
  assert.throws(() => store.complete(id, "wrong"), (e) => e.code === "id_conflict");
  store.complete(id, sha);
  assert.deepEqual(store.range(id, 5, 9), body.subarray(5, 10));
  assert.throws(() => store.begin({ sizeBytes: 26 * 1024 * 1024 }),
    (e) => e.code === "unavailable");
  const orphan = store.begin({ sizeBytes: 10, ttlMs: 1000 });
  now = 2000;
  assert.equal(root.sweep(), 1);
  assert.throws(() => store.status(orphan.id),
    (e) => e.code === "unavailable");
  assert.equal(store.cancel(id), true);
});

test("notification queue dedups, is content-free, revokes", () => {
  const q = notificationQueue();
  assert.equal(q.enqueue("acc", "msg:1", "message").queued, true);
  assert.equal(q.enqueue("acc", "msg:1", "message").duplicate, true);
  q.enqueue("acc", "call:1", "call");
  const items = q.drain("acc");
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => !("body" in i) && !("title" in i)));
  assert.deepEqual(q.drain("acc"), []);
  q.enqueue("acc", "msg:2", "message");
  q.revoke("acc");
  assert.deepEqual(q.drain("acc"), []);
});

test("owner isolation, immutable retries, quota release and mandatory digest", () => {
  const root = memoryObjectStore({maxBytes: 3});
  const a = root.forOwner("a"), b = root.forOwner("b");
  const {id} = a.begin({sizeBytes: 3});
  const bytes = Buffer.from("abc");
  const digest = createHash("sha256").update(bytes).digest("base64url");
  assert.throws(() => b.begin({sizeBytes: 1}), {code:"rate_limited"});
  assert.throws(() => b.putChunk(id, 0, bytes), {code:"unavailable"});
  a.putChunk(id, 0, bytes);
  bytes.fill(0);
  assert.throws(() => a.putChunk(id, 0, bytes), {code:"id_conflict"});
  assert.throws(() => a.complete(id), {code:"id_conflict"});
  assert.throws(() => b.complete(id, digest), {code:"unavailable"});
  assert.deepEqual(a.complete(id, digest), a.complete(id, digest));
  assert.throws(() => a.complete(id, "wrong"), {code:"id_conflict"});
  assert.deepEqual(a.status(id), {complete:true, received:1, total:1, missing:[],
    expiresAt: a.status(id).expiresAt}); // B1-B: retention expiry exposed
  for (const op of [() => b.status(id), () => b.range(id,0,2), () => b.cancel(id)])
    assert.throws(op, {code:"unavailable"});
  a.range(id,0,2).fill(0);
  assert.equal(a.range(id,0,2).toString(), "abc");
  a.cancel(id);
  assert.throws(() => b.begin({sizeBytes: 3, ttlMs:-1}), {code:"invalid_request"});
  assert.ok(b.begin({sizeBytes: 3}).id);
});
