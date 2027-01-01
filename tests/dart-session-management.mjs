import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID as uuid} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {testDatabase} from "../services/network/test/database-fixture.mjs";
import {sessions} from "../services/network/sessions.mjs";
import {createNetworkServer} from "../services/network/http.mjs";

test("Dart session lifecycle over HTTP with account isolation", {timeout:90000}, async t=>{
  const db=await testDatabase(t);
  const service=sessions(db);
  async function issue(account,create=false) {
    const deviceId=uuid();
    await db.transaction(async c=>{
      if(create) await c.query("INSERT INTO orbit_accounts VALUES($1,'lab',$2)",[account,account]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[deviceId,account]);
    });
    return {deviceId,...await service.issue({issuer:"lab",subject:account,deviceId})};
  }
  const id=uuid();
  const here=await issue(id,true), other=await issue(id), spare=await issue(id);
  const observer=await issue(uuid(),true);
  const server=createNetworkServer(service,{host:"127.0.0.1",port:0});
  const {port}=await server.listen();
  try {
    const child=spawn("dart",["packages/network_dart/test/session_management.dart"],{
      stdio:["pipe","inherit","inherit"],timeout:60000
    });
    const done=once(child,"close");
    child.stdin.end(JSON.stringify({endpoint:"http://127.0.0.1:"+port,
      access:here.access,remove:other.deviceId}));
    assert.equal((await done)[0],0);
    const fresh=sessions(db);
    for(const device of [here,other,spare]) {
      await assert.rejects(fresh.scope(device.access),e=>e.code==="sign_in");
      await assert.rejects(fresh.rotate(device.refresh),e=>e.code==="sign_in");
    }
    assert.equal((await fresh.scope(observer.access)).deviceId,observer.deviceId);
    const pair=await fresh.rotate(observer.refresh);
    assert.equal((await fresh.scope(pair.access)).deviceId,observer.deviceId);
    console.log("PASS all prior account sessions ended and unrelated account can still refresh");
  } finally {
    await server.close();
  }
});
