// A06 edits/deletes: author-only, ordered tombstones, offline catch-up.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {testDatabase} from "./database-fixture.mjs";
import { delivery } from "../delivery.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

test("edit then delete converge via sync; non-author rejected", async (t) => {
  const db = await testDatabase(t);
  const a = { accountId: uuid(), deviceId: uuid() };
  const b = { accountId: uuid(), deviceId: uuid() };
  const room = uuid();
  await db.transaction(async (c) => {
    for (const p of [a, b]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)", [room, a.accountId]);
    for (const p of [a, b]) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, p.accountId]);
    }
  });
  const api = delivery(db);
  const sent = await api.send(a, { room, rev: 1, clientId: uuid(), envelope: env("আগের বার্তা") });
  const target = sent.event.id;

  // Non-author cannot edit or delete.
  await assert.rejects(
    api.edit(b, { room, rev: 1, clientId: uuid(), envelope: env("hacked"), target }),
    (e) => e.code === "unavailable",
  );
  await assert.rejects(
    api.delete(b, { room, rev: 1, clientId: uuid(), target }),
    (e) => e.code === "unavailable",
  );

  const edited = await api.edit(a, {
    room, rev: 1, clientId: uuid(), envelope: env("সংশোধিত বার্তা"), target,
  });
  assert.equal(edited.event.kind, "edit");
  assert.equal(edited.event.target, target);

  const deletion={room,rev:1,clientId:uuid(),target};
  const deleted=await api.delete(a,deletion);
  assert.equal((await api.delete(a,deletion)).event.id,deleted.event.id);
  await assert.rejects(api.delete(a,{...deletion,clientId:uuid()}),e=>e.code==="unavailable");
  await assert.rejects(api.send(b,{room,rev:1,clientId:uuid(),envelope:env("reply"),reply:target}),e=>e.code==="bad_reply");
  await assert.rejects(api.send(b,{room,rev:1,clientId:uuid(),envelope:env("reply"),reply:edited.event.id}),e=>e.code==="bad_reply");
  assert.equal(deleted.event.kind, "delete");

  // Edit after delete is rejected.
  await assert.rejects(
    api.edit(a, { room, rev: 1, clientId: uuid(), envelope: env("zombie"), target }),
    (e) => e.code === "unavailable",
  );

  // B was offline: one sync returns message+edit+delete in order.
  const page = await api.sync(b, { room, after: 0 });
  assert.deepEqual(page.events.map((e) => e.kind), ["message", "edit", "delete"]);
  assert.deepEqual(page.events.map((e) => e.seq), [1, 2, 3]);
});

test("heart changes are ordered, retry-safe and limited to visible live messages", async t=>{
  const db=await testDatabase(t);
  const {sessions}=await import("../sessions.mjs");
  const {rpc}=await import("../rpc.mjs");
  const s=sessions(db), call=rpc(s);
  const a=uuid(), b=uuid(), room=uuid();
  async function device(id) {
    const deviceId=uuid();
    await db.transaction(async c=>{
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[id,id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[deviceId,id]);
    });
    return (await s.issue({issuer:"test",subject:id,deviceId})).access;
  }
  const A=await device(a), B=await device(b);
  await s.relationships.accept(B,(await s.relationships.invite(A)).code);
  await s.relationships.create(A,{room,members:[b]});
  const target=(await s.delivery.send(A,{room,clientId:uuid(),rev:1,envelope:"YWJj"})).event.id;
  const p={room,clientId:uuid(),rev:1,target,active:true};
  const react=data=>call(B,{version:1,op:"heart",data});
  assert.equal((await react({...p,active:1})).status,400);
  assert.equal((await react({...p,sender:a})).status,400);
  const liked=(await react(p)).body.result.event;
  assert.equal(liked.sender,b);
  assert.equal(liked.kind,"heart");
  assert.equal((await react({...p,active:false})).status,409);
  assert.equal((await react({...p,target:liked.id,clientId:uuid()})).status,403);
  assert.equal((await react({...p,active:false,clientId:uuid()})).status,200);
  const replay=(await react(p)).body.result;
  assert.equal(replay.duplicate,true);
  assert.equal(replay.event.id,liked.id);
  await s.delivery.delete(A,{room,rev:1,target,clientId:uuid()});
  assert.equal((await react({...p,clientId:uuid()})).status,403);
  const page=await s.delivery.sync(A,{room,after:1});
  assert.deepEqual(page.events.map(e=>e.kind),["heart","unheart","delete"]);
  await s.relationships.block(A,b);
  assert.equal((await react(p)).status,403);
});
