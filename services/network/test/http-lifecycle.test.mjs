import assert from "node:assert/strict";
import test from "node:test";
import {request} from "node:http";
import {setTimeout as sleep} from "node:timers/promises";
import {createNetworkServer} from "../http.mjs";

function deferred() {
  let resolve;
  const promise=new Promise(r=>{resolve=r;});
  return {promise,resolve};
}
async function start(options,session={}) {
  const app=createNetworkServer(session,options);
  const {port}=await app.listen();
  return {app,url:`http://127.0.0.1:${port}`};
}
function post(url,refresh) {
  return fetch(url+"/v1/session/refresh",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({refresh})});
}
function disconnectRefresh(url,refresh) {
  const req=request(url+"/v1/session/refresh",{method:"POST",headers:{"content-type":"application/json"}});
  req.on("error",()=>{});
  req.end(JSON.stringify({refresh}));
  return req;
}

test("readiness request bursts share one database probe",async()=>{
  const gate=deferred(),received=deferred();
  let calls=0,seen=0;
  const {app,url}=await start({readiness:async()=>{calls++;return gate.promise;}});
  app.server.on("request",()=>{if(++seen===12)received.resolve();});
  try {
    const requests=Array.from({length:12},()=>fetch(url+"/readyz"));
    await received.promise;
    gate.resolve({ready:true});
    for(const res of await Promise.all(requests)) {
      assert.equal(res.status,200);
      assert.equal((await res.json()).ready,true);
    }
    assert.equal(calls,1);
    const cached=await fetch(url+"/readyz");assert.equal(cached.status,200);await cached.json();
    assert.equal(calls,1);
  } finally {gate.resolve({ready:false});await app.close();}
});

test("readiness probe failure is a fail-closed 503 and is cached",async()=>{
  let calls=0;
  const {app,url}=await start({readiness:async()=>{calls++;throw Error("database unavailable");}});
  try {
    for(let i=0;i<2;i++) {
      const res=await fetch(url+"/readyz");assert.equal(res.status,503);
      assert.deepEqual(await res.json(),{version:1,ready:false});
    }
    assert.equal(calls,1);
  } finally {await app.close();}
});

test("aborted client cannot release admission slot while handler remains active",async()=>{
  const active=deferred(),gate=deferred(),disconnected=deferred();
  let calls=0;
  const {app,url}=await start({maxInflight:1},{rotate:async()=>{
    calls++;if(calls===1){active.resolve();await gate.promise;}
    return {test:true};
  }});
  app.server.once("request",(_req,res)=>res.once("close",()=>disconnected.resolve()));
  const client=disconnectRefresh(url,"1".repeat(43));
  try {
    await active.promise;client.destroy();await disconnected.promise;
    const rejected=await post(url,"2".repeat(43));
    assert.equal(rejected.status,503);
    assert.deepEqual(await rejected.json(),{version:1,error:{code:"rate_limited"}});
    assert.equal(calls,1);
    gate.resolve();await sleep(20);
    const allowed=await post(url,"3".repeat(43));assert.equal(allowed.status,200);await allowed.json();
    assert.equal(calls,2);
  } finally {client.destroy();gate.resolve();await app.close();}
});

test("HTTP close drains disconnected async handlers before database teardown",async()=>{
  const active=deferred(),gate=deferred(),disconnected=deferred();
  const {app,url}=await start({},{rotate:async()=>{active.resolve();await gate.promise;return {};}});
  app.server.once("request",(_req,res)=>res.once("close",()=>disconnected.resolve()));
  const client=disconnectRefresh(url,"1".repeat(43));
  let closing;
  try {
    await active.promise;client.destroy();await disconnected.promise;
    closing=app.close();
    assert.equal(await Promise.race([closing.then(()=>true),sleep(30,false)]),false);
  } finally {client.destroy();gate.resolve();await (closing??app.close());}
});
