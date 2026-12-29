// B60-A adversarial: F43/F39/F45/F50/F53/F54/F49
// (B59-B residuals) + provider notification shapes.
// Embedded PGlite only; flags OFF in rpc, 0/56, all
// text server-readable plaintext synthetic.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { surpriseRoomService } from "../surprise-room.mjs";
import { favourLoopService } from "../favour-loop.mjs";
import { splitSettleService } from "../split-settle.mjs";
import { promisePactService } from "../promise-pact.mjs";
import { fairDrawService } from "../fair-draw.mjs";
import { borrowBoardService } from "../borrow-board.mjs";
import { momentPoolService } from "../moment-pool.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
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
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, issue, a, b, c, d, e, g, A, B, C, D, E, G,
    room, room2, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("BA60-1 join duplicate must not swallow spent clientId / changed pledge (F50/F53/F49)", async (t) => {
  const f = await fixture(t);
  const cases = [
    [f.s.promisePact,
      { label: "pact", budgetMinutes: 100, ttlSeconds: 3600 },
      { pledgeMinutes: 10 }],
    [f.s.fairDraw,
      { label: "draw", commitment: sha256("ba60-secret-1"),
        ttlSeconds: 3600 }, {}],
    [f.s.momentPool,
      { label: "pool", windowSeconds: 600, ttlSeconds: 3600 },
      {}],
  ];
  for (const [svc, openExtra, joinExtra] of cases) {
    // Spent in a live session in another room (terminal
    // sessions delete participants, freeing the id).
    const one = await svc.open(f.A,
      { room: f.room2, clientId: uuid(), ...openExtra });
    const spent = uuid();
    await svc.join(f.B, { room: f.room2, session: one.id,
      clientId: spent, ...joinExtra });
    const two = await svc.open(f.A,
      { room: f.room, clientId: uuid(), ...openExtra });
    const own = uuid();
    await svc.join(f.B, { room: f.room, session: two.id,
      clientId: own, ...joinExtra });
    assert.equal((await svc.join(f.B,
      { room: f.room, session: two.id, clientId: own,
        ...joinExtra })).duplicate, true);
    assert.equal((await svc.join(f.B,
      { room: f.room, session: two.id, clientId: uuid(),
        ...joinExtra })).duplicate, true);
    // Spent on the other live session: not a duplicate.
    await assert.rejects(svc.join(f.B,
      { room: f.room, session: two.id, clientId: spent,
        ...joinExtra }), code("id_conflict"));
    await svc.end(f.A, { room: f.room, session: two.id });
    await svc.end(f.A, { room: f.room2, session: one.id });
  }
  // F50: a changed pledge is not silently ignored.
  const pa = f.s.promisePact;
  const made = await pa.open(f.A, { room: f.room,
    clientId: uuid(), label: "p2", budgetMinutes: 100,
    ttlSeconds: 3600 });
  await pa.join(f.B, { room: f.room, session: made.id,
    clientId: uuid(), pledgeMinutes: 10 });
  await assert.rejects(pa.join(f.B, { room: f.room,
    session: made.id, clientId: uuid(), pledgeMinutes: 99 }),
    code("id_conflict"));
  assert.equal((await pa.state(f.B,
    { room: f.room, session: made.id })).ownPledgeMinutes, 10);
});

test("BA60-2 expired pre-settled before open caps / on refused open (all seven)", async (t) => {
  const f = await fixture(t);
  // Session features: foreign refused open neither
  // settles nor oracles; host's refused (id_conflict)
  // replay settles the expired session + label.
  const sessionCases = [
    [f.s.surpriseRoom, "orbit_surprise_sessions",
      { label: "s1", ttlSeconds: 300 }, { label: "s2" }],
    [f.s.promisePact, "orbit_pact_sessions",
      { label: "p1", budgetMinutes: 10, ttlSeconds: 300 },
      { label: "p2" }],
    [f.s.fairDraw, "orbit_draw_sessions",
      { label: "d1", commitment: sha256("ba60-secret-2"),
        ttlSeconds: 300 }, { label: "d2" }],
    [f.s.momentPool, "orbit_pool_sessions",
      { label: "m1", windowSeconds: 300, ttlSeconds: 300 },
      { label: "m2" }],
  ];
  for (const [svc, table, extra, changed] of sessionCases) {
    f.setNow(NOW);
    const open = { room: f.room, clientId: uuid(), ...extra };
    const made = await svc.open(f.A, open);
    f.setNow(NOW + 301_000);
    await assert.rejects(svc.open(f.E,
      { ...open, clientId: uuid() }), code("unavailable"));
    let row = (await f.query(
      `SELECT state, label FROM ${table} WHERE id=$1`,
      [made.id]))[0];
    assert.equal(row.state, "open", table); // foreign untouched
    await assert.rejects(svc.open(f.A, { ...open, ...changed }),
      code("id_conflict"));
    row = (await f.query(
      `SELECT state, label FROM ${table} WHERE id=$1`,
      [made.id]))[0];
    assert.equal(row.state, "expired", table);
    assert.equal(row.label, null, table);
  }
  // Cap features: 10 expired own rows must not count
  // toward the cap nor retain their text.
  f.setNow(NOW);
  const capCases = [
    [f.s.favourLoop, "offer", "orbit_favour_requests",
      "label", () => ({ label: "fav", ttlSeconds: 300 })],
    [f.s.splitSettle, "open", "orbit_split_ledgers",
      "label", () => ({ label: "split", currency: "BDT",
        totalMinor: 100, ttlSeconds: 300 })],
    [f.s.borrowBoard, "post", "orbit_borrow_listings",
      "item", () => ({ item: "thing", remindersOptIn: false,
        ttlSeconds: 300 })],
  ];
  for (const [svc, op, table, textCol, extra] of capCases) {
    for (let i = 0; i < 10; i++)
      await svc[op](f.A,
        { room: f.room, clientId: uuid(), ...extra() });
    f.setNow(NOW + 301_000);
    const made = await svc[op](f.A,
      { room: f.room, clientId: uuid(), ...extra() });
    assert.equal(made.duplicate, false, table);
    const rows = await f.query(
      `SELECT state, ${textCol} AS txt FROM ${table}
       WHERE room_id=$1 AND id<>$2`, [f.room, made.id]);
    assert.equal(rows.length, 10, table);
    for (const row of rows) {
      assert.equal(row.state, "expired", table);
      assert.equal(row.txt, null, table);
    }
    f.setNow(NOW);
    await f.query(`DELETE FROM ${table} WHERE room_id=$1`,
      [f.room]);
  }
});

test("BA60-3 direct-construction wiring pinned (all seven)", async () => {
  const room = uuid(), clientId = uuid();
  const cases = [
    [surpriseRoomService, "open",
      { room, clientId, label: "x", ttlSeconds: 300 }],
    [favourLoopService, "offer",
      { room, clientId, label: "x", ttlSeconds: 300 }],
    [splitSettleService, "open",
      { room, clientId, label: "x", currency: "BDT",
        totalMinor: 1, ttlSeconds: 300 }],
    [promisePactService, "open",
      { room, clientId, label: "x", budgetMinutes: 1,
        ttlSeconds: 300 }],
    [fairDrawService, "open",
      { room, clientId, label: "x",
        commitment: sha256("ba60-secret-3"), ttlSeconds: 300 }],
    [borrowBoardService, "post",
      { room, clientId, item: "x", remindersOptIn: false,
        ttlSeconds: 300 }],
    [momentPoolService, "open",
      { room, clientId, label: "x", windowSeconds: 300,
        ttlSeconds: 300 }],
  ];
  for (const [make, op, data] of cases) {
    const good = async () => {
      throw Object.assign(new Error("GOOD"), { code: "good" });
    };
    const evil = async () => {
      throw Object.assign(new Error("EVIL"), { code: "evil" });
    };
    const database = { transaction: good };
    const svc = make(database, async () => ({}));
    database.transaction = evil; // swap after wiring
    await assert.rejects(svc[op]("access", data), code("good"));
    await assert.rejects(make(null, null)[op]("access", data),
      code("unavailable"));
    await assert.rejects(
      make({ transaction: good }, null)[op]("access", data),
      code("sign_in"));
    const throwing = {};
    Object.defineProperty(throwing, "transaction", {
      get() { throw new Error("boom"); } });
    await assert.rejects(
      make(throwing, async () => ({}))[op]("access", data),
      code("unavailable"));
    // Array-laundered wiring is shapeless, not a database.
    const arr = [];
    arr.transaction = good;
    await assert.rejects(
      make(arr, async () => ({}))[op]("access", data),
      code("unavailable"));
  }
});

test("BA60-4 surprise invite left/cross-session; reveal needs live membership (F43/F53/F45)", async (t) => {
  const f = await fixture(t);
  const su = f.s.surpriseRoom;
  const made = await su.open(f.A, { room: f.room,
    clientId: uuid(), label: "surprise", ttlSeconds: 3600 });
  const inv = { room: f.room, session: made.id,
    clientId: uuid(), invitee: f.b };
  await su.invite(f.A, inv);
  await su.respond(f.B, { room: f.room, session: made.id,
    accept: true });
  await su.leave(f.B, { room: f.room, session: made.id });
  // Replay of the spent invite must not report duplicate
  // success while the invitee has left; a fresh invite
  // re-invites (state invited, can respond again).
  await assert.rejects(su.invite(f.A, inv), code("id_conflict"));
  assert.equal((await su.invite(f.A,
    { ...inv, clientId: uuid() })).duplicate, false);
  assert.equal((await su.state(f.B,
    { room: f.room, session: made.id })).ownState, "invited");
  await su.respond(f.B, { room: f.room, session: made.id,
    accept: true });
  // Host removed from the room cannot reveal identities.
  await f.query(
    "UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
    [f.room, f.a]);
  await assert.rejects(su.reveal(f.A,
    { room: f.room, session: made.id }), code("unavailable"));
  await f.query(
    "UPDATE orbit_members SET active=true WHERE room_id=$1 AND account_id=$2",
    [f.room, f.a]);
  assert.equal((await su.reveal(f.A,
    { room: f.room, session: made.id })).revealed, true);
  await su.end(f.A, { room: f.room, session: made.id });
  // Same invitee + clientId in another room's live
  // session is a pinned id_conflict, never a raw
  // unique-violation crash (unique key is invitee+client,
  // prior lookup was session+client).
  const made2 = await su.open(f.A, { room: f.room,
    clientId: uuid(), label: "again", ttlSeconds: 3600 });
  const inv2 = { room: f.room, session: made2.id,
    clientId: uuid(), invitee: f.b };
  await su.invite(f.A, inv2);
  const made3 = await su.open(f.A, { room: f.room2,
    clientId: uuid(), label: "third", ttlSeconds: 3600 });
  await assert.rejects(su.invite(f.A,
    { room: f.room2, session: made3.id,
      clientId: inv2.clientId, invitee: f.b }),
    code("id_conflict"));
  await su.end(f.A, { room: f.room, session: made2.id });
  await su.end(f.A, { room: f.room2, session: made3.id });

  // F53: removed host cannot reroll or reveal the winner.
  const dr = f.s.fairDraw;
  const secret = "ba60-draw-secret";
  const draw = await dr.open(f.A, { room: f.room,
    clientId: uuid(), label: "draw",
    commitment: sha256(secret), ttlSeconds: 3600 });
  await dr.join(f.B, { room: f.room, session: draw.id,
    clientId: uuid() });
  await dr.join(f.C, { room: f.room, session: draw.id,
    clientId: uuid() });
  await f.query(
    "UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
    [f.room, f.a]);
  await assert.rejects(dr.reroll(f.A, { room: f.room,
    session: draw.id, commitment: sha256("other-secret") }),
    code("unavailable"));
  await assert.rejects(dr.reveal(f.A, { room: f.room,
    session: draw.id, secret }), code("unavailable"));
  await f.query(
    "UPDATE orbit_members SET active=true WHERE room_id=$1 AND account_id=$2",
    [f.room, f.a]);
  assert.equal((await dr.reveal(f.A, { room: f.room,
    session: draw.id, secret })).state, "revealed");
  // Wrong-secret replay after reveal is not a duplicate.
  await assert.rejects(dr.reveal(f.A, { room: f.room,
    session: draw.id, secret: "wrong-secret" }),
    code("invalid_request"));
  await dr.end(f.A, { room: f.room, session: draw.id });
});

test("BA60-5 release/withdraw replay tombstones; pool terminal deletes consent (F39/F54/F49)", async (t) => {
  const f = await fixture(t);
  // F39: released claim replay must not resurrect it.
  const fa = f.s.favourLoop;
  const fav = await fa.offer(f.A, { room: f.room,
    clientId: uuid(), label: "help", ttlSeconds: 3600 });
  const claim = { room: f.room, favour: fav.id,
    clientId: uuid() };
  await fa.claim(f.B, claim);
  assert.equal((await fa.cancel(f.B,
    { room: f.room, favour: fav.id })).released, true);
  await assert.rejects(fa.claim(f.B, claim), code("id_conflict"));
  assert.equal((await fa.claim(f.B,
    { ...claim, clientId: uuid() })).claimed, true);
  await fa.done(f.B, { room: f.room, favour: fav.id });
  // Terminal claim replay is not claimed success.
  const fav2 = await fa.offer(f.A, { room: f.room,
    clientId: uuid(), label: "help2", ttlSeconds: 3600 });
  const claim2 = { room: f.room, favour: fav2.id,
    clientId: uuid() };
  await fa.claim(f.B, claim2);
  await fa.cancel(f.A, { room: f.room, favour: fav2.id });
  await assert.rejects(fa.claim(f.B, claim2), code("id_conflict"));

  // F54: released borrow claim likewise.
  const bo = f.s.borrowBoard;
  const lst = await bo.post(f.A, { room: f.room,
    clientId: uuid(), item: "book", remindersOptIn: false,
    ttlSeconds: 3600 });
  const bclaim = { room: f.room, listing: lst.id,
    clientId: uuid() };
  await bo.claim(f.B, bclaim);
  assert.equal((await bo.withdraw(f.B,
    { room: f.room, listing: lst.id })).released, true);
  await assert.rejects(bo.claim(f.B, bclaim), code("id_conflict"));
  assert.equal((await bo.claim(f.B,
    { ...bclaim, clientId: uuid() })).claimed, true);

  // F49: withdrawn submission replay must not resurrect
  // the ref after re-consent; fresh submit works.
  const po = f.s.momentPool;
  const pool = await po.open(f.A, { room: f.room,
    clientId: uuid(), label: "pool", windowSeconds: 600,
    ttlSeconds: 3600 });
  await po.join(f.B, { room: f.room, session: pool.id,
    clientId: uuid() });
  await po.consent(f.B, { room: f.room, session: pool.id,
    consent: true });
  const sub = { room: f.room, session: pool.id,
    clientId: uuid(), momentRef: "sha256:abcdef0123456789" };
  await po.submit(f.B, sub);
  await po.withdraw(f.B, { room: f.room, session: pool.id });
  await po.consent(f.B, { room: f.room, session: pool.id,
    consent: true });
  await assert.rejects(po.submit(f.B, sub), code("id_conflict"));
  assert.equal((await po.state(f.B,
    { room: f.room, session: pool.id })).ownRef, null);
  assert.equal((await po.submit(f.B,
    { ...sub, clientId: uuid() })).duplicate, false);
  // End deletes participants + consent (pact/draw parity),
  // not just submissions.
  await po.end(f.A, { room: f.room, session: pool.id });
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_pool_participants WHERE session_id=$1",
    [pool.id]))[0].n, 0);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_pool_submissions WHERE session_id=$1",
    [pool.id]))[0].n, 0);
  // Cleanup expiry likewise.
  const pool2 = await po.open(f.A, { room: f.room,
    clientId: uuid(), label: "pool2", windowSeconds: 300,
    ttlSeconds: 300 });
  await po.join(f.B, { room: f.room, session: pool2.id,
    clientId: uuid() });
  await po.consent(f.B, { room: f.room, session: pool2.id,
    consent: true });
  f.setNow(NOW + 301_000);
  await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_pool_participants WHERE session_id=$1",
    [pool2.id]))[0].n, 0);
});

test("BA60-6 provider notification array shapes fail closed", async () => {
  const target = { deviceId: "dev1", provider: "fcm" };
  const goodProvider = { send: async () => ({ ok: true }) };
  const goodTokens = { targets: async () => [target] };
  // Array provider / pushTokens / database carrying the
  // methods is shapeless wiring, not a provider.
  const arrProvider = [];
  arrProvider.send = async () => ({ ok: true });
  assert.throws(() => notificationDispatcher(
    { provider: arrProvider, pushTokens: goodTokens }),
    code("invalid_request"));
  const arrTokens = [];
  arrTokens.targets = async () => [target];
  assert.throws(() => notificationDispatcher(
    { provider: goodProvider, pushTokens: arrTokens }),
    code("invalid_request"));
  const arrDb = [];
  arrDb.transaction = async () => ({ rows: [] });
  assert.throws(() => notificationDispatcher(
    { provider: goodProvider, pushTokens: goodTokens,
      database: arrDb }), code("invalid_request"));
  // Array target entry carrying deviceId/provider is
  // dropped (no send), not dispatched to.
  let sends = 0;
  const arrTarget = [];
  arrTarget.deviceId = "dev1";
  arrTarget.provider = "fcm";
  const d1 = notificationDispatcher({
    provider: { send: async () => { sends++; return { ok: true }; } },
    pushTokens: { targets: async () => [arrTarget] } });
  const r1 = await d1.dispatch("acct", "k1", "message");
  assert.equal(r1.sent, 0);
  assert.equal(sends, 0);
  // Array provider result carrying ok is not a send:
  // it takes the transient-failure retry path.
  const arrResult = [];
  arrResult.ok = true;
  const d2 = notificationDispatcher({
    provider: { send: async () => arrResult },
    pushTokens: goodTokens });
  const r2 = await d2.dispatch("acct", "k2", "message");
  assert.equal(r2.sent, 0);
  assert.equal(d2.pendingRetries(), 1);
});
