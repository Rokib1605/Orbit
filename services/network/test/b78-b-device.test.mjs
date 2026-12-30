// B78-B device proof/approval/removal/enrollment/multi-device
// authorization. Embedded PGlite + identity SQLite only; fixture
// identities, no provider/device claim, flags untouched (OFF).
import {generateKeyPairSync, sign, randomUUID as uuid} from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {calculateJwkThumbprint} from "jose";
import {testDatabase} from "./database-fixture.mjs";
import {sessions} from "../sessions.mjs";
import {enrollment} from "../enrollment.mjs";
import {deviceApprovals} from "../device-approval.mjs";
import {store, Rejected} from "../../identity/store.mjs";

function phone(curve="prime256v1") {
  const {publicKey,privateKey}=generateKeyPairSync("ec",{namedCurve:curve});
  return {publicKey,privateKey,
    spki:publicKey.export({type:"spki",format:"der"}).toString("base64url"),
    thumb:()=>calculateJwkThumbprint(publicKey.export({format:"jwk"})),
    sign:c=>sign("sha256",Buffer.from(c),privateKey).toString("base64url")};
}
const denied=p=>assert.rejects(p,e=>e.code==="sign_in");
async function signIn(auth,p,name) {
  const r=await auth.begin(p.spki,name);
  return auth.finish(r.handle,r.url,p.sign(r.challenge));
}
async function pairing(auth,p,name) {
  const r=await auth.begin(p.spki,name);
  return auth.requestDeviceApproval(r.handle,r.url,p.sign(r.challenge));
}
async function approve(auth,access,req,approver) {
  const rev=await auth.reviewDevice(access,req.id,approver.spki);
  assert.deepEqual(await auth.decideDevice(access,req.id,rev.handle,true,
    approver.sign(rev.approveChallenge)),{status:"approved"});
  return rev;
}

test("B78-B approval request binds claim key to registered thumbprint",async t=>{
  const db=await testDatabase(t);
  const auth=await enrollment(db,{fixture:true}), s=sessions(db);
  const A=phone(),B=phone(),C=phone();
  const a=await signIn(auth,A,"Rokib");
  const acct=(await db.transaction(c=>
    c.query("SELECT issuer,subject FROM orbit_accounts"))).rows[0];
  const approvals=deviceApprovals(db), deadline=Date.now()+300_000;
  // Key/thumbprint mismatch: B proves possession, C's thumbprint
  // would be registered, letting C sign in never approved.
  await denied(approvals.request(acct,B.publicKey,await C.thumb(),deadline));
  await denied(approvals.request(acct,B.privateKey,await B.thumb(),deadline));
  await denied(approvals.request(acct,"not-a-key",await B.thumb(),deadline));
  await denied(approvals.request(acct,phone("secp384r1").publicKey,
    await B.thumb(),deadline));
  await denied(approvals.request(acct,B.publicKey,"x".repeat(43),deadline));
  await denied(signIn(auth,C,"Rokib"));
  assert.equal((await s.devices(a.access)).length,1);
  // Matched key+thumbprint still pairs end to end, single-use.
  const req=await approvals.request(acct,B.publicKey,await B.thumb(),deadline);
  const rev=await approvals.review(a.access,req.id,A.spki);
  assert.equal(rev.fingerprint,await B.thumb());
  await approvals.decide(a.access,req.id,rev.handle,true,A.sign(rev.approveChallenge));
  await denied(approvals.decide(a.access,req.id,rev.handle,true,
    A.sign(rev.approveChallenge))); // decide replay
  const b=await approvals.claim(req.id,B.sign(req.claimChallenge));
  await denied(approvals.claim(req.id,B.sign(req.claimChallenge))); // claim replay
  assert.equal((await s.devices(b.access)).length,2);
  assert.equal((await s.scope(await signIn(auth,B,"Rokib").then(x=>x.access))).accountId,
    (await s.scope(a.access)).accountId);
});

test("B78-B cross-account approval/revoke and removed-device tokens",async t=>{
  const db=await testDatabase(t);
  const auth=await enrollment(db,{fixture:true}), s=sessions(db);
  const A=phone(),B=phone(),X=phone();
  const a=await signIn(auth,A,"Maya"), x=await signIn(auth,X,"Nila");
  const req=await pairing(auth,B,"Maya");
  await denied(auth.reviewDevice(x.access,req.id,X.spki)); // cross-account review
  const rev=await approve(auth,a.access,req,A);
  await denied(auth.decideDevice(x.access,req.id,rev.handle,true,X.sign(rev.approveChallenge)));
  const b=await auth.claimDevice(req.id,B.sign(req.claimChallenge));
  const bDevice=(await s.scope(b.access)).deviceId;
  await assert.rejects(s.revokeDevice(x.access,bDevice),
    e=>e.code==="unavailable"); // cross-account removal
  assert.ok(await s.scope(b.access));
  await s.revokeDevice(a.access,bDevice);
  await denied(s.scope(b.access));                    // access dead
  assert.equal(await s.admissionIdentity(b.access),null); // admission dead
  await denied(s.rotate(b.refresh));                  // refresh dead
  await denied(signIn(auth,B,"Maya"));                // revoked key cannot rebind
  assert.ok(await s.scope(a.access));                 // other device unaffected
  assert.equal((await s.devices(a.access)).filter(d=>!d.revokedAt).length,1);
});

test("B78-B multi-device cap: claim at 10 active devices refused",async t=>{
  const db=await testDatabase(t);
  const auth=await enrollment(db,{fixture:true}), s=sessions(db);
  const A=phone(),B=phone();
  const a=await signIn(auth,A,"Farhan");
  const acct=(await s.scope(a.access)).accountId;
  await db.transaction(async c=>{
    for(let i=0;i<9;i++)
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [uuid(),acct]);
  });
  const req=await pairing(auth,B,"Farhan");
  await approve(auth,a.access,req,A);
  await denied(auth.claimDevice(req.id,B.sign(req.claimChallenge)));
  assert.equal((await s.devices(a.access)).filter(d=>!d.revokedAt).length,10);
  await denied(signIn(auth,B,"Farhan"));
});

test("B78-B enrollment handle is bound to device key and single-use",async t=>{
  const db=await testDatabase(t);
  let now=Date.now();
  const auth=await enrollment(db,{fixture:true,clock:()=>now});
  const A=phone(),B=phone();
  const r=await auth.begin(A.spki,"Ayan");
  await denied(auth.finish(r.handle,r.url,B.sign(r.challenge))); // wrong device proof
  await denied(auth.finish(r.handle,r.url,A.sign(r.challenge))); // burned handle
  const r2=await auth.begin(A.spki,"Ayan");
  now+=300_000; // nonce/challenge expiry
  await denied(auth.finish(r2.handle,r2.url,A.sign(r2.challenge)));
  now-=300_000;
  assert.ok((await signIn(auth,A,"Ayan")).access);
});

// ---- identity store (WebAuthn device approval code seam) ----
const cred=id=>({id,publicKey:new Uint8Array([1,2,3]),counter:0});
const rejected=(fn,status,code)=>assert.throws(fn,
  e=>e instanceof Rejected&&e.status===status&&e.message===code);

test("B78-B identity approval code: wrong attempts burn the pending device",()=>{
  const st=store(":memory:",()=>1_700_000_000_000);
  const u=st.account("iss","s1","A");
  const r1=st.register(u.id,cred("c1"),"P1");
  const r2=st.register(u.id,cred("c2"),"P2");
  assert.match(r2.code,/^\d{6}$/);
  const pend=st.devices(u.id).find(d=>d.status==="pending");
  const wrong=r2.code==="000000"?"000001":"000000";
  for(let i=0;i<4;i++)
    rejected(()=>st.mutate(r1.tokens.access,{op:"approve",id:pend.id,code:wrong}),
      409,"check_code");
  // Four typos do not burn: correct code still approves.
  assert.deepEqual(st.mutate(r1.tokens.access,
    {op:"approve",id:pend.id,code:r2.code}),{});
  // Fresh pending device: fifth wrong attempt burns it for good.
  const r3=st.register(u.id,cred("c3"),"P3");
  const pend3=st.devices(u.id).find(d=>d.credential==="c3");
  const wrong3=r3.code==="000000"?"000001":"000000";
  for(let i=0;i<5;i++)
    rejected(()=>st.mutate(r1.tokens.access,{op:"approve",id:pend3.id,code:wrong3}),
      409,"check_code");
  rejected(()=>st.mutate(r1.tokens.access,{op:"approve",id:pend3.id,code:r3.code}),
    409,"check_code"); // correct code after burn refused (single-use/burned)
  assert.equal(st.devices(u.id).find(d=>d.credential==="c3"),undefined);
  rejected(()=>st.actor(r3.tokens.access),401,"sign_in"); // pending session dead
  rejected(()=>st.rotate(r3.tokens.refresh),401,"sign_in");
});

test("B78-B identity future-dated session/refresh/approval deadline fail closed",()=>{
  let now=1_700_000_000_000;
  const st=store(":memory:",()=>now);
  const u=st.account("iss","s1","A");
  st.register(u.id,cred("c1"),"P1");
  now+=10*365*86400000; // broken/future clock mints session + pending
  const future=st.authenticate(u.id,"c1",0,1);
  const r2=st.register(u.id,cred("c2"),"P2");
  const pend=st.devices(u.id).find(d=>d.status==="pending");
  now=1_700_000_000_000; // clock corrected
  rejected(()=>st.actor(future.access),401,"sign_in");
  rejected(()=>st.rotate(future.refresh),401,"sign_in");
  const fresh=st.authenticate(u.id,"c1",1,2);
  rejected(()=>st.mutate(fresh.access,{op:"approve",id:pend.id,code:r2.code}),
    409,"check_code"); // 10-year approval-code window refused
  // Not burned by the sane-clock refusal: inside the real window
  // the same code approves exactly once.
  now=pend.deadline-60_000;
  const fresh2=st.authenticate(u.id,"c1",2,3);
  assert.deepEqual(st.mutate(fresh2.access,
    {op:"approve",id:pend.id,code:r2.code}),{});
  rejected(()=>st.mutate(fresh2.access,{op:"approve",id:pend.id,code:r2.code}),
    409,"check_code");
});

test("B78-B identity exact-shape inputs and label hardening",()=>{
  const st=store(":memory:",()=>1_700_000_000_000);
  const u=st.account("iss","s1","A");
  const r1=st.register(u.id,cred("c1"),"P1");
  rejected(()=>st.register("no-such-user",cred("cx"),"L"),400,"invalid_request");
  rejected(()=>st.register("x".repeat(100000),cred("cy"),"L"),400,"invalid_request");
  rejected(()=>st.register(u.id,cred("cz"),"Phone\u202e\u0007evil"),400,"invalid_request");
  rejected(()=>st.register(u.id,cred("cw"),"bad\ud800label"),400,"invalid_request");
  rejected(()=>st.authenticate("x".repeat(100000),"c1",0,1),400,"invalid_request");
  rejected(()=>st.authenticate(u.id,"x".repeat(100000),0,1),400,"invalid_request");
  const r2=st.register(u.id,cred("c2"),"P2");
  const pend=st.devices(u.id).find(d=>d.status==="pending");
  rejected(()=>st.mutate(r1.tokens.access,{op:"approve",id:{},code:r2.code}),
    400,"invalid_request");
  rejected(()=>st.mutate(r1.tokens.access,{op:"revoke",id:[]}),400,"invalid_request");
  rejected(()=>st.mutate(r1.tokens.access,{op:"approve",id:42,code:r2.code}),
    400,"invalid_request");
  // Prototype pollution via extra fields: no pollution, no approval.
  const payload=JSON.parse('{"op":"approve","id":"'+pend.id+
    '","code":"000000","__proto__":{"polluted":1}}');
  if(r2.code!=="000000")
    rejected(()=>st.mutate(r1.tokens.access,payload),409,"check_code");
  assert.equal({}.polluted,undefined);
  assert.equal(st.devices(u.id).find(d=>d.id===pend.id).status,"pending");
});

test("B78-B identity cross-account, removal invalidation, caps",()=>{
  const st=store(":memory:",()=>1_700_000_000_000);
  const u=st.account("iss","s1","A"), v=st.account("iss","s2","B");
  const r1=st.register(u.id,cred("c1"),"P1");
  const r2=st.register(u.id,cred("c2"),"P2");
  const w1=st.register(v.id,cred("c3"),"P3");
  const pend=st.devices(u.id).find(d=>d.status==="pending");
  rejected(()=>st.mutate(w1.tokens.access,{op:"approve",id:pend.id,code:r2.code}),
    409,"check_code"); // cross-account approval, same error as bad code
  rejected(()=>st.mutate(w1.tokens.access,{op:"revoke",id:pend.id}),
    403,"unavailable"); // cross-account removal
  st.mutate(r1.tokens.access,{op:"approve",id:pend.id,code:r2.code});
  assert.equal(st.actor(r2.tokens.access).status,"trusted");
  st.mutate(r1.tokens.access,{op:"revoke",id:pend.id});
  rejected(()=>st.actor(r2.tokens.access),401,"sign_in");
  rejected(()=>st.rotate(r2.tokens.refresh),401,"sign_in");
  rejected(()=>st.register(u.id,cred("c2"),"Again"),409,"duplicate");
  // Fill to the 10-trusted cap; the 11th device is refused.
  for(let i=st.devices(u.id).filter(d=>d.status==="trusted").length;i<10;i++){
    const r=st.register(u.id,cred("cap"+i),"Cap"+i);
    const d=st.devices(u.id).find(x=>x.credential==="cap"+i);
    st.mutate(r1.tokens.access,{op:"approve",id:d.id,code:r.code});
  }
  assert.equal(st.devices(u.id).filter(d=>d.status==="trusted").length,10);
  rejected(()=>st.register(u.id,cred("capX"),"CapX"),429,"device_limit");
});
