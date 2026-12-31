// Disposable debug application on an isolated Android emulator. No secrets
// in arguments, APKs, logs, UI or artifacts. The fixture dies after the test.
import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID as uuid} from "node:crypto";
import {execFile,spawnSync} from "node:child_process";
import {promisify} from "node:util";
import {setTimeout as sleep} from "node:timers/promises";
import {testDatabase} from "../services/network/test/database-fixture.mjs";
import {sessions} from "../services/network/sessions.mjs";
import {createNetworkServer} from "../services/network/http.mjs";

const app="dev.orbit.friends.orbit.networklab";
const exec=promisify(execFile);
async function adb(...args) {
  try {return (await exec("adb",args,{timeout:30000})).stdout;}
  catch {throw new Error("Emulator command failed: "+args[0]);}
}
const shell=(...args)=>adb("shell",...args);

async function find(label,tap=false) {
  const limit=Date.now()+85000;
  do {
    await sleep(800);
    const xml=await adb("exec-out","uiautomator","dump","/dev/tty").catch(()=>"");
    const nodes=(xml.match(/<node [^>]*>/g)??[]).filter(n=>n.includes('package="'+app+'"'));
    for (const state of ["Test session required","Connection lost","Session ended"]) {
      if(label!==state && nodes.some(n=>n.includes(state))) throw Error("Lab stopped at "+state);
    }
    const node=nodes.find(n=>n.replace(/&#(x[0-9a-f]+|[0-9]+);/gi,(_,v)=>
      String.fromCodePoint(v.startsWith("x")?parseInt(v.slice(1),16):Number(v))).includes(label));
    if (!node) continue;
    if (!tap) return;
    const bounds=node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds) continue;
    const [x,y,r,b]=bounds.slice(1).map(Number);
    await shell("input","tap",String((x+r)>>1),String((y+b)>>1));
    return;
  } while(Date.now()<limit);
  throw new Error("Missing lab control: "+label);
}

test("Android 14 direct conversation over adb reverse",async t=>{
  assert.match((await adb("get-serialno")).trim(),/^emulator-\d+$/);
  assert.match(await adb("install","-r","ORBIT-Network-Lab.apk"),/Success/);
  const db=await testDatabase(t);
  const s=sessions(db);
  async function account() {
    const id=uuid(), deviceId=uuid();
    await db.transaction(async c=>{
      await c.query("INSERT INTO orbit_accounts VALUES($1,'lab',$2)",[id,id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[deviceId,id]);
    });
    const pair=await s.issue({issuer:"lab",subject:id,deviceId});
    return {id,deviceId,...pair};
  }
  const phone=await account(), peer=await account(), room=uuid();
  // The last-device guard must hold even in a disposable lab.
  await assert.rejects(s.revokeDevice(phone.access,phone.deviceId),
    e=>e.code==="last_device");
  const controllerId=uuid();
  // Synthetic second device, provisioned only in the isolated test DB.
  // This is NOT a real OIDC/Keystore enrollment ceremony.
  await db.transaction(c=>
    c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [controllerId,phone.id]));
  const controller=await s.issue({issuer:"lab",subject:phone.id,deviceId:controllerId});
  await s.relationships.accept(peer.access,(await s.relationships.invite(phone.access)).code);
  await s.relationships.create(phone.access,{room,members:[peer.id]});
  await s.delivery.send(peer.access,{room,rev:1,clientId:uuid(),
    envelope:Buffer.from("Ready for the lake?").toString("base64url")});
  // adb reverse forwards bytes without rewriting the Host header. Pin both
  // ends to the port in the debug APK so the strict loopback check passes.
  let service=createNetworkServer(s,{port:4197});
  const {port}=await service.listen();
  try {
    const health=await fetch("http://127.0.0.1:4197/healthz");
    assert.equal(health.status,200);
    assert.equal((await health.json()).ok,true);
    await adb("reverse","tcp:4197","tcp:"+port);
    await shell("wm","dismiss-keyguard");
    const provision=spawnSync("adb",["shell","-T",
      "run-as "+app+" sh -c 'mkdir -p files && cat > files/orbit-lab-session && test $(wc -c < files/orbit-lab-session) -eq 43'"],
      {input:phone.access,timeout:15000});
    assert.equal(provision.status,0,"Could not provision disposable session");
    const launch=await shell("am","start","-W","-n",app+"/dev.orbit.friends.orbit.MainActivity");
    assert.ok(!launch.includes("Error"));
    await find("Ready for the lake?");
    console.log("PASS received synthetic message");
    await find("Mark read",true);
    await find("Send sample",true);
    await find("See you at five");
    const page=await s.delivery.sync(peer.access,{room});
    assert.equal(page.events.length,2);
    assert.ok(page.receipts.some(r=>r.accountId===phone.id && r.through===1));
    const sent=page.events[1];
    assert.equal(sent.sender,phone.id);
    assert.equal(Buffer.from(sent.envelope,"base64url").toString(),"চলো! See you at five");
    await s.delivery.read(peer.access,{room,rev:1,through:2});
    await s.delivery.heart(peer.access,{room,rev:1,clientId:uuid(),target:sent.id,active:true});
    await find("Refresh",true);
    await find("Seen");
    console.log("PASS Bangla send and bidirectional receipts");
    await find("Edit sample",true);
    await find("See you at six!");
    await find("Delete sample",true);
    await find("Message deleted");
    const changes=await s.delivery.sync(peer.access,{room,after:2});
    assert.deepEqual(changes.events.map(e=>e.kind),["heart","edit","delete"]);
    assert.ok(changes.events.every(e=>e.target===sent.id));
    console.log("PASS reaction, edit and delete");
    const signal=await s.calls.invite(peer.access,{callee:phone.id});
    await find("Incoming call from Nila",true);
    await find("Decline",true);
    await find("Close");
    assert.equal((await s.calls.state(peer.access,{id:signal.id})).endReason,"declined");
    await find("Close",true);
    console.log("PASS incoming call signal and decline");
    // Capture a valid pre-revocation operation without submitting it.
    const pending={room,rev:1,clientId:uuid(),
      envelope:Buffer.from("Queued before removal").toString("base64url")};
    await s.revokeDevice(controller.access,phone.deviceId);
    // Foreground polling must clear the revoked session without a tap.
    await find("Session ended");
    await assert.rejects(s.scope(phone.access),e=>e.code==="sign_in");
    await assert.rejects(s.rotate(phone.refresh),e=>e.code==="sign_in");
    assert.equal((await s.scope(controller.access)).deviceId,controllerId);
    assert.equal((await s.scope(peer.access)).deviceId,peer.deviceId);
    await assert.rejects(s.revokeDevice(controller.access,controllerId),
      e=>e.code==="last_device");
    assert.equal((await s.scope(controller.access)).deviceId,controllerId);
    console.log("PASS device revocation clears Android session; remaining device and last-device safeguard survive");

    // Preserve application data. The consumed lab token must not be reused.
    await shell("am","force-stop",app);
    await service.close();
    const fresh=sessions(db);
    service=createNetworkServer(fresh,{port:4197});
    await service.listen();
    const restart=await shell("am","start","-W","-n",app+"/dev.orbit.friends.orbit.MainActivity");
    assert.ok(!restart.includes("Error"));
    await find("Test session required");
    console.log("PASS cold app start requires a new test session without clearing app data");

    const checkpoint=(await fresh.delivery.sync(controller.access,{room})).next;
    const next=await fresh.delivery.send(peer.access,{room,rev:1,clientId:uuid(),
      envelope:Buffer.from("After removal").toString("base64url")});
    async function denied(path,payload,access) {
      const headers={"content-type":"application/json"};
      if (access) headers.authorization="Bearer "+access;
      const response=await fetch("http://127.0.0.1:4197"+path,{
        method:"POST",headers,body:JSON.stringify(payload),
        redirect:"error",signal:AbortSignal.timeout(10000)
      });
      assert.equal(response.status,401);
      const body=await response.json();
      assert.equal(body.error?.code,"sign_in");
      assert.equal(Object.hasOwn(body,"result"),false);
    }
    await denied("/v1/rpc",{version:1,op:"sync",data:{room,after:checkpoint,limit:50}},phone.access);
    await denied("/v1/rpc",{version:1,op:"send",data:pending},phone.access);
    await denied("/v1/session/refresh",{refresh:phone.refresh});
    const tail=await fresh.delivery.sync(controller.access,{room,after:checkpoint});
    assert.deepEqual(tail.events.map(e=>e.id),[next.event.id]);
    await assert.rejects(fresh.revokeDevice(controller.access,controllerId),
      e=>e.code==="last_device");
    console.log("PASS fresh HTTP and session layers reject revoked sync, queued send and refresh");
    console.log("PASS remaining device receives only the authorized message and retains last-device protection");
  } finally {
    await shell("pm","clear",app).catch(()=>{});
    await adb("reverse","--remove","tcp:4197").catch(()=>{});
    await service.close();
  }
});
