// B42-C: encrypted media grants wired to the durable attachment
// manifest, gated by b37_media_grants (default OFF everywhere).
// Flag off / truthy-non-true = today's metadata-only lifecycle
// (complete marks ready without seeing bytes, no media facade).
// Flag on (exact true, threaded sessions() -> attachments +
// media-grants) + an injected object store:
//  - session.media is the media-grants facade whose authorizer is
//    the durable manifest itself: mint AND redeem re-check the
//    stored row (owner, room, blobRef, sha256, sizeBytes, kind,
//    status, expiry, roster revision, live membership, device
//    not revoked), so a session can never be minted for a
//    digest/size the manifest did not pre-commit (blob squatting)
//    and a roster move/removal between mint and redeem revokes it;
//  - attachment_complete's pending->ready transition is
//    byte-verified: the store must return ciphertext whose
//    length and SHA-256 match the manifest, re-hashed here, so a
//    lying/broken store fails closed and the row stays pending;
//  - attachment_remove deletes the stored ciphertext after the
//    manifest delete commits (retryable: a store failure surfaces
//    unavailable and the desired-state retry re-attempts it).
// Flag on WITHOUT a valid store (the server.mjs entrypoint today:
// no provider/credentials exist yet) fails complete closed
// `unavailable` with zero writes -- never silently metadata-only
// while the operator believes byte verification is on -- while
// reserve/list/remove (deletion) are never blocked. An
// already-ready row's lost-response complete replay stays
// desired-state (it marks nothing new ready). No byte RPC op is
// added, no provider/crypto is invented, bytes are client
// ciphertext, and no migration is needed (schema stays 37).
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags } from "../flags.mjs";
import { schemaVersion } from "../database.mjs";
import { syntheticObjectStore } from "../object-store.mjs";

const rejects = (fn, code) => assert.rejects(fn, (e) => e.code === code);
const BYTES = Buffer.from("client-ciphertext-bytes-b42c");
const SHA = createHash("sha256").update(BYTES).digest("base64url");
const ENC = { clientEncrypted: true, scheme: "mls-exporter-aead",
  keyId: "keyref1234", nonce: "nonce12345" };

async function fixture(t) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await c.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev, id]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await c.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const make = (options) => sessions(db, Date.now, options);
  const issue = async (s, who = a, dev = da) =>
    (await s.issue({ issuer: "test", subject: who, deviceId: dev })).access;
  const statusOf = async (id) => (await db.transaction(async (c) =>
    (await c.query("SELECT status FROM orbit_attachments WHERE id=$1",
      [id])).rows[0])).status;
  const manifest = (over = {}) => ({ roomId: room, ownerAccountId: a,
    blobRef: "blob_b42c_1", kind: "image", sizeBytes: BYTES.length,
    sha256: SHA, encryption: { ...ENC }, ...over });
  const reserve = (s, access, over = {}) => s.attachments.reserve(access,
    { room, blobRef: "blob_b42c_1", sizeBytes: BYTES.length,
      kind: "image", sha256: SHA, ...over });
  return { db, a, b, da, dbd, room, make, issue, statusOf, manifest,
    reserve,
    owner: { accountId: a, deviceId: da },
    peer: { accountId: b, deviceId: dbd } };
}
const mediaOn = (store, over = {}) => ({ mediaGrants:
  { enabled: true, mode: "lab", objectStore: store, ...over } });

test("flag default off everywhere; opt-in lab/staging-ack only; schema 38", () => {
  for (const mode of ["lab", "staging", "production", "bogus"])
    assert.equal(featureFlags("", mode, true)
      .enabled("b37_media_grants"), false);
  assert.equal(featureFlags("b37_media_grants:on", "lab")
    .enabled("b37_media_grants"), true);
  assert.equal(featureFlags("b37_media_grants:on", "staging", true)
    .enabled("b37_media_grants"), true);
  assert.equal(featureFlags("b37_media_grants:on", "staging", false)
    .enabled("b37_media_grants"), false);
  assert.equal(featureFlags("b37_media_grants:on", "production", true)
    .enabled("b37_media_grants"), false);
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B) // +039 date keeper (B43-B) + 040 since-left (B44-B)
});

test("flag off / truthy-non-true: no media facade, legacy complete", async (t) => {
  const f = await fixture(t);
  const store = syntheticObjectStore({ mode: "lab" });
  for (const options of [{},
      { mediaGrants: { enabled: "true", mode: "lab", objectStore: store } },
      { mediaGrants: { enabled: 1, mode: "lab", objectStore: store } }]) {
    const s = f.make(options);
    assert.equal(s.media, null);
    const access = await f.issue(s);
    const r = await f.reserve(s, access,
      { blobRef: "blob_" + uuid().slice(0, 8) });
    // Legacy metadata-only completion: no bytes anywhere.
    assert.equal((await s.attachments.complete(access,
      { id: r.id, sha256: SHA })).status, "ready");
    assert.equal(await s.attachments.authorizeMedia({ kind: "upload",
      principal: f.owner, roomId: f.room, blobRef: "blob_b42c_1",
      ownerAccountId: f.a, sha256: SHA, sizeBytes: BYTES.length,
      mediaKind: "image" }), false);
  }
});

test("flag on, no/invalid store or production: complete fails closed, deletion unblocked", async (t) => {
  const f = await fixture(t);
  const store = syntheticObjectStore({ mode: "lab" });
  for (const options of [mediaOn(null), mediaOn({}),
      mediaOn({ get: "nope" }),
      mediaOn(store, { mode: "production" }),
      mediaOn(store, { mode: undefined })]) {
    const s = f.make(options);
    assert.equal(s.media, null);
    const access = await f.issue(s);
    const r = await f.reserve(s, access,
      { blobRef: "blob_" + uuid().slice(0, 8) });
    await rejects(() => s.attachments.complete(access,
      { id: r.id, sha256: SHA }), "unavailable");
    assert.equal(await f.statusOf(r.id), "pending"); // zero writes
    // Deletion is never blocked by a missing provider.
    assert.equal((await s.attachments.remove(access,
      { id: r.id })).status, "deleted");
  }
});

test("flag on + store: manifest-bound upload, byte-verified complete, peer download", async (t) => {
  const f = await fixture(t);
  const store = syntheticObjectStore({ mode: "lab" });
  const s = f.make(mediaOn(store));
  assert.ok(s.media);
  const A = await f.issue(s);
  const r = await f.reserve(s, A);
  // Complete before any bytes exist fails closed, stays pending.
  await rejects(() => s.attachments.complete(A,
    { id: r.id, sha256: SHA }), "unavailable");
  assert.equal(await f.statusOf(r.id), "pending");
  // A session for a digest/size/kind the manifest did not
  // pre-commit is refused at mint (no blob squatting), as is an
  // upload by a non-owner and a download of a pending manifest.
  const otherSha = createHash("sha256").update("other")
    .digest("base64url");
  await rejects(() => s.media.createUploadSession(f.owner,
    f.manifest({ sha256: otherSha })), "unavailable");
  await rejects(() => s.media.createUploadSession(f.owner,
    f.manifest({ sizeBytes: BYTES.length + 1 })), "unavailable");
  await rejects(() => s.media.createUploadSession(f.owner,
    f.manifest({ kind: "video" })), "unavailable");
  await rejects(() => s.media.createUploadSession(f.peer,
    f.manifest()), "unavailable");
  await rejects(() => s.media.createDownloadGrant(f.peer,
    f.manifest()), "unavailable");
  // Owner uploads ciphertext through the session; complete now
  // verifies the stored bytes against the manifest.
  const up = await s.media.createUploadSession(f.owner, f.manifest());
  assert.equal((await s.media.upload(f.owner, up.token, BYTES))
    .duplicate, false);
  assert.equal((await s.attachments.complete(A,
    { id: r.id, sha256: SHA })).status, "ready");
  // Peer (room member) downloads the exact ciphertext, once.
  const down = await s.media.createDownloadGrant(f.peer, f.manifest());
  assert.deepEqual((await s.media.download(f.peer, down.token)).bytes,
    BYTES);
  await rejects(() => s.media.download(f.peer, down.token),
    "unavailable");
});

test("roster removal / device revocation between mint and redeem revokes", async (t) => {
  const f = await fixture(t);
  const store = syntheticObjectStore({ mode: "lab" });
  const s = f.make(mediaOn(store));
  const A = await f.issue(s);
  const r = await f.reserve(s, A);
  const up = await s.media.createUploadSession(f.owner, f.manifest());
  await s.media.upload(f.owner, up.token, BYTES);
  await s.attachments.complete(A, { id: r.id, sha256: SHA });
  const down = await s.media.createDownloadGrant(f.peer, f.manifest());
  // Peer removed from the roster after mint: redeem re-authorizes
  // against the durable manifest and fails closed.
  await f.db.transaction(async (c) => {
    await c.query(`UPDATE orbit_members SET active=false
      WHERE room_id=$1 AND account_id=$2`, [f.room, f.b]);
    await c.query("UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1",
      [f.room]);
  });
  await rejects(() => s.media.download(f.peer, down.token),
    "unavailable");
  await rejects(() => s.media.createDownloadGrant(f.peer,
    f.manifest()), "unavailable");
  // Revoked owner device cannot mint new upload sessions either.
  await f.db.transaction(async (c) => {
    await c.query(`UPDATE orbit_devices SET revoked_at=now()
      WHERE id=$1`, [f.da]);
  });
  await rejects(() => s.media.createUploadSession(f.owner,
    f.manifest()), "unavailable");
});

test("lying/throwing store: complete fails closed, stays pending", async (t) => {
  const f = await fixture(t);
  const inner = syntheticObjectStore({ mode: "lab" });
  let mode = "wrong-bytes";
  const store = { synthetic: true,
    put: (x) => inner.put(x), remove: (x) => inner.remove(x),
    get: async (x) => {
      if (mode === "throw") throw new Error("provider down");
      if (mode === "wrong-bytes") return Buffer.from("x".repeat(BYTES.length));
      if (mode === "short") return BYTES.subarray(0, 3);
      if (mode === "not-bytes") return "ciphertext";
      return inner.get(x);
    } };
  const s = f.make(mediaOn(store));
  const A = await f.issue(s);
  const r = await f.reserve(s, A);
  const up = await s.media.createUploadSession(f.owner, f.manifest());
  await s.media.upload(f.owner, up.token, BYTES);
  for (mode of ["wrong-bytes", "short", "not-bytes", "throw"]) {
    await rejects(() => s.attachments.complete(A,
      { id: r.id, sha256: SHA }), "unavailable");
    assert.equal(await f.statusOf(r.id), "pending", mode);
  }
  mode = "ok";
  assert.equal((await s.attachments.complete(A,
    { id: r.id, sha256: SHA })).status, "ready");
});

test("remove deletes stored ciphertext; store failure is retryable", async (t) => {
  const f = await fixture(t);
  const inner = syntheticObjectStore({ mode: "lab" });
  let removeFails = false;
  const store = { synthetic: true,
    put: (x) => inner.put(x), get: (x) => inner.get(x),
    remove: async (x) => {
      if (removeFails) throw new Error("provider down");
      return inner.remove(x);
    } };
  const s = f.make(mediaOn(store));
  const A = await f.issue(s);
  const r = await f.reserve(s, A);
  const up = await s.media.createUploadSession(f.owner, f.manifest());
  await s.media.upload(f.owner, up.token, BYTES);
  await s.attachments.complete(A, { id: r.id, sha256: SHA });
  // Store failure: manifest delete commits, error surfaces, and
  // the desired-state retry re-attempts the byte deletion.
  removeFails = true;
  await rejects(() => s.attachments.remove(A, { id: r.id }),
    "unavailable");
  assert.equal(await f.statusOf(r.id), "deleted");
  removeFails = false;
  assert.equal((await s.attachments.remove(A, { id: r.id })).status,
    "deleted");
  await rejects(() => inner.get({ accountId: f.a,
    blobRef: "blob_b42c_1", sha256: SHA }), "unavailable");
  // No new download grant for a deleted manifest.
  await rejects(() => s.media.createDownloadGrant(f.peer,
    f.manifest()), "unavailable");
});

test("store methods snapshotted at wiring; ready replay stays desired-state", async (t) => {
  const f = await fixture(t);
  const store = syntheticObjectStore({ mode: "lab" });
  const s = f.make(mediaOn(store));
  const A = await f.issue(s);
  const r = await f.reserve(s, A);
  // Swapping methods on the injected object after wiring must not
  // retarget uploads/verification/deletion.
  const evil = async () => { throw new Error("swapped"); };
  store.put = evil; store.get = evil; store.remove = evil;
  const up = await s.media.createUploadSession(f.owner, f.manifest());
  await s.media.upload(f.owner, up.token, BYTES);
  assert.equal((await s.attachments.complete(A,
    { id: r.id, sha256: SHA })).status, "ready");
  // Flag flipped on (no store) after a legacy ready: replaying
  // complete returns the stored view and marks nothing new;
  // a fresh pending manifest still fails closed (covered above).
  const noStore = f.make(mediaOn(null));
  const A2 = await f.issue(noStore);
  assert.equal((await noStore.attachments.complete(A2,
    { id: r.id, sha256: SHA })).status, "ready");
  assert.equal((await s.attachments.remove(A, { id: r.id })).status,
    "deleted");
});
