import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID as uuid} from "node:crypto";
import {testDatabase} from "./database-fixture.mjs";
import {sessions} from "../sessions.mjs";
import {rpc} from "../rpc.mjs";
import {featureFlags} from "../flags.mjs";

async function fixture(t) {
  const db=await testDatabase(t),accountId=uuid(),deviceId=uuid(),otherDevice=uuid();
  await db.transaction(async c=>{
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[accountId,accountId]);
    for(const id of [deviceId,otherDevice])
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[id,accountId]);
  });
  let now=Date.now();
  const service=sessions(db,()=>now);
  const issue=id=>service.issue({issuer:"test",subject:accountId,deviceId:id});
  return {db,accountId,deviceId,otherDevice,service,issue,advance:ms=>{now+=ms;}};
}
const scopeRequest={version:1,op:"scope",data:{}};
const lab=()=>featureFlags("","lab");

test("admission identifies only active sessions without writing activity",async t=>{
  const f=await fixture(t),p=await f.issue(f.deviceId);
  assert.deepEqual(await f.service.admissionIdentity(p.access),{accountId:f.accountId,deviceId:f.deviceId});
  const readActivity=()=>f.db.transaction(async c=>(await c.query("SELECT last_seen_at FROM orbit_devices WHERE id=$1",[f.deviceId])).rows[0].last_seen_at);
  assert.equal(await readActivity(),null);
  const handler=rpc(f.service,lab());
  assert.equal((await handler(p.access,scopeRequest)).status,200);
  assert.ok(await readActivity());
  assert.equal(await f.service.admissionIdentity("b".repeat(43)),null);
  assert.equal(await f.service.admissionIdentity("malformed"),null);
  f.advance(10*60_000+1);
  assert.equal(await f.service.admissionIdentity(p.access),null);
  assert.equal((await handler(p.access,scopeRequest)).status,401);
});

test("rotation preserves admission identity and denies old tokens; revoke denies new token",async t=>{
  const f=await fixture(t),p=await f.issue(f.deviceId),q=await f.issue(f.otherDevice);
  const old=await f.service.admissionIdentity(p.access);
  const newer=await f.service.rotate(p.refresh);
  assert.deepEqual(await f.service.admissionIdentity(newer.access),old);
  assert.equal(await f.service.admissionIdentity(p.access),null);
  await f.service.revokeDevice(q.access,f.deviceId);
  assert.equal(await f.service.admissionIdentity(newer.access),null);
  assert.equal(await f.service.admissionIdentity(q.access)===null,false);
});

test("a successful admission snapshot cannot authorize a token rotated before operation",async t=>{
  const f=await fixture(t),p=await f.issue(f.deviceId);
  let next;
  const real=f.service.admissionIdentity;
  const handler=rpc({...f.service,admissionIdentity:async access=>{
    const identity=await real(access);
    if(!next) next=await f.service.rotate(p.refresh);
    return identity;
  }},lab());
  const result=await handler(p.access,scopeRequest);
  assert.equal(result.status,401);
  assert.equal((await handler(next.access,scopeRequest)).status,200);
});

test("rate limiting uses stable admission identity across access-token rotation",async()=>{
  let calls=0,legacyLookups=0;
  const handler=rpc({scope:async()=>{legacyLookups++;return {};},
    admissionIdentity:async()=>({accountId:"acct",deviceId:"dev"}),
    presence:{setTyping:async()=>{calls++;return {};}}},lab());
  const req={version:1,op:"typing_set",data:{room:uuid()}};
  for(let i=0;i<30;i++) assert.equal((await handler(i<15?"a".repeat(43):"b".repeat(43),req)).status,200);
  assert.equal((await handler("c".repeat(43),req)).status,429);
  assert.equal(calls,30);assert.equal(legacyLookups,0);
});

test("failed or absent admission never invokes operation or allocates authenticated bucket",async()=>{
  let calls=0,mode="invalid";
  const handler=rpc({admissionIdentity:async()=>{
    if(mode==="error") throw Error("DB unreachable");
    if(mode==="valid") return {accountId:"acct",deviceId:"dev"};
    return null;
  },presence:{setTyping:async()=>{calls++;return {};}}},lab());
  const req={version:1,op:"typing_set",data:{room:uuid()}};
  assert.equal((await handler("a".repeat(43),req)).status,401);
  mode="error";
  assert.equal((await handler("a".repeat(43),req)).status,500);
  assert.equal(calls,0);
  mode="valid";
  assert.equal((await handler("a".repeat(43),req)).status,200);
  assert.equal(calls,1);
});
