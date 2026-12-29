// B59-B F43 Surprise Room (pri49, hidden membership)
// + F39 Favour Loop (pri50, cycle detection, no
// score/money) + F45 Split and Settle (pri51,
// integer balancing, no money movement) + F50
// Promise Pact (pri52, budget-conflict, aggregate
// counts) + F53 Fair Draw (pri53, commit-reveal
// transcript) + F54 Borrow Board (pri54, lend/return)
// + F49 Moment Pool (pri55, consent + upload window,
// refs only). Embedded PGlite only; no real-PG/
// device/two-phone/media/crypto claim, 0/56. All
// text server-readable plaintext until P01+P02.
import { randomUUID as uuid, createHash } from "node:crypto";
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
const FLAGS = [
  ["f43_surprise_room", ["surprise_open",
    "surprise_invite", "surprise_respond",
    "surprise_state", "surprise_reveal",
    "surprise_leave", "surprise_end"]],
  ["f39_favour_loop", ["favour_offer", "favour_claim",
    "favour_done", "favour_cancel", "favour_state"]],
  ["f45_split_settle", ["split_open", "split_share",
    "split_dispute", "split_edit", "split_state",
    "split_settle", "split_cancel"]],
  ["f50_promise_pact", ["pact_open", "pact_join",
    "pact_checkin", "pact_state", "pact_leave",
    "pact_end"]],
  ["f53_fair_draw", ["draw_open", "draw_join",
    "draw_reroll", "draw_reveal", "draw_state",
    "draw_leave", "draw_end"]],
  ["f54_borrow_board", ["borrow_post", "borrow_claim",
    "borrow_return", "borrow_confirm",
    "borrow_withdraw", "borrow_state"]],
  ["f49_moment_pool", ["pool_open", "pool_join",
    "pool_consent", "pool_submit", "pool_state",
    "pool_withdraw", "pool_leave", "pool_end"]],
];
const ALL_OPS = FLAGS.flatMap(([, ops]) => ops);
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const sha256 = (t) => createHash("sha256")
  .update(t, "utf8").digest("hex");

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid(), uuid(), uuid(),
    uuid()];
  const [a, b, c, d, e, g] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of ids) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c, d, g])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, C, D, E, G] = await Promise.all(
    ids.map(issue));
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, issue, a, b, c, d, e, g, A, B, C, D, E, G,
    room, room2, rows, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("flags: seven default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B)
  for (const [flag, ops] of FLAGS) {
    assert.equal(parseFlags(`${flag}:on`).get(flag), true);
    for (const mode of ["lab", "staging", "production"])
      for (const ack of [false, true]) {
        const fl = featureFlags("", mode, ack);
        assert.equal(fl.enabled(flag), false, mode);
        for (const op of ops)
          assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
      }
    for (const op of ops) {
      assert.equal(featureFlags(`${flag}:on`, "lab", false)
        .opEnabled(op), true, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", false)
        .opEnabled(op), false, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", true)
        .opEnabled(op), true, op);
      for (const mode of ["production", "unknown"])
        assert.equal(featureFlags(`${flag}:on`, mode, true)
          .opEnabled(op), false, `${mode} ${op}`);
    }
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const [flag] of FLAGS) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F43 surprise hidden membership + F39 favour loop cycle", async (t) => {
  const f = await fixture(t);
  const su = f.s.surpriseRoom;
  const open = { room: f.room, clientId: uuid(),
    label: "Secret adda", ttlSeconds: 3600 };
  await assert.rejects(su.open(f.E, open), code("unavailable"));
  const made = await su.open(f.A, open);
  assert.equal((await su.open(f.A, open)).duplicate, true);
  await assert.rejects(su.open(f.A,
    { ...open, label: "other" }), code("id_conflict"));
  await assert.rejects(su.open(f.B,
    { ...open, clientId: uuid() }), code("id_conflict"));
  const sid = made.id;
  const inv = { room: f.room, session: sid,
    clientId: uuid(), invitee: f.b };
  assert.equal((await su.invite(f.A, inv)).duplicate, false);
  assert.equal((await su.invite(f.A, inv)).duplicate, true);
  await assert.rejects(su.invite(f.A,
    { ...inv, invitee: f.c }), code("id_conflict"));
  await su.invite(f.A, { room: f.room, session: sid,
    clientId: uuid(), invitee: f.c });
  await su.invite(f.A, { room: f.room, session: sid,
    clientId: uuid(), invitee: f.d });
  // Non-member invitee refused uniformly.
  await assert.rejects(su.invite(f.A, { room: f.room,
    session: sid, clientId: uuid(), invitee: f.e }),
    code("unavailable"));
  // Reveal needs >=1 accepted.
  await assert.rejects(su.reveal(f.A,
    { room: f.room, session: sid }), code("unavailable"));
  await su.respond(f.B, { room: f.room, session: sid,
    accept: true });
  await su.respond(f.C, { room: f.room, session: sid,
    accept: true });
  await su.respond(f.D, { room: f.room, session: sid,
    accept: false });
  // Pre-reveal: counts only, no identities for anyone.
  let st = await su.state(f.A, { room: f.room, session: sid });
  assert.equal(st.invitedCount, 3);
  assert.equal(st.acceptedCount, 2);
  assert.equal(st.members, undefined);
  st = await su.state(f.B, { room: f.room, session: sid });
  assert.equal(st.members, undefined);
  assert.equal(st.ownState, "accepted");
  // Uninvited member gets uniform unavailable.
  await assert.rejects(su.state(f.G,
    { room: f.room, session: sid }), code("unavailable"));
  assert.equal((await su.reveal(f.A,
    { room: f.room, session: sid })).state, "revealed");
  st = await su.state(f.B, { room: f.room, session: sid });
  assert.deepEqual([...st.members].sort(),
    [f.b, f.c].sort()); // declined D never revealed
  // Declined member does not see the member list.
  st = await su.state(f.D, { room: f.room, session: sid });
  assert.equal(st.members, undefined);
  assert.equal((await su.leave(f.C,
    { room: f.room, session: sid })).left, true);
  assert.equal((await su.end(f.A,
    { room: f.room, session: sid })).state, "ended");
  assert.equal(await f.rows("orbit_surprise_invites"), 0);

  // F39: A asks, B helps; B asks, C helps; C asks,
  // A helps -> cycle A->? edges helper->requester:
  // B->A, C->B, A->C forms a 3-loop.
  const fv = f.s.favourLoop;
  await assert.rejects(fv.offer(f.A, { room: f.room,
    clientId: uuid(), label: "x", ttlSeconds: 3600,
    points: 5 }), code("invalid_request"));
  const doFavour = async (asker, helper, label) => {
    const req = await fv.offer(asker, { room: f.room,
      clientId: uuid(), label, ttlSeconds: 3600 });
    await fv.claim(helper, { room: f.room,
      favour: req.id, clientId: uuid() });
    await fv.done(helper, { room: f.room, favour: req.id });
    return req.id;
  };
  await doFavour(f.A, f.B, "carry chairs");
  let fst = await fv.state(f.A, { room: f.room });
  assert.equal(fst.loopDetected, false);
  assert.equal(fst.moneyMovement, false);
  await doFavour(f.B, f.C, "fix cycle");
  await doFavour(f.C, f.A, "notes copy");
  fst = await fv.state(f.A, { room: f.room });
  assert.equal(fst.doneCount, 3);
  assert.equal(fst.loopDetected, true);
  assert.equal(fst.loopLength, 3);
  // Self-claim refused; cancel releases.
  const req = await fv.offer(f.A, { room: f.room,
    clientId: uuid(), label: "tea run", ttlSeconds: 3600 });
  await assert.rejects(fv.claim(f.A, { room: f.room,
    favour: req.id, clientId: uuid() }),
    code("unavailable"));
  await fv.claim(f.B, { room: f.room, favour: req.id,
    clientId: uuid() });
  const rel = await fv.cancel(f.B,
    { room: f.room, favour: req.id });
  assert.equal(rel.released, true);
  assert.equal((await fv.cancel(f.A,
    { room: f.room, favour: req.id })).state, "cancelled");
});

test("F45 split exact balancing + dispute trail; F50 pact budget conflict", async (t) => {
  const f = await fixture(t);
  const sp = f.s.splitSettle;
  // Float money refused.
  await assert.rejects(sp.open(f.A, { room: f.room,
    clientId: uuid(), label: "iftar", currency: "BDT",
    totalMinor: 100.5, ttlSeconds: 3600 }),
    code("invalid_request"));
  const open = { room: f.room, clientId: uuid(),
    label: "iftar", currency: "BDT", totalMinor: 10000,
    ttlSeconds: 3600 };
  const made = await sp.open(f.A, open);
  assert.equal((await sp.open(f.A, open)).duplicate, true);
  await assert.rejects(sp.open(f.A,
    { ...open, totalMinor: 9000 }), code("id_conflict"));
  const sid = made.id;
  const shareA = { room: f.room, split: sid,
    clientId: uuid(), shareMinor: 4000 };
  assert.equal((await sp.share(f.A, shareA)).duplicate,
    false);
  assert.equal((await sp.share(f.A, shareA)).duplicate,
    true);
  await sp.share(f.B, { room: f.room, split: sid,
    clientId: uuid(), shareMinor: 3000 });
  // Unbalanced settle refused (7000 != 10000).
  await assert.rejects(sp.settle(f.A,
    { room: f.room, split: sid }), code("invalid_request"));
  await sp.share(f.C, { room: f.room, split: sid,
    clientId: uuid(), shareMinor: 3000 });
  let st = await sp.state(f.B, { room: f.room, split: sid });
  assert.equal(st.balanced, true);
  assert.equal(st.declaredMinor, 10000);
  assert.equal(st.moneyMovement, false);
  // Dispute blocks settle; payer edit clears + trails.
  await sp.dispute(f.B, { room: f.room, split: sid,
    clientId: uuid(), reason: "tea was free" });
  await assert.rejects(sp.settle(f.A,
    { room: f.room, split: sid }), code("unavailable"));
  await sp.edit(f.A, { room: f.room, split: sid,
    clientId: uuid(), totalMinor: 10000 });
  st = await sp.state(f.B, { room: f.room, split: sid });
  assert.equal(st.state, "open");
  assert.equal(st.trail.length, 2);
  assert.equal(st.trail[0].kind, "dispute");
  assert.equal(st.trail[1].kind, "edit_total");
  const settled = await sp.settle(f.A,
    { room: f.room, split: sid });
  assert.equal(settled.state, "settled");
  assert.equal(settled.moneyMovement, false);
  assert.deepEqual(settled.balances.map(
    (x) => x.owesMinor).sort(), [3000, 3000]);

  const pa = f.s.promisePact;
  const pact = await pa.open(f.A, { room: f.room,
    clientId: uuid(), label: "study pact",
    budgetMinutes: 100, ttlSeconds: 3600 });
  const pid = pact.id;
  await pa.join(f.B, { room: f.room, session: pid,
    clientId: uuid(), pledgeMinutes: 60 });
  // Budget conflict: 60 + 50 > 100.
  await assert.rejects(pa.join(f.C, { room: f.room,
    session: pid, clientId: uuid(), pledgeMinutes: 50 }),
    code("invalid_request"));
  const joined = await pa.join(f.C, { room: f.room,
    session: pid, clientId: uuid(), pledgeMinutes: 40 });
  assert.equal(joined.remainingMinutes, 0);
  await pa.checkin(f.B, { room: f.room, session: pid,
    kept: true });
  await pa.checkin(f.C, { room: f.room, session: pid,
    kept: false });
  st = await pa.state(f.B, { room: f.room, session: pid });
  assert.equal(st.keptCount, 1);
  assert.equal(st.missedCount, 1);
  assert.equal(st.ownCheckin, "kept");
  // No per-person outcome list / score.
  assert.equal(st.participants, undefined);
  assert.equal(st.score, undefined);
  assert.equal((await pa.leave(f.C,
    { room: f.room, session: pid })).left, true);
  assert.equal((await pa.end(f.A,
    { room: f.room, session: pid })).state, "ended");
  assert.equal(await f.rows("orbit_pact_participants"), 0);
});

test("F53 fair draw commit-reveal transcript; F54 borrow lifecycle", async (t) => {
  const f = await fixture(t);
  const dr = f.s.fairDraw;
  const secret1 = "synthetic-secret-one";
  const made = await dr.open(f.A, { room: f.room,
    clientId: uuid(), label: "who brings tea",
    commitment: sha256(secret1), ttlSeconds: 3600 });
  const sid = made.id;
  await dr.join(f.B, { room: f.room, session: sid,
    clientId: uuid() });
  await dr.join(f.C, { room: f.room, session: sid,
    clientId: uuid() });
  // Wrong secret refused.
  await assert.rejects(dr.reveal(f.A, { room: f.room,
    session: sid, secret: "wrong-secret-value" }),
    code("invalid_request"));
  // Pre-reveal reroll: new commitment, counted.
  const secret2 = "synthetic-secret-two";
  const rerolled = await dr.reroll(f.A, { room: f.room,
    session: sid, commitment: sha256(secret2) });
  assert.equal(rerolled.rerollCount, 1);
  const revealed = await dr.reveal(f.A, { room: f.room,
    session: sid, secret: secret2 });
  assert.equal(revealed.state, "revealed");
  assert.ok([f.b, f.c].includes(revealed.winner));
  // Transcript recomputable from revealed secret.
  const entrants = [f.b, f.c].sort();
  const digest = sha256(`${secret2}|${entrants.join(",")}`);
  const expected = entrants[
    Number(BigInt("0x" + digest) % 2n)];
  assert.equal(revealed.winner, expected);
  assert.equal(revealed.transcriptHash,
    sha256(JSON.stringify([sha256(secret2), entrants, 1,
      expected])));
  // Post-reveal reroll refused.
  await assert.rejects(dr.reroll(f.A, { room: f.room,
    session: sid, commitment: sha256("third-secret-x") }),
    code("unavailable"));
  assert.equal((await dr.end(f.A,
    { room: f.room, session: sid })).state, "ended");

  const bo = f.s.borrowBoard;
  await assert.rejects(bo.post(f.A, { room: f.room,
    clientId: uuid(), item: "umbrella",
    remindersOptIn: true, ttlSeconds: 3600,
    depositMinor: 500 }), code("invalid_request"));
  const post = { room: f.room, clientId: uuid(),
    item: "umbrella", remindersOptIn: true,
    ttlSeconds: 3600 };
  const listing = await bo.post(f.A, post);
  assert.equal((await bo.post(f.A, post)).duplicate, true);
  assert.equal(listing.remindersDispatched, false);
  const lid = listing.id;
  await assert.rejects(bo.claim(f.A, { room: f.room,
    listing: lid, clientId: uuid() }),
    code("unavailable")); // own listing
  await bo.claim(f.B, { room: f.room, listing: lid,
    clientId: uuid() });
  // Lender cannot confirm before borrower returns.
  await assert.rejects(bo.confirm(f.A,
    { room: f.room, listing: lid }), code("unavailable"));
  assert.equal((await bo.return(f.B,
    { room: f.room, listing: lid })).state, "returned");
  assert.equal((await bo.confirm(f.A,
    { room: f.room, listing: lid })).state, "closed");
  let st = await bo.state(f.A, { room: f.room });
  assert.equal(st.listings.length, 0);
  // Withdraw unclaimed; release claimed.
  const l2 = await bo.post(f.A, { room: f.room,
    clientId: uuid(), item: "charger",
    remindersOptIn: false, ttlSeconds: 3600 });
  await bo.claim(f.C, { room: f.room, listing: l2.id,
    clientId: uuid() });
  assert.equal((await bo.withdraw(f.C,
    { room: f.room, listing: l2.id })).released, true);
  assert.equal((await bo.withdraw(f.A,
    { room: f.room, listing: l2.id })).state, "withdrawn");
  st = await bo.state(f.A, { room: f.room });
  assert.equal(st.moneyMovement, false);
});

test("F49 moment pool consent + upload window + withdrawal", async (t) => {
  const f = await fixture(t);
  const po = f.s.momentPool;
  const made = await po.open(f.A, { room: f.room,
    clientId: uuid(), label: "eid moments",
    windowSeconds: 600, ttlSeconds: 3600 });
  const sid = made.id;
  await po.join(f.B, { room: f.room, session: sid,
    clientId: uuid() });
  await po.join(f.C, { room: f.room, session: sid,
    clientId: uuid() });
  // Submit before consent refused.
  await assert.rejects(po.submit(f.B, { room: f.room,
    session: sid, clientId: uuid(),
    momentRef: "sha256:abcdef0123456789" }),
    code("unavailable"));
  await po.consent(f.B, { room: f.room, session: sid,
    consent: true });
  await po.consent(f.C, { room: f.room, session: sid,
    consent: true });
  // Bytes never accepted, reference only.
  await assert.rejects(po.submit(f.B, { room: f.room,
    session: sid, clientId: uuid(),
    momentRef: "sha256:abcdef0123456789",
    bytes: "AAAA" }), code("invalid_request"));
  const sub = { room: f.room, session: sid,
    clientId: uuid(), momentRef: "sha256:abcdef0123456789" };
  assert.equal((await po.submit(f.B, sub)).duplicate, false);
  assert.equal((await po.submit(f.B, sub)).duplicate, true);
  await assert.rejects(po.submit(f.B,
    { ...sub, momentRef: "sha256:0123456789abcdef" }),
    code("id_conflict"));
  await po.submit(f.C, { room: f.room, session: sid,
    clientId: uuid(), momentRef: "sha256:0123456789abcdef" });
  let st = await po.state(f.B, { room: f.room, session: sid });
  assert.equal(st.windowOpen, true);
  assert.equal(st.submissionCount, 2);
  assert.equal(st.poolReady, true);
  assert.equal(st.mediaBytesHeld, false);
  assert.equal(st.ownRef, "sha256:abcdef0123456789");
  // Withdrawal deletes ref + revokes consent.
  assert.equal((await po.withdraw(f.B,
    { room: f.room, session: sid })).withdrawn, true);
  st = await po.state(f.C, { room: f.room, session: sid });
  assert.equal(st.submissionCount, 1);
  assert.equal(st.poolReady, false);
  // After the window, submission refused.
  f.setNow(NOW + 601000);
  f.B = await f.issue(f.b); // session TTL passed
  f.A = await f.issue(f.a);
  await po.consent(f.B, { room: f.room, session: sid,
    consent: true });
  await assert.rejects(po.submit(f.B, { room: f.room,
    session: sid, clientId: uuid(),
    momentRef: "sha256:abcdef0123456789" }),
    code("unavailable"));
  st = await po.state(f.B, { room: f.room, session: sid });
  assert.equal(st.windowOpen, false);
  assert.equal((await po.end(f.A,
    { room: f.room, session: sid })).state, "ended");
  assert.equal(await f.rows("orbit_pool_submissions"), 0);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ALL_OPS) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  for (const table of ["orbit_surprise_sessions",
      "orbit_favour_requests", "orbit_split_ledgers",
      "orbit_pact_sessions", "orbit_draw_sessions",
      "orbit_borrow_listings", "orbit_pool_sessions"])
    assert.equal(await f.rows(table), 0, table);
  const on = rpc(f.s, featureFlags(
    FLAGS.map(([flag]) => `${flag}:on`).join(","),
    "lab", false));
  for (const [op, data] of [
    ["surprise_open", { room: f.room, clientId: uuid(),
      label: "rpc surprise", ttlSeconds: 300 }],
    ["favour_offer", { room: f.room, clientId: uuid(),
      label: "rpc favour", ttlSeconds: 300 }],
    ["split_open", { room: f.room, clientId: uuid(),
      label: "rpc split", currency: "BDT",
      totalMinor: 1000, ttlSeconds: 300 }],
    ["pact_open", { room: f.room, clientId: uuid(),
      label: "rpc pact", budgetMinutes: 60,
      ttlSeconds: 300 }],
    ["draw_open", { room: f.room, clientId: uuid(),
      label: "rpc draw",
      commitment: sha256("rpc-draw-secret"),
      ttlSeconds: 300 }],
    ["borrow_post", { room: f.room, clientId: uuid(),
      item: "rpc item", remindersOptIn: false,
      ttlSeconds: 300 }],
    ["pool_open", { room: f.room, clientId: uuid(),
      label: "rpc pool", windowSeconds: 300,
      ttlSeconds: 300 }],
  ]) {
    const r = await on(f.A, { version: 1, op, data });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  for (const k of ["surpriseSessions", "favourLoops",
      "splitLedgers", "promisePacts", "fairDraws",
      "borrowBoard", "momentPools"])
    assert.ok(preview.categories[k] >= 1, k);
  assert.equal(Object.keys(preview.categories).length, 90) // +layers/vault (B63-B);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  for (const k of ["surpriseSessions", "favourLoops",
      "splitLedgers", "promisePacts", "fairDraws",
      "borrowBoard", "momentPools"])
    assert.equal(deletion.wouldDelete[k],
      preview.categories[k], k);
  assert.equal(Object.keys(deletion.wouldDelete).length, 81);
  const manifest =
    await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  for (const k of ["surpriseSessions", "favourLoops",
      "splitLedgers", "promisePacts", "fairDraws",
      "borrowBoard", "momentPools"])
    assert.ok(picked.includes(k), k);
  assert.equal(picked.length, 90);
  // Cleanup expires all seven past TTL; reaps 30 d.
  f.setNow(NOW + 301000);
  let counts = await databaseCleanup(f.db,
    () => f.now()).runOnce();
  assert.equal(counts.surpriseExpired, 1);
  assert.equal(counts.favourExpired, 1);
  assert.equal(counts.splitExpired, 1);
  assert.equal(counts.pactExpired, 1);
  assert.equal(counts.drawExpired, 1);
  assert.equal(counts.borrowExpired, 1);
  assert.equal(counts.poolExpired, 1);
  const old = new Date(NOW - 31 * 86400_000);
  for (const table of ["orbit_surprise_sessions",
      "orbit_favour_requests", "orbit_split_ledgers",
      "orbit_pact_sessions", "orbit_draw_sessions",
      "orbit_borrow_listings", "orbit_pool_sessions"])
    await f.query(
      `UPDATE ${table} SET terminal_at=$1`, [old]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.surpriseReaped, 1);
  assert.equal(counts.favourReaped, 1);
  assert.equal(counts.splitReaped, 1);
  assert.equal(counts.pactReaped, 1);
  assert.equal(counts.drawReaped, 1);
  assert.equal(counts.borrowReaped, 1);
  assert.equal(counts.poolReaped, 1);
});
