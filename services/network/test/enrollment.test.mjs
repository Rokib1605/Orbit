import {generateKeyPairSync, sign, randomUUID as uuid} from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {testDatabase} from "./database-fixture.mjs";
import {sessions} from "../sessions.mjs";
import {enrollment} from "../enrollment.mjs";

function phone(curve="prime256v1") {
  const {publicKey,privateKey}=generateKeyPairSync("ec",{namedCurve:curve});
  return {
    spki:publicKey.export({type:"spki",format:"der"}).toString("base64url"),
    sign:challenge=>sign("sha256",Buffer.from(challenge),privateKey).toString("base64url"),
  };
}
const denied=p=>assert.rejects(p,e=>e.code==="sign_in");
test("signed OIDC and device possession bind a single account, reject key swaps and revocation",async t=>{
  const db=await testDatabase(t);
  const auth=await enrollment(db,{fixture:true}), s=sessions(db);
  const A=phone(), B=phone();
  async function login(p,name) {
    const req=await auth.begin(p.spki,name);
    return auth.finish(req.handle,req.url,p.sign(req.challenge));
  }
  const first=await login(A,"Rokib");
  const [{id}]=await s.devices(first.access);
  const second=await login(A,"Rokib");
  assert.equal((await s.devices(second.access))[0].id,id);
  await denied(login(B,"Rokib"));
  await denied(login(A,"Nila"));
  const other=await login(B,"Nila");
  assert.notEqual((await s.devices(other.access))[0].id,id);
  // A3: seed a second active device so revocation is allowed.
  await db.transaction(async c=>{
    const [{accountId}]=await c.query("SELECT account_id AS \"accountId\" FROM orbit_devices WHERE id=$1",[id]).then(r=>r.rows);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[uuid(),accountId]);
  });
  await s.revokeDevice(first.access,id);
  await denied(login(A,"Rokib"));
  await denied(login(phone(),"Rokib"));
  await denied(s.rotate(second.refresh));
  assert.equal((await s.devices(other.access)).length,1);
});
test("callback binding, PKCE, one-time challenges, wrong signatures and expiry",async t=>{
  const db=await testDatabase(t);
  let now=Date.now();
  const auth=await enrollment(db,{fixture:true,clock:()=>now});
  const p=phone(), other=phone();
  const start=()=>auth.begin(p.spki,"Maya");
  await denied(auth.begin("bad","Maya"));
  await denied(auth.begin(phone("secp384r1").spki,"Maya"));
  const original=await start();
  for (const change of [
    r=>[r.url.replace("client.invalid","evil.invalid")],
    r=>[r.url.replace("/callback","/else")],
    r=>[r.url+"#extra"],
    r=>[r.url+"&state=bad"],
    r=>[r.url+"&code=bad"],
    r=>[original.url],
    r=>[r.url,other.sign(r.challenge)],
    r=>[r.url,p.sign(original.challenge)],
    r=>[r.url.replace(/code=[^&]+/,"code="+new URL(original.url).searchParams.get("code"))],
  ]) {
    const req=await start();
    const [url,sig=p.sign(req.challenge)]=change(req);
    await denied(auth.finish(req.handle,url,sig));
    await denied(auth.finish(req.handle,req.url,p.sign(req.challenge)));
  }
  now+=300_000;
  await denied(auth.finish(original.handle,original.url,p.sign(original.challenge)));
  assert.equal((await db.transaction(c=>c.query("SELECT id FROM orbit_accounts"))).rows.length,0);
  const r=await start();
  const complete=()=>auth.finish(r.handle,r.url,p.sign(r.challenge));
  const results=await Promise.allSettled([complete(),complete()]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
});
test("two first devices racing for one identity cannot both enroll",async t=>{
  const db=await testDatabase(t);
  const auth=await enrollment(db,{fixture:true});
  const results=await Promise.allSettled([phone(),phone()].map(async p=>{
    const r=await auth.begin(p.spki,"Farhan");
    return auth.finish(r.handle,r.url,p.sign(r.challenge));
  }));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.find(r=>r.status==="rejected").reason.code,"sign_in");
  assert.equal((await db.transaction(c=>c.query("SELECT id FROM orbit_devices"))).rows.length,1);
});

async function startPairing(auth,p,name) {
  const req=await auth.begin(p.spki,name);
  return auth.requestDeviceApproval(req.handle,req.url,p.sign(req.challenge));
}
async function signIn(auth,p,name) {
  const req=await auth.begin(p.spki,name);
  return auth.finish(req.handle,req.url,p.sign(req.challenge));
}

test("new device requires verified account, signed approval and signed one-time claim",async t=>{
  const db=await testDatabase(t);
  const auth=await enrollment(db,{fixture:true}), s=sessions(db);
  const A=phone(), B=phone(), outsider=phone(), unused=phone();
  const a=await signIn(auth,A,"Rokib"), other=await signIn(auth,outsider,"Nila");
  const principal=await s.scope(a.access);
  await denied(startPairing(auth,unused,"Ayan")); // no existing account
  await denied(startPairing(auth,A,"Rokib")); // known key cannot be rebound
  const req=await startPairing(auth,B,"Rokib");
  await denied(auth.claimDevice(req.id,B.sign(req.claimChallenge)));
  await denied(auth.reviewDevice(other.access,req.id,outsider.spki));
  await denied(auth.reviewDevice(a.access,req.id,outsider.spki));
  assert.equal((await s.devices(a.access)).length,1);
  const stale=await auth.reviewDevice(a.access,req.id,A.spki);
  const review=await auth.reviewDevice(a.access,req.id,A.spki);
  await denied(auth.decideDevice(a.access,req.id,stale.handle,true,A.sign(stale.approveChallenge)));
  assert.equal(review.fingerprint.length,43);
  // A second session on the same key cannot reuse a review from the first.
  const a2=await signIn(auth,A,"Rokib");
  const signature=A.sign(review.approveChallenge);
  await denied(auth.decideDevice(a2.access,req.id,review.handle,true,signature));
  await denied(auth.decideDevice(a.access,req.id,review.handle,true,B.sign(review.approveChallenge)));
  await denied(auth.decideDevice(a.access,req.id,review.handle,false,signature));
  assert.deepEqual(await auth.decideDevice(a.access,req.id,review.handle,true,signature),{status:"approved"});
  assert.equal((await s.devices(a.access)).length,1); // approve alone cannot issue
  await denied(auth.decideDevice(a.access,req.id,review.handle,true,signature));
  await denied(auth.claimDevice(req.id,A.sign(req.claimChallenge)));
  const claims=await Promise.allSettled([1,2].map(()=>auth.claimDevice(req.id,B.sign(req.claimChallenge))));
  assert.equal(claims.filter(x=>x.status==="fulfilled").length,1);
  const b=claims.find(x=>x.status==="fulfilled").value;
  const second=await s.scope(b.access);
  assert.equal(second.accountId,principal.accountId);
  assert.notEqual(second.deviceId,principal.deviceId);
  assert.equal((await s.devices(b.access)).length,2);
  const returning=await signIn(auth,B,"Rokib");
  assert.equal((await s.scope(returning.access)).deviceId,second.deviceId);
  await denied(signIn(auth,B,"Nila"));
  await s.revokeDevice(a.access,second.deviceId);
  await denied(s.rotate(b.refresh));
  await denied(signIn(auth,B,"Rokib"));
});

test("device approval denial, expiry and restart fail closed",async t=>{
  const db=await testDatabase(t);
  let now=Date.now();
  const auth=await enrollment(db,{fixture:true,clock:()=>now}), s=sessions(db,()=>now);
  const A=phone(), B=phone();
  const a=await signIn(auth,A,"Maya");
  const req=await startPairing(auth,B,"Maya");
  const review=await auth.reviewDevice(a.access,req.id,A.spki);
  assert.deepEqual(await auth.decideDevice(a.access,req.id,review.handle,false,A.sign(review.denyChallenge)),{status:"denied"});
  await denied(auth.claimDevice(req.id,B.sign(req.claimChallenge)));
  await denied(auth.reviewDevice(a.access,req.id,A.spki));
  const expiring=await startPairing(auth,B,"Maya");
  const expReview=await auth.reviewDevice(a.access,expiring.id,A.spki);
  now+=300_000;
  await denied(auth.decideDevice(a.access,expiring.id,expReview.handle,true,A.sign(expReview.approveChallenge)));
  const fresh=await startPairing(auth,B,"Maya");
  const freshReview=await auth.reviewDevice(a.access,fresh.id,A.spki);
  await auth.decideDevice(a.access,fresh.id,freshReview.handle,true,A.sign(freshReview.approveChallenge));
  const restarted=await enrollment(db,{fixture:true,clock:()=>now});
  await denied(restarted.claimDevice(fresh.id,B.sign(fresh.claimChallenge)));
  assert.equal((await s.devices(a.access)).length,1);
  now+=300_000;
  await denied(auth.claimDevice(fresh.id,B.sign(fresh.claimChallenge)));
  assert.equal((await db.transaction(c=>c.query("SELECT id FROM orbit_devices"))).rows.length,1);
});

test("approval cannot survive source logout or revocation; parallel QR requests bind once",async t=>{
  const db=await testDatabase(t);
  const auth=await enrollment(db,{fixture:true}), s=sessions(db);
  const A=phone(), B=phone(), C=phone(), D=phone();
  const a=await signIn(auth,A,"Farhan");
  async function approve(access,p,approver=A) {
    const req=await startPairing(auth,p,"Farhan");
    const r=await auth.reviewDevice(access,req.id,approver.spki);
    await auth.decideDevice(access,req.id,r.handle,true,approver.sign(r.approveChallenge));
    return req;
  }
  const req=await approve(a.access,B);
  await s.logout(a.access);
  await denied(auth.claimDevice(req.id,B.sign(req.claimChallenge)));
  const active=await signIn(auth,A,"Farhan");
  const [first,second]=await Promise.all([approve(active.access,B),approve(active.access,B)]);
  const result=await Promise.allSettled([first,second].map(r=>auth.claimDevice(r.id,B.sign(r.claimChallenge))));
  assert.equal(result.filter(x=>x.status==="fulfilled").length,1);
  const b=result.find(x=>x.status==="fulfilled").value;
  const revoked=(await s.scope(b.access)).deviceId;
  const c=await approve(b.access,C,B);
  await s.revokeDevice(active.access,revoked);
  await denied(auth.claimDevice(c.id,C.sign(c.claimChallenge)));
  const d=await approve(active.access,D);
  // A3: seed a second active device so revocation is allowed.
  const acct=(await s.scope(active.access)).accountId;
  await db.transaction(async c=>{
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[uuid(),acct]);
  });
  await s.revokeDevice(active.access,(await s.scope(active.access)).deviceId);
  await denied(auth.claimDevice(d.id,D.sign(d.claimChallenge)));
  await denied(startPairing(auth,C,"Farhan")); // all trusted devices revoked: no bypass
  assert.equal((await db.transaction(c=>c.query("SELECT id FROM orbit_devices"))).rows.length,3);
});

test("enrollment rolls back account and device if session issuance fails",async t=>{
  const db=await testDatabase(t);
  const failed={
    transaction:work=>db.transaction(c=>work({query:(sql,...args)=>{
      if (sql.includes("INSERT INTO orbit_sessions")) throw new Error("simulated interrupted enrollment");
      return c.query(sql,...args);
    }})),
  };
  const auth=await enrollment(failed,{fixture:true});
  const phoneA=phone();
  await assert.rejects(signIn(auth,phoneA,"Ayan"),/interrupted enrollment/);
  assert.equal((await db.transaction(c=>c.query("SELECT id FROM orbit_accounts"))).rows.length,0);
  assert.equal((await db.transaction(c=>c.query("SELECT id FROM orbit_devices"))).rows.length,0);
  const normal=await enrollment(db,{fixture:true});
  const p=await signIn(normal,phoneA,"Ayan");
  assert.equal((await sessions(db).devices(p.access)).length,1);
});

test("claimed device binding rolls back when session issuance fails",async t=>{
  const db=await testDatabase(t);
  let interrupt=false;
  const controlled={
    transaction:work=>db.transaction(c=>work({query:(sql,...args)=>{
      if (interrupt && sql.includes("INSERT INTO orbit_sessions")) throw new Error("interrupted claim");
      return c.query(sql,...args);
    }})),
  };
  const auth=await enrollment(controlled,{fixture:true}), s=sessions(db);
  const A=phone(),B=phone();
  const a=await signIn(auth,A,"Ayan");
  const req=await startPairing(auth,B,"Ayan");
  const review=await auth.reviewDevice(a.access,req.id,A.spki);
  await auth.decideDevice(a.access,req.id,review.handle,true,A.sign(review.approveChallenge));
  interrupt=true;
  await assert.rejects(auth.claimDevice(req.id,B.sign(req.claimChallenge)),/interrupted claim/);
  interrupt=false;
  assert.equal((await s.devices(a.access)).length,1);
  await denied(auth.claimDevice(req.id,B.sign(req.claimChallenge)));
  await denied(signIn(auth,B,"Ayan"));
  const again=await startPairing(auth,B,"Ayan");
  const fresh=await auth.reviewDevice(a.access,again.id,A.spki);
  await auth.decideDevice(a.access,again.id,fresh.handle,true,A.sign(fresh.approveChallenge));
  const b=await auth.claimDevice(again.id,B.sign(again.claimChallenge));
  assert.equal((await s.devices(b.access)).length,2);
});

test("concurrent enrollment begins obey the per-device-key cap", async () => {
  const p=phone();
  let now=Date.now();
  const auth=await enrollment({}, {fixture:true,clock:()=>now});
  const attempts=await Promise.allSettled(Array.from({length:12},(_,i)=>auth.begin(p.spki,"Rokib","source-"+i)));
  assert.equal(attempts.filter(r=>r.status==="fulfilled").length,3);
  assert.ok(attempts.filter(r=>r.status==="rejected").every(r=>r.reason.code==="sign_in"));
  // Expired pending ceremonies release the cap.
  now+=300_001;
  assert.ok((await auth.begin(p.spki,"Rokib","fresh")).handle);
});

test("concurrent enrollment begins obey source cap and release failed reservations", async () => {
  const auth=await enrollment({}, {fixture:true});
  await denied(auth.begin("bad","Rokib","same-source"));
  await denied(auth.begin(phone().spki,"unknown-sample","same-source"));
  const attempts=await Promise.allSettled(Array.from({length:20},()=>auth.begin(phone().spki,"Rokib","same-source")));
  assert.equal(attempts.filter(r=>r.status==="fulfilled").length,10);
  assert.ok(attempts.filter(r=>r.status==="rejected").every(r=>r.reason.code==="sign_in"));
  assert.ok((await auth.begin(phone().spki,"Rokib","other-source")).handle);
});
