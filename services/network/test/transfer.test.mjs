// MB04 resumable synthetic transfer + notification dedup.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { memoryObjectStore, notificationQueue, CHUNK_BYTES }
  from "../transfer.mjs";

test("resumable upload, checksum, range download, cancel, sweep", () => {
  const store = memoryObjectStore();
  const body = Buffer.alloc(CHUNK_BYTES * 2 + 10, 7);
  const { id, chunks } = store.begin({ owner: "a", sizeBytes: body.length });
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
  assert.throws(() => store.begin({ owner: "a", sizeBytes: 26 * 1024 * 1024 }),
    (e) => e.code === "unavailable");
  const orphan = store.begin({ owner: "a", sizeBytes: 10, ttlMs: 1000, now: 0 });
  assert.equal(store.sweep(2000), 1);
  assert.throws(() => store.status(orphan.id, 2000),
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
