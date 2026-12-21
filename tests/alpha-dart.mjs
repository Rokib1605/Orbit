// Isolated synthetic credentials go to a local child on stdin only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { listenLab } from "../services/identity/server.mjs";
import { store } from "../services/identity/store.mjs";
import { planText, project, proposal } from "../apps/web/src/alpha/plan.mjs";
import { encode } from "../apps/web/src/alpha/client.mjs";
const dir = mkdtempSync(join(tmpdir(),"orbit-dart-"));
const path = join(dir,"lab.sqlite");
const db = store(path,Date.now,{alpha1:true});
let lab;
try {
  const people = ["Rokib","Maya","Ayan","Nila","Farhan"].map((name) => {
    const id = db.account("fixture",name,name).id;
    const {access} = db.register(id,{id:randomUUID(),publicKey:new Uint8Array(32),counter:0},"test").tokens;
    return {id,access,session:db.state(access).session};
  });
  for (const p of people.slice(1)) {
    const {token} = db.mutate(people[0].access,{op:"invite"});
    db.mutate(p.access,{op:"accept",code:token});
  }
  lab = await listenLab({fixture:true,path,alpha1:true}, {}, {});
  const issue = p => db.phone.manage(p.access,{op:"issue",session:p.session}).code;
  const port = lab.server.address().port;
  async function run(name,input) {
    const proc = spawn("dart", ["packages/alpha_dart/test/"+name+".dart"], {
      stdio:["pipe","inherit","inherit"], timeout:60000,
    });
    const exit = once(proc,"exit");
    proc.stdin.end(JSON.stringify(input));
    const [code] = await exit;
    if (code !== 0) throw Error("Dart contract check failed");
  }
  await run("contract",{people,room:randomUUID(),origin:lab.origin});
  await run("phone_contract",{codes:people.map(issue),port});

  // Restart with a fresh link code after a committed send loses its response.
  // The other queued draft was written before a membership change.
  const [owner,peer] = people;
  const act = data=>db.deliver(owner.access,{session:owner.session,...data});
  const direct = act({op:"create",room:randomUUID(),members:[peer.id]}).room;
  const group = act({op:"create",room:randomUUID(),members:people.slice(1).map(p=>p.id)}).room;
  const events = room=>act({op:"sync",room,after:0}).events;
  assert.equal(events(direct).length,0);
  const restart = restore=>run("restart_contract",{
    port,code:issue(owner),path:join(dir,"queue.json"),direct,group,restore,
  });
  await restart(false);
  const [sent] = events(direct);
  assert.ok(sent);
  act({op:"remove",room:group,rev:1,member:peer.id});
  await restart(true);
  assert.deepEqual(events(direct).map(m=>m.id),[sent.id]);
  assert.equal(events(group).length,0);

  // One browser-originated proposal, a replayed Android vote, a web
  // confirmation and a response change from a fresh app process.
  const meetup=act({op:"create",room:randomUUID(),members:people.slice(1).map(p=>p.id)});
  const sendActivity=item=>act({op:"send",room:meetup.room,rev:1,clientId:randomUUID(),
    payload:encode(planText(item))}).event;
  const event=sendActivity(proposal("শুক্রবারের আড্ডা",Date.now()+1500000,Date.now()));
  const onPhone=verify=>run("meetup_contract",{
    port,code:issue(peer),group:meetup.room,owner:owner.id,verify,
  });
  const web=()=>project(events(meetup.room),meetup,Date.now()).plan;
  await onPhone(false);
  assert.equal(events(meetup.room).length,2);
  assert.equal(web().votes.get(peer.id),"yes");
  sendActivity({type:"confirm",id:event.id});
  assert.equal(web().confirmed,true);
  await onPhone(true);
  assert.equal(web().votes.get(peer.id),"maybe");
  assert.equal(web().votes.size,2);
  sendActivity({type:"cancel",id:event.id});
  assert.equal(web(),null);
  console.log("PASS web proposal, Android offline vote retry, web confirmation, Dhaka reminder and RSVP change");
} finally {
  if (lab) await new Promise((resolve) => lab.server.close(resolve));
  db.close();
  rmSync(dir,{recursive:true,force:true});
}
