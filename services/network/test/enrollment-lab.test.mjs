import {generateKeyPairSync,sign} from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {request} from "node:http";
import {testDatabase} from "./database-fixture.mjs";
import {createEnrollmentLab} from "../enrollment-lab.mjs";
import {createNetworkServer} from "../http.mjs";
import {sessions} from "../sessions.mjs";

const phone=()=>{
  const {publicKey,privateKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  return {spki:publicKey.export({type:"spki",format:"der"}).toString("base64url"),
    sign:challenge=>sign("sha256",Buffer.from(challenge),privateKey).toString("base64url")};
};
async function post(url,op,data,access,headers={}){
  const res=await fetch(url,{method:"POST",headers:{"content-type":"application/json",
    ...(access?{authorization:"Bearer "+access}:{}),...headers},
    body:JSON.stringify({version:1,op,data})});
  assert.equal(res.headers.get("cache-control"),"no-store");
  return {status:res.status,body:await res.json()};
}
const ok=async response=>{
  const r=await response;
  assert.equal(r.status,200,JSON.stringify(r.body.error??{}));
  return r.body.result;
};
const denied=async(response,status,code)=>{
  const r=await response;
  assert.equal(r.status,status);
  assert.deepEqual(r.body,{version:1,error:{code}});
};
test("fixture-only enrollment HTTP guard, approval and session compatibility",async t=>{
  const db=await testDatabase(t);
  await assert.rejects(createEnrollmentLab(db),/explicit synthetic loopback/);
  await assert.rejects(createEnrollmentLab(db,{fixture:true,host:"0.0.0.0"}),/explicit synthetic loopback/);
  const lab=await createEnrollmentLab(db,{fixture:true});
  const labAddress=await lab.listen();
  t.after(()=>lab.close());
  const url="http://127.0.0.1:"+labAddress.port+"/v1/enrollment-lab";
  const call=(...args)=>post(url,...args);
  const A=phone(),B=phone(),C=phone();
  const begin=(p,sample)=>ok(call("begin",{spki:p.spki,sample}));
  const finishData=(p,r)=>({handle:r.handle,callback:r.url,signature:p.sign(r.challenge)});
  await denied(call("begin",{spki:A.spki,sample:"Rokib"},undefined,{origin:"http://localhost"}),403,"unavailable");
  await denied(call("begin",{spki:A.spki,sample:"real-user"}),400,"invalid_request");
  await denied(call("begin",{spki:A.spki,sample:"Rokib",issuer:"https://example.invalid"}),400,"invalid_request");
  await denied(call("begin",{spki:"A".repeat(14000),sample:"Rokib"}),413,"too_large");
  const badHost=await new Promise((resolve,reject)=>{
    const req=request(url,{method:"POST",headers:{host:"untrusted.invalid","content-type":"application/json"}},res=>{
      const chunks=[];res.on("data",c=>chunks.push(c));res.on("end",()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks))}));
    });req.on("error",reject);req.end("{}");
  });
  await denied(Promise.resolve(badHost),403,"unavailable");
  const first=await begin(A,"Rokib");
  const a=await ok(call("finish",finishData(A,first)));
  const otherReq=await begin(C,"Nila");
  const c=await ok(call("finish",finishData(C,otherReq)));
  const second=await begin(B,"Rokib");
  const pending=await ok(call("request_approval",finishData(B,second)));
  const claim={id:pending.id,signature:B.sign(pending.claimChallenge)};
  await denied(call("claim",claim),401,"sign_in");
  await denied(call("review",{id:pending.id,spki:A.spki}),401,"sign_in");
  await denied(call("review",{id:pending.id,spki:C.spki},c.access),401,"sign_in");
  const review=await ok(call("review",{id:pending.id,spki:A.spki},a.access));
  const decide={id:pending.id,handle:review.handle,approve:true,signature:A.sign(review.approveChallenge)};
  await denied(call("decide",decide,c.access),401,"sign_in");
  await ok(call("decide",decide,a.access));
  const b=await ok(call("claim",claim));
  await denied(call("claim",claim),401,"sign_in");

  // The separately existing network RPC accepts the enrolled tokens and
  // derives account/device from its own session boundary, not caller data.
  const network=createNetworkServer(sessions(db));
  const networkAddress=await network.listen();
  t.after(()=>network.close());
  const rpc=(access,op,data={})=>post("http://127.0.0.1:"+networkAddress.port+"/v1/rpc",op,data,access);
  const firstPrincipal=await ok(rpc(a.access,"scope"));
  const secondPrincipal=await ok(rpc(b.access,"scope"));
  assert.equal(firstPrincipal.accountId,secondPrincipal.accountId);
  assert.notEqual(firstPrincipal.deviceId,secondPrincipal.deviceId);
  assert.equal((await ok(rpc(b.access,"devices"))).length,2);
  await ok(rpc(a.access,"device_revoke",{id:secondPrincipal.deviceId}));
  await denied(rpc(b.access,"scope"),401,"sign_in");
});
