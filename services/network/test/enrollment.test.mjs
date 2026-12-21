import {generateKeyPairSync, sign} from "node:crypto";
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
