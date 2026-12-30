// B43-A adversarial on exact merged B42 union282 (schema 38;
// B43 integrator fold: schema 39 after B43-B migration 039):
// fairmeet (B42-B) + media wiring (B42-C) + privacy/cleanup fold.
// Embedded PGlite only; no real-PG/device/two-phone claim,
// flags/gates OFF by default, 0/56 production-promoted.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { schemaVersion } from "../database.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { syntheticObjectStore } from "../object-store.mjs";

const code = (c) => (e) => e.code === c;
const flip = (obj, key, first, rest) => {
  let n = 0;
  Object.defineProperty(obj, key, { enumerable: true,
    get: () => (++n === 1 ? first : rest) });
  return obj;
};

async function fixture(t, clock) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  const room = uuid(), direct = uuid();
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
  });
  const make = (options) => clock
    ? sessions(db, clock, options) : sessions(db, Date.now, options);
  const s = make();
  const issue = async (svc, id) => (await svc.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all(
    [a, b, c, d].map((id) => issue(s, id)));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const create = (access = A, over = {}) => s.fairMeet.create(access,
    { room, clientId: uuid(),
      candidates: [{ label: "Mirpur 10" }, { label: "Dhanmondi" }],
      ...over });
  return { db, s, make, a, b, c, d, dev, room, direct,
    A, B, C, D, issue, rows, create };
}

test("BA43-1 fairmeet snapshot-once: getter/Proxy retarget + NFC expansion", async (t) => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B) // +039 date keeper (B43-B) + 040 since-left (B44-B)
  const f = await fixture(t);
  // Label getter: valid at validation, control chars at snapshot.
  const evilCand = flip({}, "label", "Mirpur 10", "bad\u0001label");
  const made = await f.s.fairMeet.create(f.A, { room: f.room,
    clientId: uuid(),
    candidates: [evilCand, { label: "Dhanmondi" }] });
  assert.deepEqual(made.fairMeet.candidates.map((x) => x.label).sort(),
    ["Dhanmondi", "Mirpur 10"]);
  // Room getter flips to the direct room after validation.
  const roomFlip = flip({ clientId: uuid(),
    candidates: [{ label: "X" }, { label: "Y" }] },
    "room", f.room, f.direct);
  assert.equal((await f.s.fairMeet.create(f.A, roomFlip))
    .fairMeet.room, f.room);
  // Minutes getter flips out of range after validation: the
  // validated value is the one stored, never a raw DB CHECK error.
  const id = made.fairMeet.id;
  const cand = made.fairMeet.candidates[0].candidate;
  const repFlip = flip({ candidate: cand }, "minutes", 10, 9999);
  const rep = await f.s.fairMeet.report(f.A,
    { id, reports: [repFlip] });
  assert.equal(rep.fairMeet.candidates
    .find((x) => x.candidate === cand).myMinutes, 10);
  // Get id getter flips to another comparison.
  const other = await f.create();
  const getFlip = flip({}, "id", id, other.fairMeet.id);
  assert.equal((await f.s.fairMeet.get(f.A, getFlip)).fairMeet.id, id);
  // Throwing Proxy / shapeless inputs: pinned invalid_request,
  // never a raw TypeError, zero writes.
  const before = await f.rows("orbit_fairmeets");
  const boom = new Proxy({}, { ownKeys() { throw new Error("boom"); },
    get() { throw new Error("boom"); } });
  await assert.rejects(f.s.fairMeet.create(f.A, boom),
    code("invalid_request"));
  await assert.rejects(f.s.fairMeet.get(f.A, boom),
    code("invalid_request"));
  await assert.rejects(f.s.fairMeet.report(f.A, { id, reports: boom }),
    code("invalid_request"));
  assert.equal(await f.rows("orbit_fairmeets"), before);
  // NFC expansion: U+0344 decomposes to two code points and does
  // not recompose, so 41 chars normalize to 82 > the 80 cap.
  // That is invalid_request, not a raw DB CHECK failure (500).
  await assert.rejects(f.create(f.A, { candidates: [
    { label: "\u0344".repeat(41) }, { label: "Y" }] }),
    code("invalid_request"));
  assert.equal(await f.rows("orbit_fairmeets"), before);
  // Exactly at the normalized cap still works.
  const atCap = await f.create(f.A, { candidates: [
    { label: "\u0344".repeat(40) }, { label: "Y" }] });
  assert.equal([...atCap.fairMeet.candidates
    .find((x) => x.position === 0).label].length, 80);
});

test("BA43-2 fairmeet lifecycle: future-dated, creator-removed cancel, cleanup expiry", async (t) => {
  let now = Date.now();
  const f = await fixture(t, () => now);
  // Created while the clock was stepped +10y, then corrected:
  // remaining life beyond the whole 180d TTL (+60s skew) is a
  // broken clock (meetup/attachment parity) -- unlisted,
  // unreadable, unreportable, replay unavailable; creator
  // cancel stays as the deletion path.
  now += 10 * 365 * 86400_000;
  const futureAccess = await f.issue(f.s, f.a);
  const future = await f.s.fairMeet.create(futureAccess,
    { room: f.room, clientId: uuid(),
      candidates: [{ label: "Future" }, { label: "Place" }] });
  now -= 10 * 365 * 86400_000;
  const A2 = await f.issue(f.s, f.a);
  await assert.rejects(f.s.fairMeet.get(A2, { id: future.fairMeet.id }),
    code("unavailable"));
  assert.equal((await f.s.fairMeet.list(A2, { room: f.room }))
    .fairMeets.length, 0);
  await assert.rejects(f.s.fairMeet.report(A2,
    { id: future.fairMeet.id, reports: [{
      candidate: future.fairMeet.candidates[0].candidate,
      minutes: 5 }] }), code("unavailable"));
  assert.deepEqual(await f.s.fairMeet.cancel(A2,
    { id: future.fairMeet.id }),
    { id: future.fairMeet.id, cancelled: true });
  // Creator removed from the roster (revision moves): the
  // comparison is retired for everyone and the owner cannot
  // cancel a stale revision, so creator cancel must not also
  // require membership or labels/reports are stranded forever.
  const made = await f.create(f.B);
  const cand = made.fairMeet.candidates[0].candidate;
  await f.s.fairMeet.report(f.C, { id: made.fairMeet.id,
    reports: [{ candidate: cand, minutes: 25 }] });
  await f.db.transaction(async (q) => {
    await q.query(`UPDATE orbit_members SET active=false
      WHERE room_id=$1 AND account_id=$2`, [f.room, f.b]);
    await q.query("UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1",
      [f.room]);
  });
  await assert.rejects(f.s.fairMeet.cancel(f.D, { id: made.fairMeet.id }),
    code("unavailable")); // non-creator non-member: no oracle
  assert.deepEqual(await f.s.fairMeet.cancel(f.B, { id: made.fairMeet.id }),
    { id: made.fairMeet.id, cancelled: true });
  assert.equal(await f.rows("orbit_fairmeet_candidates"), 0);
  assert.equal(await f.rows("orbit_fairmeet_reports"), 0);
  // Cleanup: a comparison past the 180d expiry loses its
  // candidate labels + reports (tombstone only, like cancel),
  // idempotently; live comparisons are untouched.
  const old = await f.create(f.A);
  const oldCand = old.fairMeet.candidates[0].candidate;
  await f.s.fairMeet.report(f.A, { id: old.fairMeet.id,
    reports: [{ candidate: oldCand, minutes: 7 }] });
  await f.db.transaction((q) => q.query(
    `UPDATE orbit_fairmeets SET created_at=$2 WHERE id=$1`,
    [old.fairMeet.id, new Date(now - 181 * 86400_000)]));
  const counts = await databaseCleanup(f.db, () => now).runOnce();
  assert.equal(counts.fairMeetsExpired, 1);
  assert.equal(await f.rows("orbit_fairmeet_candidates"), 0);
  assert.equal(await f.rows("orbit_fairmeet_reports"), 0);
  const again = await databaseCleanup(f.db, () => now).runOnce();
  assert.equal(again.fairMeetsExpired, 0);
  // Privacy counts follow the tombstone: created retained,
  // reports gone; no label text in any preview/manifest.
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.fairMeetReports, 0);
  assert.ok(exp.categories.fairMeetsCreated >= 1);
  const man = await f.s.privacy.exportManifestPreview(f.A);
  assert.equal(JSON.stringify(man).includes("Mirpur"), false);
});

test("BA43-3 media shapeless store / principal getter / throwing authorizer args", async (t) => {
  const f = await fixture(t);
  const bytes = Buffer.from("client-ciphertext-b43a");
  const sha = createHash("sha256").update(bytes).digest("base64url");
  const manifest = { roomId: f.room, ownerAccountId: f.a,
    blobRef: "blob_b43a_1", kind: "image", sizeBytes: bytes.length,
    sha256: sha, encryption: { clientEncrypted: true,
      scheme: "mls-exporter-aead", keyId: "keyref1234",
      nonce: "nonce12345" } };
  const owner = { accountId: f.a, deviceId: f.dev.get(f.a) };
  let putResult = { sizeBytes: bytes.length, duplicate: false };
  let getResult = bytes;
  const store = { put: async () => putResult,
    get: async () => getResult, remove: async () => ({}) };
  const seen = [];
  const media = mediaGrants({ enabled: true, mode: "lab",
    objectStore: store,
    authorize: async (args) => { seen.push(args); return true; } });
  // Principal getter flips account after the shape check: the
  // session must bind (and authorize) the first-read principal.
  const flipPrincipal = flip({ deviceId: owner.deviceId },
    "accountId", f.a, f.b);
  const up = await media.createUploadSession(flipPrincipal, manifest);
  assert.equal(seen.at(-1).principal.accountId, f.a);
  assert.equal((await media.upload(owner, up.token, bytes)).sizeBytes,
    bytes.length);
  // Shapeless/lying store results fail closed unavailable,
  // never TypeError and never a lying size served to the caller.
  for (putResult of [null, "ok", { sizeBytes: 999, duplicate: false },
      { sizeBytes: bytes.length, duplicate: "yes" }]) {
    const s = await media.createUploadSession(owner, manifest);
    await assert.rejects(media.upload(owner, s.token, bytes),
      code("unavailable"), JSON.stringify(putResult));
  }
  putResult = { sizeBytes: bytes.length, duplicate: false };
  // Download: string of the right length, wrong bytes of the
  // right length, and a Proxy are not ciphertext for this
  // manifest -- digest + intrinsic length are re-verified here,
  // not trusted to the store's word.
  for (getResult of ["x".repeat(bytes.length),
      Buffer.from("y".repeat(bytes.length)),
      new Proxy(new Uint8Array(bytes), {}), null]) {
    const g = await media.createDownloadGrant(owner, manifest);
    await assert.rejects(media.download(owner, g.token),
      code("unavailable"));
  }
  getResult = bytes;
  const g = await media.createDownloadGrant(owner, manifest);
  assert.deepEqual((await media.download(owner, g.token)).bytes, bytes);
  // authorizeMedia: every denial is false, incl. throwing args.
  const wired = f.make({ mediaGrants: { enabled: true, mode: "lab",
    objectStore: syntheticObjectStore({ mode: "lab" }) } });
  const boom = new Proxy({}, { get() { throw new Error("boom"); } });
  assert.equal(await wired.attachments.authorizeMedia(boom), false);
  assert.equal(await wired.attachments.authorizeMedia(
    { kind: "upload", principal: boom }), false);
  // Sessions construction with a throwing store/options getter
  // fails closed (no facade, complete unavailable, deletion
  // unblocked) instead of crashing the whole service.
  const throwingStore = {};
  Object.defineProperty(throwingStore, "put",
    { get() { throw new Error("boom"); } });
  const broken = f.make({ mediaGrants: { enabled: true, mode: "lab",
    objectStore: throwingStore } });
  assert.equal(broken.media, null);
  const access = await f.issue(broken, f.a);
  const r = await broken.attachments.reserve(access,
    { room: f.room, blobRef: "blob_b43a_2", sizeBytes: bytes.length,
      kind: "image", sha256: sha });
  await assert.rejects(broken.attachments.complete(access,
    { id: r.id, sha256: sha }), code("unavailable"));
  assert.equal((await broken.attachments.remove(access,
    { id: r.id })).status, "deleted");
});

test("BA43-4 attachment complete/remove snapshot-once (inspect/commit flip)", async (t) => {
  const f = await fixture(t);
  const bytes = Buffer.from("client-ciphertext-b43a-4");
  const sha = createHash("sha256").update(bytes).digest("base64url");
  const store = syntheticObjectStore({ mode: "lab" });
  const s = f.make({ mediaGrants: { enabled: true, mode: "lab",
    objectStore: store } });
  const A = await f.issue(s, f.a);
  const reserve = (blobRef) => s.attachments.reserve(A,
    { room: f.room, blobRef, sizeBytes: bytes.length,
      kind: "image", sha256: sha });
  const first = await reserve("blob_b43a_a");
  const second = await reserve("blob_b43a_b");
  // Bytes exist only under the first manifest's blobRef.
  const owner = { accountId: f.a, deviceId: f.dev.get(f.a) };
  const up = await s.media.createUploadSession(owner,
    { roomId: f.room, ownerAccountId: f.a, blobRef: "blob_b43a_a",
      kind: "image", sizeBytes: bytes.length, sha256: sha,
      encryption: { clientEncrypted: true, scheme: "mls-exporter-aead",
        keyId: "keyref1234", nonce: "nonce12345" } });
  await s.media.upload(owner, up.token, bytes);
  // id getter: first manifest for validation + inspect, second
  // manifest at commit. Byte verification ran against the
  // first; it must never mark the second ready.
  let reads = 0;
  const data = { sha256: sha };
  Object.defineProperty(data, "id", { enumerable: true,
    get: () => (++reads <= 2 ? first.id : second.id) });
  assert.equal((await s.attachments.complete(A, data)).id, first.id);
  const status = async (id) => (await f.db.transaction(async (q) =>
    (await q.query("SELECT status FROM orbit_attachments WHERE id=$1",
      [id])).rows[0])).status;
  assert.equal(await status(first.id), "ready");
  assert.equal(await status(second.id), "pending");
  // Remove id getter flips to the other manifest after check.
  const removeFlip = flip({}, "id", second.id, first.id);
  assert.equal((await s.attachments.remove(A, removeFlip)).id, second.id);
  assert.equal(await status(first.id), "ready");
  assert.equal(await status(second.id), "deleted");
});

test("BA43-5 pins: flags off, rpc redaction, concurrent create/report converge", async (t) => {
  const f = await fixture(t);
  for (const mode of ["lab", "staging", "production", "unknown"])
    for (const ack of [false, true]) {
      const flags = featureFlags("", mode, ack);
      assert.equal(flags.enabled("p3_fair_meet"), false);
      assert.equal(flags.enabled("b37_media_grants"), false);
      assert.equal(flags.opEnabled("fairmeet_create"), false);
    }
  const off = rpc(f.s, featureFlags("", "lab", false));
  const res = await off(f.A, { version: 1, op: "fairmeet_create",
    data: { room: f.room, clientId: uuid(),
      candidates: [{ label: "SecretLabel" }, { label: "Y" }] } });
  assert.equal(res.status, 403);
  assert.equal(JSON.stringify(off.metrics()).includes("SecretLabel"),
    false);
  assert.equal(await f.rows("orbit_fairmeets"), 0);
  // Concurrent duplicate create converges on one row; concurrent
  // report+cancel ends cancelled with no candidate/report rows.
  const clientId = uuid();
  const [one, two] = await Promise.all([
    f.create(f.A, { clientId }), f.create(f.A, { clientId })]);
  assert.equal(one.fairMeet.id, two.fairMeet.id);
  assert.deepEqual([one.duplicate, two.duplicate].sort(),
    [false, true]);
  assert.equal(await f.rows("orbit_fairmeets"), 1);
  const cand = one.fairMeet.candidates[0].candidate;
  const settled = await Promise.allSettled([
    f.s.fairMeet.report(f.B, { id: one.fairMeet.id,
      reports: [{ candidate: cand, minutes: 3 }] }),
    f.s.fairMeet.cancel(f.A, { id: one.fairMeet.id })]);
  assert.equal(settled[1].status, "fulfilled");
  assert.equal(await f.rows("orbit_fairmeet_candidates"), 0);
  assert.equal(await f.rows("orbit_fairmeet_reports"), 0);
});
