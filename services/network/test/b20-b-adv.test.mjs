// B20-B adversarial next: AP1-AP6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { relationships } from "../relationships.mjs";
import { polls } from "../polls.mjs";
import { callService } from "../calls.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { presence, presenceService } from "../presence.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), C = uuid();
  const dA = uuid(), dB = uuid(), dC = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB], [C, dC]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, A]);
    for (const a of [A, B, C])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, a]);
    for (const [x, y] of [[A, B], [A, C], [B, C]])
      await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        [x, y].sort());
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA }
    : access === "B" ? { accountId: B, deviceId: dB }
    : { accountId: C, deviceId: dC };
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, C, dA, dB, dC, room, resolve, q };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

test("AP1 transferOwner exact retry returns the stored owner", async (t) => {
  const { db, A, B, room, resolve } = await fixture(t);
  const r = relationships(db, resolve);
  const data = { room, member: B, rev: 5 };
  const moved = await r.transferOwner("A", data);
  assert.equal(moved.owner, B);
  assert.equal(moved.rev, 6);
  // Pre-fix: the exact lost-response retry failed unavailable
  // (caller is no longer owner, rev has moved), indistinguishable
  // from a refused transfer -- the AI5/AM4 desired-state mirror.
  const retry = await r.transferOwner("A", data);
  assert.equal(retry.owner, B);
  assert.equal(retry.rev, 6); // no second bump
  // A future/bogus rev is a protocol error, not a retry.
  await rejects(r.transferOwner("A", { room, member: B, rev: 99 }),
    "roster_changed");
  // Transferring to oneself still fails, even for the owner.
  await rejects(r.transferOwner("B", { room, member: B, rev: 6 }),
    "unavailable");
  assert.equal(A.length, 36);
});

test("AP2 poll convert exact retry survives roster move and minimization",
  async (t) => {
    const { db, room, resolve, q } = await fixture(t);
    const T = Date.now();
    const p = polls(db, resolve, () => T);
    const poll = uuid();
    await p.create("A", { poll, room, rev: 5, question: "when?",
      options: ["sat", "sun"] });
    await p.vote("A", { poll, option: 0 });
    await p.close("A", { poll });
    const data = { poll, option: 0, startsAt: T + 3600000 };
    const meetup = await p.convert("A", data);
    assert.equal(meetup.duplicate, false);
    // Roster moves (poll retires) and retention minimizes the
    // poll text; the conversion itself is already stored.
    await q("UPDATE orbit_rooms SET revision=6 WHERE id=$1", [room]);
    await q("UPDATE orbit_polls SET question=NULL,options=NULL WHERE id=$1",
      [poll]);
    // Pre-fix: exact retry failed unavailable at withPoll's
    // revision check (and would fail on options=NULL next),
    // although the meetup exists -- the AM4/AM5 mirror.
    const retry = await p.convert("A", data);
    assert.equal(retry.id, meetup.id);
    assert.equal(retry.duplicate, true);
    // Conflicting reuse by the creator still conflicts; a
    // non-creator cannot replay a retired conversion.
    await rejects(p.convert("A", { ...data, option: 1 }), "id_conflict");
    await rejects(p.convert("B", data), "unavailable");
  });

test("AP3 call signalPoll does not hand out the internal signal queue",
  async (t) => {
    const { db, A, B, C, resolve } = await fixture(t);
    const calls = callService(db, resolve);
    const invited = await calls.invite("A", { callee: B });
    await calls.accept("B", { id: invited.id });
    const payload = Buffer.from("synthetic-sdp").toString("base64url");
    const sent = await calls.signal("A",
      { id: invited.id, kind: "offer", payload });
    const page = await calls.signalPoll("B", { id: invited.id, after: 0 });
    assert.equal(page.signals.length, 1);
    assert.equal(page.signals[0].payload, payload);
    // Mutating the returned page must not reach the stored queue:
    // pre-fix the entries were the internal objects, so this
    // rewrote the SDP, its seq (cursor) and its sender in place.
    page.signals[0].payload = "AAAA";
    page.signals[0].seq = 999;
    page.signals[0].from = C;
    const again = await calls.signalPoll("B", { id: invited.id, after: 0 });
    assert.equal(again.signals[0].payload, payload);
    assert.equal(again.signals[0].seq, sent.seq);
    assert.equal(again.signals[0].from, A);
    assert.equal(again.next, sent.seq);
  });

test("AP4 provider-expired push token is pruned from the registry",
  async (t) => {
    const { db, A, resolve } = await fixture(t);
    const pt = pushTokens(db, resolve);
    await pt.register("A",
      { provider: "fcm", token: "synthetic-token-123456" });
    assert.equal((await pt.targets(A)).length, 1);
    const provider = { synthetic: true,
      async send() { return { expired: true }; } };
    const dispatcher = notificationDispatcher(
      { database: db, pushTokens: pt, provider });
    const result = await dispatcher.dispatch(A, "event-1", "message");
    assert.equal(result.expired, 1);
    assert.equal(result.sent, 0);
    // Pre-fix: the expired row stayed registered, so every later
    // dispatch re-tried the dead token until 90-day cleanup.
    assert.deepEqual(await pt.targets(A), []);
    // A fresh registration after the prune is a live target again.
    await pt.register("A",
      { provider: "fcm", token: "synthetic-token-654321" });
    assert.equal((await pt.targets(A)).length, 1);
  });

test("AP5 a NaN clock does not delete live presence/typing signals",
  async (t) => {
    // Pure factory arm.
    const pure = presence();
    pure.setVisible("a", true, 1000);
    pure.setTyping("r", "a", 1000);
    assert.deepEqual(pure.typingIn("r", NaN), []);
    pure.heartbeat("a", NaN);
    // Pre-fix: typingIn/heartbeat under NaN deleted the entries
    // (stampLive false read as expired), so a broken-clock read
    // destroyed signals that were still inside their TTL.
    assert.deepEqual(pure.typingIn("r", 2000), ["a"]);
    assert.equal(pure.isOnline("a", 2000), true);

    // Service arm: roomState/sweep under NaN fail closed and
    // keep the signals; they read back once the clock recovers.
    const { db, room, resolve } = await fixture(t);
    let T = Date.now();
    const svc = presenceService(db, resolve, () => T);
    await svc.setPresence("A", { visible: true });
    await svc.setTyping("A", { room });
    T = NaN;
    await rejects(svc.roomState("B", { room }), "unavailable");
    assert.equal(svc.sweep(), 0);
    T = Date.now();
    const state = await svc.roomState("B", { room });
    assert.equal(state.typing.length, 1);
    assert.equal(state.online.length, 1);
  });

test("AP6 room create exact retry survives a revision move", async (t) => {
  const { db, A, B, C, resolve } = await fixture(t);
  const r = relationships(db, resolve);
  const room2 = uuid();
  const data = { room: room2, members: [B, C] };
  const created = await r.create("A", data);
  assert.equal(created.rev, 1);
  assert.equal(created.owner, A);
  // Ownership round-trips A -> B -> A: revision moves twice,
  // owner and roster end exactly as created.
  const moved = await r.transferOwner("A",
    { room: room2, member: B, rev: 1 });
  await r.transferOwner("B", { room: room2, member: A, rev: moved.rev });
  // Pre-fix: the exact lost-response create retry failed
  // room_conflict on the rev===1 pin, although the room exists
  // with the same owner and roster (the AI4 createGroup mirror).
  const retry = await r.create("A", data);
  assert.equal(retry.room, room2);
  assert.equal(retry.owner, A);
  assert.equal(retry.rev, 3);
  assert.deepEqual(retry.members, [A, B, C].sort());
  // A different roster under the same room id still conflicts.
  await rejects(r.create("A", { room: room2, members: [B] }),
    "room_conflict");
});
