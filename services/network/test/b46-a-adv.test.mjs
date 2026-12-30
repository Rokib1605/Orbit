// B46-A adversarial on B45 union297: F32 claim-cover privacy/
// lifecycle seams, since-left cursor clock-step, reminder-job
// snapshot, b37 provider-injection options/authorize binding.
// Embedded PGlite only; flags/gates off by default, 0/56.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { createReminderDispatcher } from "../reminders.mjs";
import { createB37Integrator, B37_SEAM_FLAGS }
  from "../b37-integrator.mjs";
import { featureFlags } from "../flags.mjs";
import { syntheticObjectStore } from "../object-store.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  const room = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c, d])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, () => now,
    { f32ClaimCover: true, f30SinceLeft: true });
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all([a, b, c, d].map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, room, A, B, C, D, query, issue,
    setNow: (v) => { now = v; }, getNow: () => now };
}
const exp = (f, days = 7) =>
  new Date(f.getNow() + days * DAY).toISOString();
const offer = (f, access, over = {}) => f.s.claimCover.offer(access, {
  room: f.room, taskLabel: "Bring snacks", expiresAt: exp(f),
  clientId: uuid(), ...over });
const listed = async (f, access, id) =>
  (await f.s.claimCover.list(access, { room: f.room }))
    .covers.find((x) => x.id === id);

test("BA46-1 directed never-accepted cover stays parties-only after withdraw/expiry", async (t) => {
  const f = await fixture(t);
  // Owner withdraws a directed pending offer: terminal state
  // must not publish the private offer to the room.
  const withdrawn = (await offer(f, f.A,
    { to: f.b, taskLabel: "Secret directed" })).cover;
  await f.s.claimCover.end(f.A, { id: withdrawn.id });
  assert.equal(await listed(f, f.C, withdrawn.id), undefined,
    "withdrawn directed offer leaked to room");
  assert.equal((await listed(f, f.B, withdrawn.id)).state, "ended");
  // Directed offer that expires unaccepted: same.
  const expiring = (await offer(f, f.A,
    { to: f.b, taskLabel: "Secret expiry", expiresAt: exp(f, 1) })).cover;
  // Open offer that expires was public; stays room-visible.
  const open = (await offer(f, f.A,
    { taskLabel: "Public expiry", expiresAt: exp(f, 1) })).cover;
  f.setNow(NOW + 2 * DAY);
  const [A2, C2] = await Promise.all([f.issue(f.a), f.issue(f.c)]);
  assert.equal(await listed(f, C2, expiring.id), undefined,
    "expired directed offer leaked to room");
  assert.equal((await listed(f, A2, expiring.id)).state, "expired");
  assert.equal((await listed(f, C2, open.id)).state, "expired");
});

test("BA46-2 block honoured on cover list, claim probe and scoped meetup cancel", async (t) => {
  const f = await fixture(t);
  const open = (await offer(f, f.A, { taskLabel: "Blocked owner" })).cover;
  const m = await f.s.meetups.create(f.A, { room: f.room,
    startsAt: exp(f, 7), title: "Picnic", location: "Park",
    clientId: uuid() });
  const directed = (await offer(f, f.A,
    { taskLabel: undefined, meetupId: m.id, to: f.b })).cover;
  await f.s.claimCover.accept(f.B, { id: directed.id });
  // C blocks the owner: A's covers vanish from C's list, and a
  // claim probe collapses to unavailable (no existence oracle).
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.c, f.a]);
  assert.equal(await listed(f, f.C, open.id), undefined);
  assert.equal(await listed(f, f.C, directed.id), undefined);
  await assert.rejects(f.s.claimCover.claim(f.C, { id: directed.id }),
    code("unavailable"));
  // D blocks the coverer: the active cover vanishes for D too.
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.d, f.b]);
  assert.equal(await listed(f, f.D, directed.id), undefined);
  assert.ok(await listed(f, f.B, directed.id), "party still sees own");
  // Owner blocks coverer after accept: scoped cancel right dies
  // with the block; unblocking restores it.
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.a, f.b]);
  await assert.rejects(f.s.meetups.cancel(f.B, { id: m.id }),
    code("unavailable"));
  await f.query(
    "DELETE FROM orbit_blocks WHERE actor=$1 AND target=$2", [f.a, f.b]);
  assert.ok((await f.s.meetups.cancel(f.B, { id: m.id })).cancelledAt);
});

test("BA46-3 open offer of a departed owner voids; claim cannot squat it", async (t) => {
  const f = await fixture(t);
  const open = (await offer(f, f.A)).cover;
  await f.query(`UPDATE orbit_members SET active=false
    WHERE room_id=$1 AND account_id=$2`, [f.room, f.a]);
  await assert.rejects(f.s.claimCover.claim(f.B, { id: open.id }),
    code("unavailable"));
  // The rejecting claim rolls its sweep back with the tx; the
  // next successful touch (list) persists the void.
  assert.equal(await listed(f, f.C, open.id), undefined);
  const [row] = await f.query(
    "SELECT state FROM orbit_covers WHERE id=$1", [open.id]);
  assert.equal(row.state, "voided");
});

test("BA46-4 future-dated digest cursor is cursor_ahead, not immortal", async (t) => {
  const f = await fixture(t);
  const base = await f.s.sinceLeft.get(f.A, {});
  assert.deepEqual(base.changes, []);
  // Cursor minted while the clock was stepped +10y, then the
  // clock corrected: created_at years ahead must not satisfy
  // the 180d horizon for a decade.
  const forged = uuid();
  await f.query(`INSERT INTO orbit_digest_cursors
    (id, account_id, seq, created_at) VALUES($1,$2,0,$3)`,
    [forged, f.a, new Date(NOW + 10 * 365 * DAY)]);
  await assert.rejects(f.s.sinceLeft.ack(f.A, { cursor: forged }),
    code("cursor_ahead"));
  await assert.rejects(
    f.s.sinceLeft.get(f.A, { sinceCursor: forged }),
    code("cursor_ahead"));
  // The genuine baseline cursor still works.
  assert.deepEqual(
    (await f.s.sinceLeft.get(f.A,
      { sinceCursor: base.nextCursor })).changes, []);
});

test("BA46-5 reminder job snapshot-once; throwing getter suppresses", async () => {
  const sent = [];
  const dispatch = createReminderDispatcher({
    pushTokens: { targets: async (accountId) => {
        sent.push(["targets", accountId]);
        return [{ deviceId: "dev1", provider: "fcm" }]; },
      removeTarget: async () => {} },
    provider: { synthetic: true,
      send: async (p) => { sent.push(["send", p]); return { ok: true }; } },
  });
  // accountId validates as the job owner, then flips to a victim
  // for the target lookup: only the first read may dispatch.
  let reads = 0;
  const evil = { jobId: "job-1",
    get accountId() { return ++reads === 1 ? "owner" : "victim"; } };
  const result = await dispatch(evil);
  assert.equal(result.sent, 1);
  assert.deepEqual(sent[0], ["targets", "owner"]);
  assert.equal(sent[1][1].dedupKey, "job-1");
  const bomb = { jobId: "job-2",
    get accountId() { throw new Error("boom"); } };
  assert.deepEqual(await dispatch(bomb),
    { sent: 0, suppressed: "no_targets" });
});

test("BA46-6 b37 options snapshot; mediaAuthorize bound to providers", async () => {
  const allOn = Object.values(B37_SEAM_FLAGS)
    .map((n) => `${n}:on`).join(",");
  // Throwing options getters fail closed, never crash wiring.
  const bomb = createB37Integrator({
    get mode() { throw new Error("boom"); },
    get flags() { throw new Error("boom"); },
    get providers() { throw new Error("boom"); } });
  assert.equal(bomb.status().kinds.mls.gateOpen, false);
  await assert.rejects(bomb.mls(), code("unavailable"));
  assert.equal(createB37Integrator(null).status().synthetic, true);
  // Authorizer as a method on the providers object (this-bound,
  // like the MLS/media methods) must keep its receiver; swapping
  // it after wiring stays inert.
  const providers = {
    mediaObjectStore: syntheticObjectStore({ mode: "lab" }),
    allowed: true,
    async mediaAuthorize() { return this.allowed === true; },
  };
  const seam = createB37Integrator({
    flags: featureFlags(allOn, "lab"), mode: "lab", providers });
  providers.allowed = false;
  providers.mediaAuthorize = async () => false;
  const media = await seam.media();
  const bytes = Buffer.from("client-ciphertext-bytes");
  const { createHash } = await import("node:crypto");
  const manifest = { roomId: uuid(), ownerAccountId: uuid(),
    blobRef: "blobref123", kind: "image", sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("base64url"),
    encryption: { clientEncrypted: true, scheme: "mls-exporter-aead",
      keyId: "keyref1234", nonce: "nonce12345" } };
  const owner = { accountId: manifest.ownerAccountId, deviceId: uuid() };
  // Bound at wiring: this.allowed was true then... the receiver
  // is the providers object, so flipping allowed is visible to
  // the bound method; restore it and the session must mint.
  providers.allowed = true;
  const up = await media.createUploadSession(owner, manifest);
  assert.ok(up.token);
});
