// MB03 rate limits, MB05 quiet-hours/worker health, MB07 poll-to-meetup,
// MB08 TURN credentials. Synthetic only.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { deferForQuietHours, dhakaLabel } from "../reminders.mjs";
import { turnCredentials, verifyTurnCredential } from "../turn.mjs";

test("MB03 rpc rate limit: typing_set capped per session", async () => {
  // B3: authenticated identity bucket (unauthenticated garbage
  // shares one high-ceiling bucket and is not per-session capped).
  const stub = { presence: { setTyping: async () => ({}) },
    scope: async () => ({ accountId: "acct", deviceId: "dev" }) };
  const handler = rpc(stub);
  const access = "a".repeat(43);
  let limited = 0;
  for (let i = 0; i < 35; i++) {
    const r = await handler(access,
      { version: 1, op: "typing_set", data: { room: uuid() } });
    if (r.body.error?.code === "rate_limited") limited++;
  }
  assert.equal(limited, 5); // 30/min allowed
  assert.equal(handler.metrics()["typing_set:rate_limited"], 5);
});

test("MB05 quiet hours deferral in Asia/Dhaka", () => {
  // 2026-12-22 23:30 Dhaka = 17:30 UTC. Quiet 23:00-07:00.
  const at = Date.UTC(2026, 11, 22, 17, 30);
  assert.match(dhakaLabel(at), /11:30/);
  const starts = at + 12 * 3600_000;
  const deferred = deferForQuietHours(at, starts, 23 * 60, 7 * 60);
  assert.equal(deferred, at + 7.5 * 3600_000); // 07:00 Dhaka
  // Would pass meetup start: keep original.
  assert.equal(deferForQuietHours(at, at + 3600_000, 23 * 60, 7 * 60), at);
  // Outside quiet hours: unchanged.
  const noon = Date.UTC(2026, 11, 22, 6, 0); // 12:00 Dhaka
  assert.equal(deferForQuietHours(noon, starts, 23 * 60, 7 * 60), noon);
});

test("MB08 TURN credentials expire and verify", () => {
  const now = Date.UTC(2026, 11, 22);
  const { iceServers, expiresAt } = turnCredentials({
    urls: ["turn:turn.example.invalid:3478"], secret: "s".repeat(32),
    accountId: uuid(), ttlSeconds: 600, now });
  const { username, credential } = iceServers[0];
  assert.equal(+expiresAt, now + 600_000);
  assert.ok(verifyTurnCredential({ secret: "s".repeat(32), username,
    credential, now: now + 1000 }));
  assert.ok(!verifyTurnCredential({ secret: "s".repeat(32), username,
    credential, now: now + 601_000 }));
  assert.ok(!verifyTurnCredential({ secret: "x".repeat(32), username,
    credential, now }));
  assert.throws(() => turnCredentials({ urls: ["http://x"],
    secret: "s".repeat(32), accountId: "a" }));
});

test("MB07 poll-to-meetup + MB05 worker health", async (t) => {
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
  const [a, b] = await Promise.all(people.map(issue));
  const poll = await s.polls.create(a, { poll: uuid(), room, rev: 1,
    question: "কোথায়?", options: ["Lake", "Campus"] });
  await s.polls.vote(a, { poll: poll.id, option: 0 });
  await s.polls.vote(b, { poll: poll.id, option: 0 });
  const startsAt = Date.now() + 86400_000;
  await assert.rejects(s.polls.convert(a,
    { poll: poll.id, option: 0, startsAt }),
    (e) => e.code === "unavailable"); // not closed yet
  await s.polls.close(a, { poll: poll.id });
  await assert.rejects(s.polls.convert(a,
    { poll: poll.id, option: 1, startsAt }),
    (e) => e.code === "unavailable"); // losing option
  const meetup = await s.polls.convert(a, { poll: poll.id, option: 0, startsAt });
  assert.equal(meetup.duplicate, false);
  const again = await s.polls.convert(a, { poll: poll.id, option: 0, startsAt });
  assert.equal(again.duplicate, true);
  assert.equal(again.id, meetup.id);
  const health = await s.workers.health();
  assert.equal(health.scheduledPending, 0);
  assert.equal(health.remindersPending, 0);
});
