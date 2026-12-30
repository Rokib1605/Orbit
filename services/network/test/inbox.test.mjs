// CP03 multi-room inbox: summaries, unread, pagination, visibility.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

test("inbox across direct+groups: unread, last message, cursor pages", async (t) => {
  const db = await testDatabase(t);
  const people = Array.from({ length: 5 }, () => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b, c, d, e] = people;
  await db.transaction(async (conn) => {
    for (const p of people) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    for (const other of [b, c, d, e]) {
      const [x, y] = a.accountId < other.accountId ? [a, other] : [other, a];
      await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x.accountId, y.accountId]);
    }
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [ta, tb, tc] = await Promise.all([a, b, c].map(issue));

  const direct = (await s.relationships.create(ta, { room: uuid(), members: [b.accountId] })).room;
  const group = (await s.relationships.create(ta, { room: uuid(), members: [b.accountId, c.accountId] })).room;
  const quiet = (await s.relationships.create(ta, { room: uuid(), members: [d.accountId] })).room;

  await s.delivery.send(tb, { room: direct, rev: 1, clientId: uuid(), envelope: env("হ্যালো") });
  await s.delivery.send(tb, { room: direct, rev: 1, clientId: uuid(), envelope: env("second") });
  await s.delivery.send(tc, { room: group, rev: 1, clientId: uuid(), envelope: env("group hi 🎉") });
  await s.delivery.send(ta, { room: group, rev: 1, clientId: uuid(), envelope: env("mine") });

  const inbox = await s.inbox.summary(ta, { limit: 10 });
  assert.equal(inbox.rooms.length, 3);
  const byRoom = Object.fromEntries(inbox.rooms.map((r) => [r.room, r]));
  assert.equal(byRoom[direct].unread, 2);
  assert.equal(byRoom[group].unread, 1); // own message not unread
  assert.equal(byRoom[quiet].unread, 0);
  assert.equal(byRoom[quiet].lastMessage, null);
  assert.equal(byRoom[direct].lastMessage.envelope, env("second"));
  // Most recent activity first, quiet room last.
  assert.equal(inbox.rooms.at(-1).room, quiet);

  // Read receipt clears unread.
  await s.delivery.read(ta, { room: direct, rev: 1, through: 2 });
  const after = await s.inbox.summary(ta, {});
  assert.equal(after.rooms.find((r) => r.room === direct).unread, 0);

  // Cursor pagination walks all rooms exactly once.
  const seen = [];
  let cursor;
  do {
    const page = await s.inbox.summary(ta, { limit: 1, cursor });
    seen.push(...page.rooms.map((r) => r.room));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 3);

  // Deleted last message falls back; duplicate retry does not duplicate.
  const clientId = uuid();
  const sent = await s.delivery.send(tb, { room: direct, rev: 1, clientId, envelope: env("gone") });
  const dup = await s.delivery.send(tb, { room: direct, rev: 1, clientId, envelope: env("gone") });
  assert.equal(dup.duplicate, true);
  await s.delivery.delete(tb, { room: direct, rev: 1, clientId: uuid(), target: sent.event.id });
  const final = await s.inbox.summary(ta, {});
  const preview=final.rooms.find(r=>r.room===direct).lastMessage;
  assert.equal(preview.envelope,env("second"));
  await s.delivery.edit(tb,{room:direct,rev:1,clientId:uuid(),target:preview.id,envelope:env("second edited")});
  assert.equal((await s.inbox.summary(ta,{})).rooms.find(r=>r.room===direct).lastMessage.envelope,env("second edited"));

  // Exact sub-millisecond cursor ordering: two rooms with identical JS
  // Date milliseconds must both be returned regardless of UUID sort order.
  await db.transaction(c=>c.query(`UPDATE orbit_events SET created_at=
    CASE WHEN room_id=$1 THEN '2020-12-21T12:00:00.000999Z'::timestamptz
      ELSE '2020-12-21T12:00:00.000001Z'::timestamptz END WHERE kind='message'`,[direct]));
  const p1=await s.inbox.summary(ta,{limit:1});
  const p2=await s.inbox.summary(ta,{limit:1,cursor:p1.nextCursor});
  const p3=await s.inbox.summary(ta,{limit:1,cursor:p2.nextCursor});
  assert.deepEqual([p1,p2,p3].map(p=>p.rooms[0].room),[direct,group,quiet]);
  assert.equal(p3.nextCursor,null);
  await assert.rejects(s.inbox.summary(ta,{cursor:Buffer.from(JSON.stringify({at:null,room:"not-a-uuid"})).toString("base64url")}),e=>e.code==="invalid_request");
  await assert.rejects(s.inbox.summary(ta,{accountId:b.accountId}),e=>e.code==="invalid_request");
  // Blocking retires the direct room; shared group messages remain visible
  // by the existing group policy, including the consistent unread signal.
  await s.delivery.send(tb,{room:group,rev:1,clientId:uuid(),envelope:env("shared group")});
  await s.relationships.block(ta,b.accountId);
  const blocked=(await s.inbox.summary(ta,{})).rooms;
  assert(!blocked.some(r=>r.room===direct));
  assert.equal(blocked.find(r=>r.room===group).lastMessage.envelope,env("shared group"));
  assert.equal(blocked.find(r=>r.room===group).unread,2);

  // The private account cursor clears unread on all devices without
  // publishing new receipt progress while the preference is disabled.
  await s.delivery.read(ta,{room:group,rev:1,through:1});
  await s.chatControls.set(ta,{room:group,readReceipts:false});
  assert.equal((await s.delivery.read(ta,{room:group,rev:1,through:3})).through,3);
  const secondSession=await issue(a);
  assert.equal((await s.inbox.summary(secondSession,{})).rooms.find(r=>r.room===group).unread,0);
  assert(!(await s.delivery.sync(tb,{room:group})).receipts.some(r=>r.accountId===a.accountId));
  await s.chatControls.set(ta,{room:group,readReceipts:true});
  // B-F3: a blocked pair's receipts stay hidden in the shared
  // group even after receipts are re-enabled.
  assert(!(await s.delivery.sync(tb,{room:group})).receipts.some(r=>r.accountId===a.accountId));
  await s.relationships.unblock(ta,b.accountId);
  assert.equal((await s.delivery.sync(tb,{room:group})).receipts.find(r=>r.accountId===a.accountId).through,1);
  assert.equal((await s.inbox.summary(secondSession,{})).rooms.find(r=>r.room===group).unread,0);
});
