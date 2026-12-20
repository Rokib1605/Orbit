// Run only on an isolated CI emulator. Exercise the same APK that gets uploaded.
// Never print the UI hierarchy, a pairing code, or a credential.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { listenLab } from "../services/identity/server.mjs";
import { store } from "../services/identity/store.mjs";

const exec = promisify(execFile);
async function adb(...args) {
  try {
    return (await exec("adb",args,{timeout:30000})).stdout;
  } catch {
    throw Error("ADB command failed on emulator: "+args.slice(0,2).join(" "));
  }
}
const shell = (...args) => adb("shell",...args);
const app = "dev.orbit.friends.orbit.alpha";
const emulator = (await adb("get-serialno")).trim();
assert.match(emulator,/^emulator-\d+$/);
const dir = mkdtempSync(join(tmpdir(),"orbit-android-"));
const path = join(dir,"test.sqlite");
const db = store(path,Date.now,{alpha1:true});
let lab;
const hierarchy = async ()=>(await adb("exec-out","uiautomator","dump","/dev/tty").catch(()=>""))
  .match(/<node [^>]*>/g)?.filter(x=>x.includes('package="'+app+'"')) ?? [];

async function find(label,match) {
  const until = Date.now()+45000;
  let nodes = [];
  while (Date.now()<until) {
    await sleep(600);
    nodes = await hierarchy();
    // Some Android versions expose Flutter icon tooltips only to TalkBack.
    // Locate the adjacent action on the composer row in that case.
    const field = nodes.find(n=>n.includes('class="android.widget.EditText"'));
    const button = label==="send" && field && nodes.find(n=>{
      const box = node=>(node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) || []).slice(1).map(Number);
      const [,,right,bottom] = box(field);
      const [x,y,,end] = box(n);
      return n.includes('clickable="true"') && x>=right && y<bottom && end>bottom-140;
    });
    for (const node of nodes) {
      if (node!==button && !match.test(node)) continue;
      const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bounds) continue;
      const [l,t,r,b] = bounds.slice(1).map(Number);
      if (r>l && b>t) return [Math.floor((l+r)/2),Math.floor((t+b)/2)].map(String);
    }
    if (nodes.some(n=>/Cannot link/.test(n))) throw Error("Phone connection or storage failure");
    if (nodes.some(n=>/Invalid or expired/.test(n))) throw Error("Code rejected");
  }
  const classes = [...new Set(nodes.map(n=>n.match(/class="([\w.]+)"/)?.[1]))];
  throw Error("Could not find "+label+" in "+nodes.length+" app nodes, classes "+classes.join(","));
}
const tap = async (label,pattern) => shell("input","tap",...await find(label,pattern));
async function type(text) {
  await tap("input",/class="android.widget.EditText"/);
  await sleep(1500);
  for (let attempt=0;attempt<3;attempt++) {
    if (attempt) {
      await shell("input","keyevent","KEYCODE_MOVE_END");
      await shell("input","keyevent",...Array(24).fill("KEYCODE_DEL"));
    }
    if (attempt===0) await shell("input","text",text);
    else for (const char of text) await shell("input","keyevent","KEYCODE_"+char.toUpperCase());
    await sleep(800);
    const field=(await hierarchy()).find(n=>n.includes('class="android.widget.EditText"'));
    if (field?.toLowerCase().includes(text.toLowerCase())) return;
    console.log("Retrying incomplete emulator keyboard input");
  }
  throw Error("Emulator did not enter expected text");
}
function account(alias) {
  const id = db.account("fixture",alias,alias).id;
  const {access} = db.register(id,{id:randomUUID(),publicKey:new Uint8Array(32),counter:0},"emulator").tokens;
  return {id,access,session:db.state(access).session};
}
try {
  lab = await listenLab({fixture:true,alpha1:true,path,port:4184,watchTimeout:2500},{},{});
  lab.server.on("request",(req,res)=>{
    if (req.url==="/v1/alpha/phone") {
      const kind=req.headers.authorization ? "linked" : "pair";
      res.on("finish",()=>console.log("Phone HTTP",kind,res.statusCode));
    }
  });
  const a = account("Rokib"), b = account("Nila");
  const {token} = db.mutate(a.access,{op:"invite"});
  db.mutate(b.access,{op:"accept",code:token});
  const room = randomUUID();
  const peer = data=>db.deliver(b.access,{session:b.session,room,...data});
  peer({op:"create",members:[a.id]});
  const publish = text=>peer({op:"send",rev:1,clientId:randomUUID(),payload:Buffer.from(text).toString("base64url")});
  publish("OrbitInbox");
  await adb("reverse","tcp:4184","tcp:4184");
  await adb("install","-r","ORBIT-Alpha-USB.apk");
  await shell("settings","put","secure","show_ime_with_hard_keyboard","0");
  await shell("am","start","-W","-n",app+"/dev.orbit.friends.orbit.MainActivity");
  await find("pairing screen",/Link your phone/);
  console.log("PASS installed APK boots to USB pairing");
  const {code} = db.phone.manage(a.access,{op:"issue",session:a.session});
  await type(code.toLowerCase());
  console.log("PASS pairing field contains the issued code");
  await adb("reverse","tcp:4184","tcp:4184");
  assert.ok((await adb("reverse","--list")).includes("tcp:4184 tcp:4184"));
  await tap("link",/Link phone/);
  await tap("direct thread",/Nila/);
  await find("first message",/OrbitInbox/);
  console.log("PASS USB pairing and inbound history");
  await type("orbitandroid");
  await tap("send",/="Send"/);
  const until = Date.now()+25000;
  while (Date.now()<until && !peer({op:"sync",after:1,limit:10}).events.length) await sleep(500);
  const events = peer({op:"sync",after:1,limit:10}).events;
  assert.equal(events.length,1);
  assert.equal(events[0].sender,a.id);
  assert.equal(Buffer.from(events[0].payload,"base64url").toString(),"orbitandroid");
  publish("OrbitAnswer");
  await find("live reply",/OrbitAnswer/);
  console.log("PASS Android send and live peer response");
  db.phone.manage(a.access,{op:"disconnect",session:a.session});
  await find("return to pairing",/Phone disconnected/);
  console.log("PASS revoked session exits chat");
} finally {
  await shell("am","force-stop",app).catch(()=>{});
  await adb("reverse","--remove","tcp:4184").catch(()=>{});
  if (lab) {
    lab.server.closeAllConnections();
    await new Promise(resolve=>lab.server.close(resolve));
  }
  db.close();
  rmSync(dir,{recursive:true,force:true});
}
