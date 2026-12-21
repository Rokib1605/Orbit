// B05 polls: vote change, close idempotent, non-member rejected.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {testDatabase} from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("poll lifecycle", async (t) => {
  const db = await testDatabase(t);
  const people = [0, 1, 2, 3, 4].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const room = uuid(), direct = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, people[0].accountId]);
    for (const p of people.slice(0, 4)) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",[direct,people[0].accountId]);
    for(const p of people.slice(0,2)) await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",[direct,p.accountId]);
  });
  let now=Date.now();
  const s = sessions(db,()=>now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [a, b, c, , outsider] = await Promise.all(people.map(issue));

  const input = {
    poll: uuid(), room, rev:1,
    question: "শুক্রবার কোথায় যাবো?",
    options: ["Chikli Lake", "Campus adda"],
  };
  await assert.rejects(s.polls.create(a,{...input,room:direct}),e=>e.code==="unavailable");
  const poll = await s.polls.create(a,input);
  assert.equal((await s.polls.create(a,input)).id,poll.id);
  await assert.rejects(s.polls.create(a,{...input,question:"different"}),e=>e.code==="id_conflict");
  await assert.rejects(s.polls.create(a,{...input,poll:uuid(),options:["yes"," YES "]}),e=>e.code==="invalid_request");
  await assert.rejects(s.polls.create(a,{...input,poll:uuid(),actor:people[1].accountId}),e=>e.code==="invalid_request");
  const timed=await s.polls.create(a,{...input,poll:uuid(),closesAt:now+1000});
  now+=1000;
  assert.equal((await s.polls.get(a,{poll:timed.id})).closed,true);
  await assert.rejects(s.polls.vote(a,{poll:timed.id,option:0}),e=>e.code==="unavailable");
  assert.deepEqual(poll.counts, [0, 0]);

  await s.polls.vote(a, { poll: poll.id, option: 0 });
  let r = await s.polls.vote(b, { poll: poll.id, option: 0 });
  assert.deepEqual(r.counts, [2, 0]);
  r = await s.polls.vote(b, { poll: poll.id, option: 1 }); // change
  assert.deepEqual(r.counts, [1, 1]);

  await assert.rejects(
    s.polls.vote(outsider, { poll: poll.id, option: 0 }),
    (e) => e.code === "unavailable",
  );
  await assert.rejects(
    s.polls.close(b, { poll: poll.id }),
    (e) => e.code === "unavailable",
  );

  r = await s.polls.close(a, { poll: poll.id });
  assert.equal(r.closed, true);
  r = await s.polls.close(a, { poll: poll.id }); // idempotent
  assert.equal(r.closed, true);
  await assert.rejects(
    s.polls.vote(a, { poll: poll.id, option: 1 }),
    (e) => e.code === "unavailable",
  );
  await s.delivery.remove(a,{room,rev:1,member:people[2].accountId});
  await assert.rejects(s.polls.get(c,{poll:poll.id}),e=>e.code==="unavailable");
  await assert.rejects(s.polls.get(a,{poll:poll.id}),e=>e.code==="unavailable");
  const fresh=await s.polls.create(a,{...input,poll:uuid(),rev:2});
  assert.deepEqual(fresh.counts,[0,0]);
  await s.delivery.remove(a,{room,rev:2,member:people[1].accountId});
  await assert.rejects(s.polls.get(a,{poll:fresh.id}),e=>e.code==="unavailable");
});
