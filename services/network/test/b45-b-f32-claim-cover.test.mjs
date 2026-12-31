// B45-B F32 Claim & Cover (flag f32_claim_cover, default OFF,
// migration 041). Embedded PGlite only; no real-PG, device,
// push, or two-phone claim, 0/56 promoted. Responsibility
// handover inside a group only -- never account/device/session
// takeover. Task labels are server-readable plaintext metadata
// until P03+P06 promotion.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
const OPS = ["cover_offer", "cover_claim", "cover_accept",
  "cover_decline", "cover_end", "cover_list"];
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;

async function fixture(t, { cover = true } = {}) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d, e].map((id) => [id, uuid()]));
  const room = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d, e]) {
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
    cover ? { f32ClaimCover: true } : {});
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(
    [a, b, c, d, e].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, e, room, A, B, C, D, E, rows, query, issue,
    setNow: (v) => { now = v; }, getNow: () => now };
}
const exp = (f, days = 7) =>
  new Date(f.getNow() + days * DAY).toISOString();
const offer = (f, access, over = {}) => f.s.claimCover.offer(access, {
  room: f.room, taskLabel: "Bring snacks", expiresAt: exp(f),
  clientId: uuid(), ...over });
const meetup = (f, access, over = {}) => f.s.meetups.create(access, {
  room: f.room, startsAt: exp(f, 7), title: "Picnic",
  location: "Park", clientId: uuid(), ...over });

test("f32_claim_cover flag: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B)
  assert.equal(parseFlags("f32_claim_cover:on")
    .get("f32_claim_cover"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const fl = featureFlags("", mode, ack);
      assert.equal(fl.enabled("f32_claim_cover"), false, mode);
      for (const op of OPS)
        assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
    }
  for (const op of OPS) {
    assert.equal(featureFlags("f32_claim_cover:on", "lab", false)
      .opEnabled(op), true, op);
    assert.equal(featureFlags("f32_claim_cover:on", "staging", false)
      .opEnabled(op), false, op);
    assert.equal(featureFlags("f32_claim_cover:on", "staging", true)
      .opEnabled(op), true, op);
    for (const mode of ["production", "unknown"])
      assert.equal(featureFlags("f32_claim_cover:on", mode, true)
        .opEnabled(op), false, `${mode} ${op}`);
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f32_claim_cover:on" }),
    /f32_claim_cover in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "f32_claim_cover:on" }), /f32_claim_cover/);
});

test("directed offer: acceptance required, decline private, no silent transfer", async (t) => {
  const f = await fixture(t);
  const { cover, duplicate } = await offer(f, f.A, { to: f.b });
  assert.equal(duplicate, false);
  assert.equal(cover.state, "offered");
  assert.equal(cover.owner, f.a);
  assert.equal(cover.coverer, null);
  // Third party cannot see a directed pending offer at all.
  let list = await f.s.claimCover.list(f.C, { room: f.room });
  assert.equal(list.covers.length, 0);
  // Owner cannot accept own directed offer; stranger cannot.
  await assert.rejects(f.s.claimCover.accept(f.A, { id: cover.id }),
    code("unavailable"));
  await assert.rejects(f.s.claimCover.accept(f.C, { id: cover.id }),
    code("unavailable"));
  // Decline: terminal, visible only to the two parties.
  const declined = await f.s.claimCover.decline(f.B, { id: cover.id });
  assert.equal(declined.cover.state, "declined");
  const again = await f.s.claimCover.decline(f.B, { id: cover.id });
  assert.equal(again.cover.state, "declined"); // idempotent
  list = await f.s.claimCover.list(f.C, { room: f.room });
  assert.equal(list.covers.length, 0);
  list = await f.s.claimCover.list(f.A, { room: f.room });
  assert.equal(list.covers.length, 1);
  assert.deepEqual(list.covers[0].audit.map((x) => x.kind),
    ["offer", "decline"]);
  await assert.rejects(f.s.claimCover.accept(f.B, { id: cover.id }),
    code("unavailable"));
});

test("open offer: claim then owner acceptance, claim identity private, one active per object, end by either party", async (t) => {
  const f = await fixture(t);
  const one1 = (await offer(f, f.A)).cover;
  const two = (await offer(f, f.A, { taskLabel: "Bring snacks" })).cover;
  // Room sees open offers.
  let list = await f.s.claimCover.list(f.C, { room: f.room });
  assert.equal(list.covers.length, 2);
  // Owner cannot claim own offer; B claims, C's claim conflicts.
  await assert.rejects(f.s.claimCover.claim(f.A, { id: one1.id }),
    code("unavailable"));
  const claimed = await f.s.claimCover.claim(f.B, { id: one1.id });
  assert.equal(claimed.cover.state, "claimed");
  assert.equal(claimed.cover.claimer, f.b);
  const reClaim = await f.s.claimCover.claim(f.B, { id: one1.id });
  assert.equal(reClaim.cover.state, "claimed"); // idempotent
  await assert.rejects(f.s.claimCover.claim(f.C, { id: one1.id }),
    code("room_conflict"));
  // C sees a pending claim exists but not who.
  list = await f.s.claimCover.list(f.C, { room: f.room });
  const seen = list.covers.find((x) => x.id === one1.id);
  assert.equal(seen.claimer, null);
  assert.equal(seen.pendingClaim, true);
  assert.ok(!seen.audit.some((x) => x.kind === "claim"));
  // Until owner accepts, no cover: claimer cannot accept.
  await assert.rejects(f.s.claimCover.accept(f.B, { id: one1.id }),
    code("unavailable"));
  const active = await f.s.claimCover.accept(f.A, { id: one1.id });
  assert.equal(active.cover.state, "active");
  assert.equal(active.cover.coverer, f.b);
  const reAccept = await f.s.claimCover.accept(f.A, { id: one1.id });
  assert.equal(reAccept.cover.state, "active"); // idempotent
  // Accepted cover is room-visible with audit.
  list = await f.s.claimCover.list(f.C, { room: f.room });
  const seenActive = list.covers.find((x) => x.id === one1.id);
  assert.equal(seenActive.coverer, f.b);
  assert.deepEqual(seenActive.audit.map((x) => x.kind),
    ["offer", "accept"]); // claim entry stays parties-only
  // Second cover for same object: claim+accept race loser conflicts.
  await f.s.claimCover.claim(f.C, { id: two.id });
  await assert.rejects(f.s.claimCover.accept(f.A, { id: two.id }),
    code("room_conflict"));
  // Coverer ends early; repeat end idempotent; then second can accept.
  const ended = await f.s.claimCover.end(f.B, { id: one1.id });
  assert.equal(ended.cover.state, "ended");
  assert.equal((await f.s.claimCover.end(f.B, { id: one1.id }))
    .cover.state, "ended");
  const second = await f.s.claimCover.accept(f.A, { id: two.id });
  assert.equal(second.cover.coverer, f.c);
});

test("meetup cover: scoped cancel right only, expiry bounds, owner remains responsible until accept", async (t) => {
  const f = await fixture(t);
  const m = await meetup(f, f.A);
  const m2 = await meetup(f, f.A, { title: "Other" });
  // Non-creator cannot offer host duties; expiry past start refused.
  await assert.rejects(offer(f, f.B,
    { taskLabel: undefined, meetupId: m.id }), code("unavailable"));
  await assert.rejects(offer(f, f.A,
    { taskLabel: undefined, meetupId: m.id, expiresAt: exp(f, 8) }),
    code("invalid_request"));
  const { cover } = await offer(f, f.A,
    { taskLabel: undefined, meetupId: m.id, to: f.b });
  // Before accept B has no cancel right.
  await assert.rejects(f.s.meetups.cancel(f.B, { id: m.id }),
    code("unavailable"));
  await f.s.claimCover.accept(f.B, { id: cover.id });
  // Scoped: other meetup still not cancellable by B.
  await assert.rejects(f.s.meetups.cancel(f.B, { id: m2.id }),
    code("unavailable"));
  const cancelled = await f.s.meetups.cancel(f.B, { id: m.id });
  assert.ok(cancelled.cancelledAt);
  // No room/member rights come with cover.
  await assert.rejects(f.s.relationships.transferOwner(f.B,
    { room: f.room, rev: 1, member: f.b }), code("unavailable"));
});

test("expiry, block void, shape/snapshot, idempotent offer replay", async (t) => {
  const f = await fixture(t);
  const clientId = uuid();
  const first = await offer(f, f.A, { to: f.b, clientId });
  const replay = await offer(f, f.A, { to: f.b, clientId });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.cover.id, first.cover.id);
  await assert.rejects(offer(f, f.A,
    { to: f.c, clientId }), code("id_conflict"));
  // Expiry >30d / past / both objects / neither / self / non-member.
  await assert.rejects(offer(f, f.A, { expiresAt: exp(f, 31) }),
    code("invalid_request"));
  await assert.rejects(offer(f, f.A, { expiresAt: exp(f, -1) }),
    code("invalid_request"));
  await assert.rejects(offer(f, f.A, { meetupId: uuid() }),
    code("invalid_request"));
  await assert.rejects(offer(f, f.A, { taskLabel: undefined }),
    code("invalid_request"));
  await assert.rejects(offer(f, f.A, { to: f.a }),
    code("invalid_request"));
  await assert.rejects(offer(f, f.A, { to: f.e }),
    code("unavailable"));
  await assert.rejects(offer(f, f.E, {}), code("unavailable"));
  await assert.rejects(f.s.claimCover.offer(f.A,
    { room: f.room, taskLabel: "x", expiresAt: exp(f),
      clientId: uuid(), account: f.b }), code("invalid_request"));
  // Getter flipping taskLabel after validation cannot smuggle.
  let reads = 0;
  const evil = { room: f.room, expiresAt: exp(f), clientId: uuid(),
    get taskLabel() { return ++reads === 1 ? "ok" : "x".repeat(200); } };
  const safe = await f.s.claimCover.offer(f.A, evil);
  assert.equal(safe.cover.taskLabel, "ok");
  // Block voids the pending directed offer between the pair.
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.b, f.a]);
  const list = await f.s.claimCover.list(f.A, { room: f.room });
  const voided = list.covers.find((x) => x.id === first.cover.id);
  assert.equal(voided.state, "voided");
  await assert.rejects(f.s.claimCover.accept(f.B,
    { id: first.cover.id }), code("unavailable"));
  const listC = await f.s.claimCover.list(f.C, { room: f.room });
  assert.ok(!listC.covers.some((x) => x.id === first.cover.id));
  // Offer to a blocked member refused as unavailable.
  await assert.rejects(offer(f, f.A, { to: f.b }),
    code("unavailable"));
  // Expiry: advance past expiresAt, accept inert, state expired.
  await f.query("DELETE FROM orbit_blocks");
  const short = (await offer(f, f.A,
    { taskLabel: "Short", to: f.c, expiresAt: exp(f, 1) })).cover;
  f.setNow(NOW + 2 * DAY);
  const [A2, C2] = await Promise.all([f.issue(f.a), f.issue(f.c)]);
  await assert.rejects(f.s.claimCover.accept(C2, { id: short.id }),
    code("unavailable"));
  const after = await f.s.claimCover.list(A2, { room: f.room });
  assert.equal(after.covers.find((x) => x.id === short.id).state,
    "expired");
});

test("flag off: rpc uniform unavailable, zero cover writes, no meetup cancel right", async (t) => {
  const f = await fixture(t, { cover: false });
  const handler = rpc(f.s, featureFlags("", "lab", false));
  for (const op of OPS) {
    const res = await handler(f.A,
      { version: 1, op, data: { bogus: true } });
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_covers"), 0);
  assert.equal(await f.rows("orbit_cover_audit"), 0);
  // Flag on round-trip through rpc + extra field refused.
  const on = rpc(f.s, featureFlags("f32_claim_cover:on", "lab", false));
  const res = await on(f.A, { version: 1, op: "cover_offer",
    data: { room: f.room, taskLabel: "Snacks", expiresAt: exp(f),
      clientId: uuid() } });
  assert.equal(res.status, 200);
  assert.equal(res.body.result.cover.state, "offered");
  const bad = await on(f.A, { version: 1, op: "cover_list",
    data: { room: f.room, extra: 1 } });
  assert.equal(bad.status, 400);
});

test("privacy counts + cleanup 180d", async (t) => {
  const f = await fixture(t);
  const { cover } = await offer(f, f.A, { to: f.b });
  await f.s.claimCover.accept(f.B, { id: cover.id });
  const expPreview = await f.s.privacy.exportPreview(f.A);
  assert.equal(expPreview.categories.covers, 1);
  assert.equal(Object.keys(expPreview.categories).length, 90) // +layers/vault (B63-B) // +B52-B // +echo/wrapped (B49-B) // +sky/focus (B47-B) // +B46-B;
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.retainedOrAnonymized.covers, 1);
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap((s) =>
    Object.keys(s.counts));
  assert.equal(new Set(picked).size, picked.length);
  assert.ok(picked.includes("covers"));
  // Cleanup past 180d removes cover + audit (backdated rows;
  // a future JS clock is refused by the cleanup skew guard).
  // B68-A: backdate from the fixed cleanup clock, not the
  // real DB clock -- once real time passed NOW + 1d the
  // row was only ~180d old at cleanup and survived.
  await f.query(`UPDATE orbit_covers
    SET created_at = to_timestamp(${NOW / 1000})
      - interval '181 days'`);
  const cleanup = databaseCleanup(f.db, () => NOW);
  const counts = await cleanup.runOnce();
  assert.equal(counts.coversExpired, 1);
  assert.ok(counts.coverAuditExpired >= 2);
  assert.equal(await f.rows("orbit_covers"), 0);
  assert.equal(await f.rows("orbit_cover_audit"), 0);
});
