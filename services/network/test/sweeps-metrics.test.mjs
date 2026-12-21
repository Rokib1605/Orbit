// Regression: bounded RPC metrics cardinality + in-memory sweeps for
// expired presence, typing, availability and ended calls.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";

async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, people[0].accountId]);
    for (const p of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
    const [x, y] = people.map((p) => p.accountId).sort();
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x, y]);
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const tokens = await Promise.all(people.map(issue));
  return { db, people, group, s, tokens, issue,
    advance: (ms) => { now += ms; } };
}

test("metrics: unknown ops collapse into one fixed counter", async (t) => {
  const { s, tokens } = await setup(t);
  const handler = rpc(s);
  for (const op of ["evil_1", "evil_2", "x".repeat(200), 42, null])
    await handler(tokens[0], { version: 1, op, data: {} });
  const ok = await handler(tokens[0], { version: 1, op: "friends", data: {} });
  assert.equal(ok.status, 200);
  const bad = await handler(tokens[0],
    { version: 1, op: "accept", data: { code: "nope" } });
  assert.notEqual(bad.status, 200);
  const m = handler.metrics();
  assert.equal(m["unknown:unsupported_operation"], 5);
  assert.equal(m["friends:ok"], 1);
  assert.ok(Object.keys(m).every((k) =>
    !k.includes("evil") && k.length < 60), JSON.stringify(m));
});

test("sweeps remove expired presence, typing, availability, ended calls",
  async (t) => {
    const { people, group, s, tokens, advance } = await setup(t);
    const [a, b] = tokens;
    await s.presence.setPresence(a, { visible: true });
    await s.presence.setTyping(a, { room: group });
    await s.availability.set(a, { status: "busy", ttlMinutes: 5 });
    const call = await s.calls.invite(a, { callee: people[1].accountId });
    await s.calls.decline(b, { id: call.id });

    // Nothing expired yet (ended call retained for state reads).
    assert.equal(s.presence.sweep(), 0);
    assert.equal(s.availability.sweep(), 0);
    assert.equal(s.calls.sweep(), 0);

    advance(7000); // typing TTL 6 s
    assert.equal(s.presence.sweep(), 1); // typing only
    advance(40000); // presence TTL 45 s total passed
    assert.equal(s.presence.sweep(), 1); // presence
    assert.equal(s.presence.sweep(), 0); // idempotent

    advance(5 * 60000); // availability TTL passed; token now stale
    assert.equal(s.availability.sweep(), 1);
    // Ended call deleted after ring deadline + 300 s retention.
    advance(400000);
    assert.equal(s.calls.sweep(), 1);
    assert.equal(s.calls.sweep(), 0);
  });

test("worker tick runs sweeps and reports swept count", async (t) => {
  const { group, s, tokens, advance } = await setup(t);
  await s.presence.setTyping(tokens[0], { room: group });
  advance(7000);
  const result = await s.workers.runOnce({});
  assert.equal(result.swept, 1);
});
