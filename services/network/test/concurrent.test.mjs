// Concurrent writes: 40 messages from 4 accounts sent in parallel;
// sequence numbers must be gapless and unique, no duplicates.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

test("40 messages from 4 accounts produce gapless unique sequence", async (t) => {
  const db = await testDatabase(t);
  const people = Array.from({ length: 4 }, () => ({ accountId: uuid(), deviceId: uuid() }));
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    for (let i = 0; i < people.length; i++) {
      for (let j = i + 1; j < people.length; j++) {
        const [x, y] = people[i].accountId < people[j].accountId
          ? [people[i], people[j]] : [people[j], people[i]];
        await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x.accountId, y.accountId]);
      }
    }
  });
  const s = sessions(db);
  const tokens = await Promise.all(people.map(async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access));
  const room = (await s.relationships.create(tokens[0], {
    room: uuid(), members: people.slice(1).map((p) => p.accountId),
  })).room;

  const sends = [];
  for (let i = 0; i < 40; i++) {
    sends.push(s.delivery.send(tokens[i % 4], {
      room, rev: 1, clientId: uuid(), envelope: env("msg-" + i),
    }));
  }
  const results = await Promise.all(sends);
  const seqs = results.map((r) => r.event.seq).sort((x, y) => x - y);
  assert.deepEqual(seqs, Array.from({ length: 40 }, (_, i) => i + 1));
  const page = await s.delivery.sync(tokens[0], { room, after: 0, limit: 100 });
  assert.equal(page.events.length, 40);
  assert.equal(page.next, 40);
});
