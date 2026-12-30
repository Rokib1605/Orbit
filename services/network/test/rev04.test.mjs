// REV-04 regression tests: A10 session-family cap, A12 audit
// trail (hashed IDs only), B-F6 scheduled reply validation at
// schedule time, B-F4 meetup idempotent create, B-F3 blocked
// heart hidden in shared group. Embedded PGlite unless
// ORBIT_TEST_DATABASE_URL is disposable PG.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const room = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, people[0].accountId]);
    for (const p of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, p.accountId]);
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  return { db, people, room, s, issue };
}

test("A10/A12 session families capped at 5 per device; audit hashed", async (t) => {
  const { db, people, s, issue } = await setup(t);
  const [a] = people;
  const tokens = [];
  for (let i = 0; i < 7; i++) tokens.push(await issue(a));
  // Oldest families ended; newest still resolves.
  await assert.rejects(s.devices(tokens[0]), (e) => e.code === "sign_in");
  await assert.rejects(s.devices(tokens[1]), (e) => e.code === "sign_in");
  assert.ok(Array.isArray(await s.devices(tokens[6])));
  const { rows } = await db.transaction((c) => c.query(
    "SELECT event,actor_hash,target_hash FROM orbit_security_audit ORDER BY at,id"));
  assert.equal(rows.filter((r) => r.event === "session_issued").length, 7);
  for (const r of rows) {
    assert.ok(!JSON.stringify(r).includes(a.accountId));
    assert.ok(!JSON.stringify(r).includes(a.deviceId));
    assert.match(r.actor_hash, /^[A-Za-z0-9_-]{43}$/);
  }
});

test("B-F6 scheduled reply target validated at schedule time", async (t) => {
  const { people, room, s, issue } = await setup(t);
  const ta = await issue(people[0]);
  await assert.rejects(s.scheduled.schedule(ta, {
    room, clientId: uuid(), envelope: env("later"), reply: uuid(),
    sendAt: new Date(Date.now() + 60_000).toISOString(),
  }), (e) => e.code === "bad_reply");
});

test("B-F4 meetup create idempotent on clientId", async (t) => {
  const { people, room, s, issue } = await setup(t);
  const ta = await issue(people[0]);
  const clientId = uuid();
  const data = { room, clientId, title: "Friday adda",
    startsAt: new Date(Date.now() + 86400_000).toISOString() };
  const first = await s.meetups.create(ta, data);
  const retry = await s.meetups.create(ta, data);
  assert.equal(retry.id, first.id);
  const listed = await s.meetups.list(ta, { room });
  assert.equal(listed.filter((m) => m.id === first.id).length, 1);
});

test("B-F3 blocked sender heart arrives as hidden stub", async (t) => {
  const { people, room, s, issue } = await setup(t);
  const [a, b] = people;
  const ta = await issue(a), tb = await issue(b);
  const sent = await s.delivery.send(tb,
    { room, rev: 1, clientId: uuid(), envelope: env("hi") });
  await s.delivery.heart(tb,
    { room, rev: 1, clientId: uuid(), target: sent.event.id, active: true });
  await s.relationships.block(ta, b.accountId);
  const page = await s.delivery.sync(ta, { room, after: 0 });
  const heart = page.events.find((e) => e.seq === sent.event.seq + 1);
  assert.equal(heart.kind, "hidden");
  assert.equal(heart.envelope, undefined);
  assert.ok(!page.receipts.some((r) => r.accountId === b.accountId));
});
