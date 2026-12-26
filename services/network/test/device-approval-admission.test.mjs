import assert from "node:assert/strict";
import test from "node:test";
import {generateKeyPairSync,randomUUID} from "node:crypto";
import {calculateJwkThumbprint} from "jose";
import {testDatabase} from "./database-fixture.mjs";
import {deviceApprovals} from "../device-approval.mjs";

async function key() {
  const {publicKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  return {publicKey,thumbprint:await calculateJwkThumbprint(publicKey.export({format:"jwk"}))};
}
async function seed(db,subject) {
  const identity={issuer:"test",subject};
  const account=randomUUID(),device=randomUUID(),trusted=await key();
  await db.transaction(async c=>{
    await c.query("INSERT INTO orbit_accounts(id,issuer,subject) VALUES($1,$2,$3)",[account,identity.issuer,identity.subject]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[device,account]);
    await c.query("INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",[device,trusted.thumbprint]);
  });
  return identity;
}
async function begin(service,identity,clock) {
  const k=await key();
  return service.request(identity,k.publicKey,k.thumbprint,clock()+300000);
}

test("approval account cap holds across transaction commit-to-publication gap",{timeout:30000},async t=>{
  const db=await testDatabase(t),identity=await seed(db,"a"),other=await seed(db,"b");
  let now=Date.now(),finished=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  // The transaction really commits and releases its SQL advisory locks
  // before its JS result is delivered to request(). This deterministic
  // barrier exercises the scheduling gap that the old pending-only
  // account check missed. No concurrent transaction behavior is mocked.
  const controlled={transaction:async work=>{
    let result,error;
    try {result=await db.transaction(work);} catch(e){error=e;}
    if(++finished===12)release();
    await gate;
    if(error)throw error;
    return result;
  }};
  const clock=()=>now,service=deviceApprovals(controlled,clock);
  const results=await Promise.allSettled(Array.from({length:12},()=>begin(service,identity,clock)));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,5);
  assert.ok(results.filter(r=>r.status==="rejected").every(r=>r.reason.code==="sign_in"));
  assert.ok((await begin(service,other,clock)).id);
  now+=300001;
  assert.ok((await begin(service,identity,clock)).id);
});

test("failed approval audit releases reserved account capacity",{timeout:30000},async t=>{
  const db=await testDatabase(t),identity=await seed(db,"failure");
  let interrupt=true;
  const controlled={transaction:work=>db.transaction(c=>work({query:(sql,...args)=>{
    if(interrupt && sql.includes("INSERT INTO orbit_security_audit"))throw Error("forced audit failure");
    return c.query(sql,...args);
  }}))};
  const clock=Date.now,service=deviceApprovals(controlled,clock);
  await assert.rejects(begin(service,identity,clock),/forced audit failure/);
  interrupt=false;
  for(let i=0;i<5;i++)assert.ok((await begin(service,identity,clock)).id);
  await assert.rejects(begin(service,identity,clock),e=>e.code==="sign_in");
});
