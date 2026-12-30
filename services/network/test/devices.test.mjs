import {randomUUID as uuid} from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {testDatabase} from "./database-fixture.mjs";
import {sessions} from "../sessions.mjs";
import {rpc} from "../rpc.mjs";

test("account device list, rename and revoke isolate accounts and invalidate every session",async t=>{
  const db=await testDatabase(t);
  const a=uuid(), b=uuid(), first=uuid(), second=uuid(), other=uuid();
  await db.transaction(async c=>{
    for(const id of [a,b]) await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[id,id]);
    for(const [id,account] of [[first,a],[second,a],[other,b]])
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[id,account]);
  });
  const s=sessions(db);
  const issue=(account,deviceId)=>s.issue({issuer:"test",subject:account,deviceId});
  const [A,A2,A3,B]=await Promise.all([issue(a,first),issue(a,second),issue(a,second),issue(b,other)]);
  const call=rpc(s), request=(op,data={})=>({version:1,op,data});
  const scope=await s.scope(A.access);
  assert.equal(scope.accountId,a);
  assert.equal(scope.deviceId,first);
  const parallel=await issue(a,first);
  const before=await s.scope(parallel.access);
  assert.notEqual(scope.sessionId,before.sessionId);
  const rotated=await s.rotate(parallel.refresh);
  assert.deepEqual(await s.scope(rotated.access),before);
  assert.equal((await call(rotated.access,request("scope",{accountId:b}))).status,400);
  const invoke=(access,op,data)=>call(access,request(op,data));
  let r=await invoke(A.access,"devices");
  assert.equal(r.status,200);
  assert.deepEqual(r.body.result.map(d=>d.id).sort(),[first,second].sort());
  assert.equal(r.body.result.find(d=>d.current).id,first);
  assert.ok(r.body.result.every(d=>!Object.hasOwn(d,"access_hash")));
  assert.equal((await invoke(B.access,"device_rename",{id:second,label:"hacked"})).status,403);
  assert.equal((await invoke(B.access,"device_revoke",{id:second})).status,403);
  assert.equal((await invoke(A.access,"device_rename",{id:second,label:"   "})).status,400);
  assert.equal((await invoke(A.access,"device_rename",{id:second,label:"Phone\u0000"})).status,400);
  assert.equal((await invoke(A.access,"device_rename",{id:second,label:"পরীক্ষার ফোন"})).body.result.label,"পরীক্ষার ফোন");
  r=await invoke(A.access,"device_revoke",{id:second});
  assert.equal(r.status,200);
  const repeat=await invoke(A.access,"device_revoke",{id:second});
  assert.deepEqual(repeat.body.result,r.body.result);
  for(const token of [A2,A3]) {
    assert.equal((await invoke(token.access,"rooms")).status,401);
    assert.equal((await invoke(token.access,"devices")).status,401);
    assert.equal((await invoke(token.access,"invite")).status,401);
    await assert.rejects(s.rotate(token.refresh),e=>e.code==="sign_in");
  }
  await assert.rejects(issue(a,second),e=>e.code==="sign_in");
  assert.equal((await invoke(A.access,"device_rename",{id:second,label:"again"})).status,403);
  assert.equal((await invoke(B.access,"devices")).body.result.length,1);
  // A3: revoking the last active device is refused (409
  // last_device); the account/session survive.
  const last=await invoke(A.access,"device_revoke",{id:first});
  assert.equal(last.status,409);
  assert.equal(last.body.error.code,"last_device");
  assert.equal((await invoke(A.access,"devices")).status,200);
});
