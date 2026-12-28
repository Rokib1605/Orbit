// B6-B adversarial next: AB1-AB6 (see REPORT.md). Embedded
// PGlite/SQLite only; flags off, synthetic. No push/device/
// production claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { relationships, MAX_BLOCKS } from "../relationships.mjs";
import { delivery } from "../delivery.mjs";
import { polls } from "../polls.mjs";
import { store } from "../../identity/store.mjs";

const NOW = Date.now();
const code = (e) => e.code;

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid();
  const dA = uuid(), dB = uuid();
  const room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[A, dA], [B, dB]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev, id]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, A]);
    for (const id of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [A, B].sort());
  });
  const principals = { A: { accountId: A, deviceId: dA },
    B: { accountId: B, deviceId: dB } };
  return { db, A, B, dA, dB, room,
    resolve: async (_db, a) => principals[a] };
}

test("AB1 future-dated session is not immortal after clock correction",
  async (t) => {
    const { db, A, dA } = await fixture(t);
    let clockMs = NOW + 10 * 365 * 86400_000;
    const s = sessions(db, () => clockMs);
    const pair = await s.issue({ issuer: "test", subject: A, deviceId: dA });
    clockMs = NOW;
    // Pre-fix: scope resolved and rotate minted a fresh pair
    // against the +10y family deadline.
    await assert.rejects(s.scope(pair.access),
      (e) => code(e) === "sign_in");
    await assert.rejects(s.rotate(pair.refresh),
      (e) => code(e) === "sign_in");
    // Rotate ended the broken-clock family.
    const { rows } = await db.transaction((c) => c.query(
      "SELECT ended_at FROM orbit_sessions WHERE account_id=$1", [A]));
    assert.ok(rows[0].ended_at);
    // A normal session at the corrected clock still works,
    // including refresh after access expiry.
    const live = await s.issue({ issuer: "test", subject: A, deviceId: dA });
    assert.equal((await s.scope(live.access)).accountId, A);
    clockMs = NOW + 11 * 60_000;
    const rotated = await s.rotate(live.refresh);
    assert.ok(rotated.access);
    assert.equal((await s.scope(rotated.access)).accountId, A);
  });

test("AB2 blocks are capped; re-block idempotent, unblock frees",
  async (t) => {
    const { db, resolve } = await fixture(t);
    const rel = relationships(db, resolve, () => NOW);
    const targets = Array.from({ length: MAX_BLOCKS + 1 }, () => uuid());
    await db.transaction(async (c) => {
      for (const id of targets)
        await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
          [id, id]);
    });
    let last;
    for (const id of targets.slice(0, MAX_BLOCKS))
      last = await rel.block("A", id);
    assert.equal(last.blocked.length, MAX_BLOCKS);
    // Pre-fix: 501st/502nd blocks accepted, profile unbounded.
    await assert.rejects(rel.block("A", targets[MAX_BLOCKS]),
      (e) => code(e) === "rate_limited");
    // Re-blocking an already-blocked account needs no new slot.
    assert.equal((await rel.block("A", targets[0])).blocked.length,
      MAX_BLOCKS);
    await rel.unblock("A", targets[0]);
    assert.equal((await rel.block("A", targets[MAX_BLOCKS]))
      .blocked.length, MAX_BLOCKS);
  });

test("AB3 duplicate heart/unheart does not append new events",
  async (t) => {
    const { db, resolve, room } = await fixture(t);
    const d = delivery(db, resolve);
    const msg = await d.send("A",
      { room, rev: 1, clientId: uuid(), envelope: "aGVsbG8" });
    const target = msg.event.id;
    const h1 = await d.heart("B",
      { room, rev: 1, clientId: uuid(), target, active: true });
    // Pre-fix: each fresh clientId appended (seq 2,3,4...).
    const h2 = await d.heart("B",
      { room, rev: 1, clientId: uuid(), target, active: true });
    assert.equal(h2.duplicate, true);
    assert.equal(h2.event.seq, h1.event.seq);
    const u1 = await d.heart("B",
      { room, rev: 1, clientId: uuid(), target, active: false });
    assert.equal(u1.duplicate, false);
    assert.equal(u1.event.seq, h1.event.seq + 1);
    const u2 = await d.heart("B",
      { room, rev: 1, clientId: uuid(), target, active: false });
    assert.equal(u2.duplicate, true);
    assert.equal(u2.event.seq, u1.event.seq);
    // Toggling back on appends exactly one new event.
    const h3 = await d.heart("B",
      { room, rev: 1, clientId: uuid(), target, active: true });
    assert.equal(h3.duplicate, false);
    assert.equal(h3.event.seq, u1.event.seq + 1);
    void db;
  });

test("AB4 devices list bounds revoked history, keeps active",
  async (t) => {
    const { db, A, dA } = await fixture(t);
    await db.transaction(async (c) => {
      for (let i = 0; i < 120; i++)
        await c.query(
          `INSERT INTO orbit_devices(id,account_id,revoked_at)
           VALUES($1,$2,now())`, [uuid(), A]);
    });
    const s = sessions(db, () => NOW);
    const pair = await s.issue({ issuer: "test", subject: A, deviceId: dA });
    const list = await s.devices(pair.access);
    // Pre-fix: 121 rows (every revoked device + thumbprint).
    assert.equal(list.length, 51); // 1 active + 50 recent revoked
    assert.equal(list.filter((d) => !d.revokedAt).length, 1);
    assert.equal(list.find((d) => d.current)?.id, dA);
  });

test("AB5 identity store bounds shapes and counter regression", () => {
  const st = store(":memory:", () => NOW);
  try {
    // Pre-fix: 100k alias stored; null issuer silently
    // swallowed by INSERT OR IGNORE (returned undefined).
    assert.throws(() => st.account("iss", "s1", "x".repeat(100000)),
      (e) => e.status === 400);
    assert.throws(() => st.account(null, "s1", "One"),
      (e) => e.status === 400);
    const u = st.account("iss", "s1", "One");
    assert.throws(() => st.register(u.id,
      { id: "c1", publicKey: Buffer.alloc(100000), counter: 0 }, "phone"),
      (e) => e.status === 400);
    assert.throws(() => st.register(u.id,
      { id: "c1", publicKey: Buffer.from([1]), counter: -5 }, "phone"),
      (e) => e.status === 400);
    assert.throws(() => st.register(u.id,
      { id: "c1", publicKey: Buffer.from([1]), counter: 0 },
      "y".repeat(100000)), (e) => e.status === 400);
    const reg = st.register(u.id,
      { id: "c1", publicKey: Buffer.from([1, 2, 3]), counter: 5 },
      "phone");
    assert.ok(reg.tokens.access);
    // Pre-fix: counter regression accepted (clone signal lost).
    assert.throws(() => st.authenticate(u.id, "c1", 5, 5),
      (e) => e.status === 400);
    assert.throws(() => st.authenticate(u.id, "c1", 5, 3),
      (e) => e.status === 400);
    assert.ok(st.authenticate(u.id, "c1", 5, 6).access);
    // Always-zero authenticators remain allowed.
    const u2 = st.account("iss", "s2", "Two");
    st.register(u2.id,
      { id: "c2", publicKey: Buffer.from([1]), counter: 0 }, "phone");
    assert.ok(st.authenticate(u2.id, "c2", 0, 0).access);
  } finally { st.close(); }
});

test("AB6 polls fail closed under a NaN clock", async (t) => {
  const { db, resolve, room } = await fixture(t);
  const p = polls(db, resolve, () => NOW);
  const pollId = uuid();
  await p.create("A", { poll: pollId, room, rev: 1, question: "Q?",
    options: ["x", "y"], closesAt: NOW + 60000 });
  await db.transaction((c) => c.query(
    "UPDATE orbit_polls SET closes_at=$2 WHERE id=$1",
    [pollId, new Date(NOW - 1000)]));
  const pNaN = polls(db, resolve, () => NaN);
  // Pre-fix: expired poll read closed:false and accepted votes.
  await assert.rejects(pNaN.get("A", { poll: pollId }),
    (e) => code(e) === "unavailable");
  await assert.rejects(pNaN.vote("B", { poll: pollId, option: 1 }),
    (e) => code(e) === "unavailable");
  await assert.rejects(pNaN.close("A", { poll: pollId }),
    (e) => code(e) === "unavailable");
  await assert.rejects(pNaN.create("A", { poll: uuid(), room, rev: 1,
    question: "Q2?", options: ["x", "y"] }),
    (e) => code(e) === "unavailable");
  // Finite clock: expired poll is closed and unvotable as before.
  assert.equal((await p.get("A", { poll: pollId })).closed, true);
  await assert.rejects(p.vote("B", { poll: pollId, option: 1 }),
    (e) => code(e) === "unavailable");
});
