// A04 group add-member (join floor) + owner transfer.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {testDatabase} from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("add member with join floor, transfer owner", async (t) => {
  const db = await testDatabase(t);
  const people = [0, 1, 2, 3].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    // Everyone friends with person 0; 1-2 also friends.
    const pairs = [[0,1],[0,2],[0,3],[1,2],[1,3]];
    for (const [i,j] of pairs) {
      const [a,b] = [people[i].accountId, people[j].accountId].sort();
      await c.query("INSERT INTO orbit_friends VALUES($1,$2)", [a,b]);
    }
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [a, b, , d] = await Promise.all(people.map(issue));

  const group = await s.relationships.create(a, {
    room: uuid(),
    members: [people[1].accountId, people[2].accountId],
  });
  assert.equal(group.kind, "group");

  const env = Buffer.from("before join").toString("base64url");
  const first = await s.delivery.send(a, { room: group.room, rev: group.rev, clientId: uuid(), envelope: env });
  await assert.rejects(s.relationships.addMember(b,{room:group.room,rev:group.rev,member:people[3].accountId}),e=>e.code==="unavailable");

  await s.delivery.read(b,{room:group.room,rev:group.rev,through:1});
  const added = await s.relationships.addMember(a, {
    room: group.room, member: people[3].accountId, rev: group.rev,
  });
  assert.equal(added.members.length, 4);
  assert.equal(added.rev, group.rev + 1);

  // New member cannot see pre-join history.
  const page = await s.delivery.sync(d, { room: group.room, after: 0 });
  assert.equal(page.events.length, 0);
  assert.equal(page.floor, 1);
  assert.deepEqual(page.receipts,[]);

  const edited = await s.delivery.edit(a,{room:group.room,rev:added.rev,clientId:uuid(),target:first.event.id,envelope:env});
  await s.delivery.send(a,{room:group.room,rev:added.rev,clientId:uuid(),reply:first.event.id,envelope:"YWJj"});
  await s.delivery.delete(a,{room:group.room,rev:added.rev,clientId:uuid(),target:first.event.id});
  const after = await s.delivery.sync(d,{room:group.room,after:1});
  assert.deepEqual(after.events.map(e=>e.kind),["hidden","message","hidden"]);
  assert.deepEqual(after.events[0],{room:group.room,seq:2,rev:added.rev,kind:"hidden"});
  assert.equal(after.events[1].reply,null);
  assert.equal(after.next,4);
  assert.equal((await s.delivery.sync(b,{room:group.room,after:1})).events[0].id,edited.event.id);
  await s.delivery.read(b,{room:group.room,rev:added.rev,through:4});
  const bounded=await s.delivery.sync(d,{room:group.room,after:1,limit:2});
  assert.deepEqual(bounded.receipts,[{accountId:people[1].accountId,through:3}]);
  const empty=await s.delivery.sync(d,{room:group.room,after:4});
  assert.deepEqual(empty.events,[]);
  assert.deepEqual(empty.receipts,[{accountId:people[1].accountId,through:4}]);
  // Non-owner cannot transfer; owner can.
  await assert.rejects(
    s.relationships.transferOwner(b, { room: group.room, member: people[1].accountId, rev: added.rev }),
    (e) => e.code === "unavailable",
  );
  const transferred = await s.relationships.transferOwner(a, {
    room: group.room, member: people[1].accountId, rev: added.rev,
  });
  assert.equal(transferred.owner, people[1].accountId);
  await assert.rejects(s.delivery.send(a,{room:group.room,rev:added.rev,clientId:uuid(),envelope:env}),e=>e.code==="roster_changed");
  await s.delivery.remove(b,{room:group.room,rev:transferred.rev,member:people[3].accountId});
  await assert.rejects(s.delivery.sync(d,{room:group.room,after:0}),e=>e.code==="unavailable");
  const restored=await s.relationships.addMember(b,{room:group.room,rev:transferred.rev+1,member:people[3].accountId});
  const rejoin=await s.delivery.sync(d,{room:group.room,after:0});
  assert.equal(rejoin.floor,4);
  await assert.rejects(s.delivery.heart(d,{room:group.room,rev:restored.rev,clientId:uuid(),target:after.events[1].id,active:true}),e=>e.code==="unavailable");
  await s.delivery.heart(a,{room:group.room,rev:restored.rev,clientId:uuid(),target:after.events[1].id,active:true});
  assert.deepEqual((await s.delivery.sync(d,{room:group.room,after:4})).events,[{room:group.room,seq:5,rev:restored.rev,kind:"hidden"}]);
  assert.deepEqual(rejoin.events,[]);
  assert.equal(restored.members.length,4);
});

test("owner cannot exceed the bounded group roster",async t=>{
  const db=await testDatabase(t);
  const owner=uuid(), device=uuid(), target=uuid(), room=uuid();
  const members=[owner,...Array.from({length:31},()=>uuid())];
  await db.transaction(async c=>{
    for(const id of [...members,target]) await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[id,id]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[device,owner]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",[room,owner]);
    for(const id of members) await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",[room,id]);
    await c.query("INSERT INTO orbit_friends VALUES($1,$2)",[owner,target].sort());
  });
  const s=sessions(db);
  const access=(await s.issue({issuer:"test",subject:owner,deviceId:device})).access;
  await assert.rejects(s.relationships.addMember(access,{room,rev:1,member:target}),e=>e.code==="room_full");
  assert.equal((await s.relationships.rooms(access))[0].rev,1);
});
