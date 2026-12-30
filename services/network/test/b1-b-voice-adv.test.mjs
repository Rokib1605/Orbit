// B1-B F04 voice/attachment adversarial regressions (synthetic).
// Each test fails on the pre-B1-B union code (see probe in report).
import { createHash, randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { memoryObjectStore, MAX_OBJECT_BYTES } from "../transfer.mjs";

const digest = (b) => createHash("sha256").update(b).digest("base64url");

async function fixture(t) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid();
  const room1 = uuid(), room2 = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room1, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room2, b]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room1, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room1, b]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room2, b]);
  });
  const s = sessions(db);
  const A = (await s.issue({ issuer: "test", subject: a, deviceId: da })).access;
  const B = (await s.issue({ issuer: "test", subject: b, deviceId: dbd })).access;
  return { s, A, B, room1, room2 };
}
const voice = (room, blobRef, sha256 = "A".repeat(43)) =>
  ({ room, blobRef, sizeBytes: 100, kind: "voice", sha256 });

test("B1-B non-canonical digest rejected at reserve and complete", async (t) => {
  const { s, A, room1 } = await fixture(t);
  // "C"*43 can never be SHA-256 base64url output (last char: 2 bits).
  await assert.rejects(s.attachments.reserve(A, voice(room1, "voice_nc_1", "C".repeat(43))),
    (e) => e.code === "invalid_request");
  const ok = await s.attachments.reserve(A, voice(room1, "voice_nc_2"));
  await assert.rejects(s.attachments.complete(A, { id: ok.id, sha256: "C".repeat(43) }),
    (e) => e.code === "invalid_request");
  assert.equal((await s.attachments.complete(A,
    { id: ok.id, sha256: "A".repeat(43) })).status, "ready");
});

test("B1-B list cursor is room/revision scoped, no foreign oracle", async (t) => {
  const { s, A, B, room1, room2 } = await fixture(t);
  const r1 = await s.attachments.reserve(A, voice(room1, "voice_cur_1"));
  await s.attachments.complete(A, { id: r1.id, sha256: "A".repeat(43) });
  const foreign = await s.attachments.reserve(B, voice(room2, "voice_cur_2"));
  await s.attachments.complete(B, { id: foreign.id, sha256: "A".repeat(43) });
  const pending = await s.attachments.reserve(A, voice(room1, "voice_cur_3", "E".repeat(43)));
  for (const afterId of [foreign.id, pending.id, uuid()])
    await assert.rejects(s.attachments.list(A, { room: room1, afterId }),
      (e) => e.code === "unavailable");
  // Legit cursor still pages; cursor deleted since paging still works.
  assert.deepEqual(await s.attachments.list(A, { room: room1, afterId: r1.id }), []);
  await s.attachments.remove(A, { id: r1.id });
  assert.deepEqual(await s.attachments.list(A, { room: room1, afterId: r1.id }), []);
});

test("B1-B remove revokes unredeemed grants; grant after remove fails", async (t) => {
  const { s, A, B, room1 } = await fixture(t);
  const r = await s.attachments.reserve(A, voice(room1, "voice_rev_1"));
  await s.attachments.complete(A, { id: r.id, sha256: "A".repeat(43) });
  const { grant } = await s.attachments.grant(B, { id: r.id });
  await s.attachments.remove(A, { id: r.id });
  await assert.rejects(s.attachments.redeemGrant(B, { grant }),
    (e) => e.code === "unavailable");
  await assert.rejects(s.attachments.grant(B, { id: r.id }),
    (e) => e.code === "unavailable");
});

test("B1-B object store: account-scoped blobRef, declared-size bound", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const acctA = uuid(), acctB = uuid();
  const a = Buffer.from("account-A-voice-ciphertext");
  const b = Buffer.from("account-B-voice-ciphertext!");
  await store.put({ accountId: acctA, blobRef: "shared_ref_1",
    sha256: digest(a), sizeBytes: a.length, bytes: a });
  // Same blobRef under another account is a different object now.
  await store.put({ accountId: acctB, blobRef: "shared_ref_1",
    sha256: digest(b), sizeBytes: b.length, bytes: b });
  assert.deepEqual(await store.get({ accountId: acctA,
    blobRef: "shared_ref_1", sha256: digest(a) }), a);
  await assert.rejects(store.get({ accountId: acctB,
    blobRef: "shared_ref_1", sha256: digest(a) }),
    (e) => e.code === "unavailable");
  // Declared size must equal actual bytes; accountId is required.
  await assert.rejects(store.put({ accountId: acctA, blobRef: "size_ref_1",
    sha256: digest(a), sizeBytes: 1, bytes: a }),
    (e) => e.code === "invalid_request");
  await assert.rejects(store.put({ blobRef: "size_ref_2",
    sha256: digest(a), sizeBytes: a.length, bytes: a }),
    (e) => e.code === "invalid_request");
  // Remove is account-scoped too.
  assert.deepEqual(await store.remove({ accountId: acctB, blobRef: "shared_ref_1" }),
    { removed: true });
  assert.deepEqual(await store.get({ accountId: acctA,
    blobRef: "shared_ref_1", sha256: digest(a) }), a);
});

test("B1-B transfer: completed retention outlives upload TTL", () => {
  let now = 0;
  const root = memoryObjectStore({ clock: () => now, completedTtlMs: 60_000 });
  const st = root.forOwner("a");
  const body = Buffer.from("voicebytes");
  const { id } = st.begin({ sizeBytes: body.length, ttlMs: 1000 });
  st.putChunk(id, 0, body);
  const done = st.complete(id, digest(body));
  assert.equal(done.expiresAt, 60_000);
  now = 30_000; // past upload TTL, inside retention
  assert.deepEqual(st.range(id, 0, 3), body.subarray(0, 4));
  assert.equal(root.sweep(), 0);
  now = 60_001;
  assert.equal(root.sweep(), 1);
  // Incomplete upload still expires at its short TTL.
  const o2 = st.begin({ sizeBytes: 3, ttlMs: 1000 });
  now += 1001;
  assert.equal(root.sweep(), 1);
  assert.throws(() => st.status(o2.id), (e) => e.code === "unavailable");
});

test("B1-B transfer: NaN clock fails closed, max-size begin with defaults", () => {
  const bad = memoryObjectStore({ clock: () => NaN });
  assert.throws(() => bad.forOwner("a").begin({ sizeBytes: 1 }),
    (e) => e.code === "unavailable");
  assert.throws(() => bad.sweep(), (e) => e.code === "unavailable");
  assert.throws(() => memoryObjectStore({ clock: 42 }),
    (e) => e.code === "invalid_request");
  assert.throws(() => memoryObjectStore({ completedTtlMs: 0 }),
    (e) => e.code === "invalid_request");
  const root = memoryObjectStore({});
  const { chunks } = root.forOwner("a").begin({ sizeBytes: MAX_OBJECT_BYTES });
  assert.equal(chunks, 100);
});
