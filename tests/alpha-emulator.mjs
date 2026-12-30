// Run only on an isolated CI emulator. Exercise the same APK that gets uploaded.
// Never print the UI hierarchy, a pairing code, or a credential.
import { encode } from "../apps/web/src/alpha/client.mjs";
import { planText, project, proposal } from "../apps/web/src/alpha/plan.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
let foreground = "";
async function hierarchy(retry=0) {
  const xml=await adb("exec-out","uiautomator","dump","/dev/tty").catch(()=>"");
  const nodes=(xml.match(/<node [^>]*>/g) || []).map(node=>
    node.replace(/&#(x[0-9a-f]+|[0-9]+);/gi,(_,n)=>String.fromCodePoint(
      n[0].toLowerCase()==="x" ? parseInt(n.slice(1),16) : Number(n))));
  foreground=nodes[0]?.match(/package="([a-zA-Z0-9._]+)"/)?.[1] ?? "no hierarchy";
  // Slow cold starts can produce an Android System "Wait" dialog above
  // the app. Keep the app running. Never approve permissions here.
  const wait=nodes.find(x=>x.includes('package="android"') &&
    x.includes('resource-id="android:id/aerr_wait"'));
  if (wait) {
    const pos=wait.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (pos) {
      const [a,b,c,d]=pos.slice(1).map(Number);
      await shell("input","tap",String((a+c)>>1),String((b+d)>>1));
    }
  }
  if (foreground==="android" && retry<3) {
    const resources=nodes.map(n=>n.match(/resource-id="android:id\/([a-zA-Z_]+)"/)?.[1]).filter(Boolean);
    console.log("Waiting for Android window",resources.slice(-6).join(","));
    // Back dismisses a system hint without selecting or granting anything.
    if (!wait && retry===1 && resources.includes("button2")) {
      await shell("input","keyevent","KEYCODE_BACK");
    }
    await sleep(900);
    return hierarchy(retry+1);
  }
  return nodes.filter(x=>x.includes('package="'+app+'"'));
}
async function launch() {
  await shell("input","keyevent","KEYCODE_WAKEUP");
  await shell("wm","dismiss-keyguard");
  const result=await shell("am","start","-W","-n",app+"/dev.orbit.friends.orbit.MainActivity");
  if (/Error:|Error type/.test(result)) throw Error("Android could not start MainActivity");
}

async function find(label,match,position) {
  const startup=label==="pairing screen";
  const until = Date.now()+(startup?110000:55000);
  let nodes = [], retries=0;
  while (Date.now()<until) {
    await sleep(600);
    nodes = await hierarchy();
    if (startup && !nodes.length && ++retries%4===0) {
      const running=(await shell("pidof",app).catch(()=>"")).trim();
      console.log("Waiting for first screen",foreground,running?"running":"stopped");
      if (!running) throw Error("App exited before pairing");
      await launch();
    }
    // Some Android versions expose Flutter icon tooltips only to TalkBack.
    // Locate the adjacent action on the composer row in that case.
    const field = nodes.find(n=>n.includes('class="android.widget.EditText"'));
    const button = label==="send" && field && nodes.find(n=>{
      const box = node=>(node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) || []).slice(1).map(Number);
      const [,top,right,bottom] = box(field);
      const [x,y,,end] = box(n);
      // The reply banner has its own action on the right. Only the Send
      // button is centred alongside this single-line draft.
      const centre = (y+end)/2;
      return n.includes('clickable="true"') && x>=right && centre>=top && centre<=bottom;
    });
    for (const node of nodes) {
      if (button ? node!==button : !match.test(node)) continue;
      const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bounds) continue;
      const [l,t,r,b] = bounds.slice(1).map(Number);
      if (r>l && b>t) {
        const point=position ? position(l,t,r,b) : [(l+r)/2,(t+b)/2];
        return point.map(n=>String(Math.floor(n)));
      }
    }
    if (nodes.some(n=>/Cannot link/.test(n))) throw Error("Phone connection or storage failure");
    if (nodes.some(n=>/Invalid or expired/.test(n))) throw Error("Code rejected");
  }
  const classes = [...new Set(nodes.map(n=>n.match(/class="([\w.]+)"/)?.[1]))];
  throw Error("Could not find "+label+" in "+foreground+" with "+nodes.length+" app nodes, classes "+classes.join(","));
}
const tap = async (label,pattern) => shell("input","tap",...await find(label,pattern));
async function editor() {
  for (let i=0;i<3;i++) {
    const field=(await hierarchy()).find(n=>n.includes('class="android.widget.EditText"'));
    if (field) return field;
    await sleep(800);
  }
}
async function focusEditor(pairing=false) {
  // Android 14 can report a stale focus bit. Verify a real keystroke
  // before starting the short lifetime of the one-use fixture code.
  for (let attempt=0;attempt<6;attempt++) {
    if (attempt && pairing && attempt%2===0) {
      await shell("am","force-stop",app);
      await launch();
      await find("pairing screen",/Link your phone/);
    }
    const [x,y]=await find("input",/class="android.widget.EditText"/);
    await shell("input","tap",x,y);
    await sleep(1000);
    const ready = await editor();
    if (!ready) continue;
    if (!pairing) return;
    await shell("input","keyevent","KEYCODE_7");
    await sleep(700);
    const field=await editor();
    const marker=/(?:text|content-desc)="[^"]*7/;
    const entered=field && marker.test(field);
    if (field) await shell("input","keyevent","KEYCODE_MOVE_END",...Array(6).fill("KEYCODE_DEL"));
    if (entered) {
      await sleep(500);
      const cleared=await editor();
      if (cleared && !marker.test(cleared)) {
        console.log("PASS pairing field accepts and clears input");
        return;
      }
    }
    console.log("Waiting for editable pairing field",x,y,foreground,!!field,field?.includes('focused="true"'));
  }
  throw Error("Could not verify pairing field text entry");
}
async function type(text) {
  const target=text.toLowerCase();
  for (let attempt=0;attempt<4;attempt++) {
    if (attempt) {
      await focusEditor();
      await shell("input","keyevent","KEYCODE_MOVE_END");
      await shell("input","keyevent",...Array(24).fill("KEYCODE_DEL"));
      await sleep(600);
    }
    if (attempt===0) await shell("input","text",target);
    else await shell("input","keyevent",...[...target].map(c=>"KEYCODE_"+c.toUpperCase()));
    // An empty hierarchy can mean a busy emulator. Never type twice on a single stale dump.
    for (let sample=0;sample<3;sample++) {
      await sleep(800);
      const field=await editor();
      if (field?.toLowerCase().includes(target)) return;
      if (sample===2) console.log("Retrying emulator input",field?"editor visible":"no editor",foreground);
    }
  }
  throw Error("Emulator did not enter expected text");
}
// Capture only synthetic chats after successful pairing. Never capture the code field.
async function capture(view) {
  let nodes=await hierarchy();
  for (let i=0;i<3 && !nodes.length;i++) nodes=await hierarchy();
  if (!nodes.length || nodes.some(n=>/Link your phone|Phone pairing code/.test(n))) {
    throw Error("Unexpected screen during post-link check");
  }
  const {stdout}=await exec("adb",["exec-out","screencap","-p"],{
    encoding:"buffer",maxBuffer:8*1024*1024,timeout:15000,
  });
  assert.equal(stdout.subarray(1,4).toString(),"PNG");
  writeFileSync("M02-"+view+".png",stdout);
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
  const original = publish("OrbitInbox").event;
  await adb("reverse","tcp:4184","tcp:4184");
  await adb("install","-r","ORBIT-Alpha-USB.apk");
  await shell("settings","put","secure","show_ime_with_hard_keyboard","0");
  await launch();
  try {
    await find("pairing screen",/Link your phone/);
  } catch (error) {
    // No link code has been generated at this point.
    const recent=await adb("logcat","-d","-t","300","flutter:E","AndroidRuntime:E","*:S").catch(()=>"");
    console.error(recent.split("\n").filter(x=>x.includes("Exception") || x.includes("Error")).slice(-5));
    throw error;
  }
  console.log("PASS installed APK boots to USB pairing");
  await focusEditor(true);
  const {code} = db.phone.manage(a.access,{op:"issue",session:a.session});
  await type(code.toLowerCase());
  console.log("PASS pairing field contains the issued code");
  await adb("reverse","tcp:4184","tcp:4184");
  assert.ok((await adb("reverse","--list")).includes("tcp:4184 tcp:4184"));
  await tap("link",/Link phone/);
  await find("M02 navigation",/Spaces/);
  await find("live preview",/OrbitInbox/);
  await capture("inbox");
  await tap("direct thread",/Nila/);
  await find("thread composer",/class="android.widget.EditText"/);
  for (let i=0;i<3;i++) {
    // Flutter can expose a full-width semantics row that includes the day
    // divider. The incoming DM itself sits along its lower left edge.
    const [x,y] = await find("first message",/OrbitInbox/,(l,t,r,b)=>[
      l+Math.min((r-l)/2,[92,68,118][i]),
      b-Math.min((b-t)/2,[70,46,88][i]),
    ]);
    console.log("Swiping the incoming bubble",x,y);
    await shell("input","swipe",x,y,String(Math.min(700,Number(x)+280)),y,"360");
    await sleep(1100);
    if ((await hierarchy()).some(n=>/Reply to Nila/.test(n))) break;
  }
  await find("swipe reply preview",/Reply to Nila/);
  console.log("PASS USB pairing and inbound history");
  await focusEditor();
  await type("orbitandroid");
  await find("reply still attached",/Reply to Nila/);
  const sendPoint = await find("send",/="Send"/);
  console.log("Sending from the composer",...sendPoint);
  await shell("input","tap",...sendPoint);
  const until = Date.now()+25000;
  while (Date.now()<until && !peer({op:"sync",after:1,limit:10}).events.length) await sleep(500);
  const events = peer({op:"sync",after:1,limit:10}).events;
  if (!events.length) {
    const nodes=await hierarchy();
    console.log("Send state",{
      preview:nodes.some(n=>n.includes("Reply to Nila")),
      draft:nodes.some(n=>n.includes("android.widget.EditText") && n.includes("orbitandroid")),
      queued:nodes.some(n=>n.includes("Queued")),
      failed:nodes.some(n=>/Could not queue|Retry|Review required/.test(n)),
    });
  }
  assert.equal(events.length,1);
  assert.equal(events[0].sender,a.id);
  assert.equal(Buffer.from(events[0].payload,"base64url").toString(),"orbitandroid");
  assert.equal(events[0].reply,original.id);
  console.log("PASS swipe reply points to the correct server message");
  peer({op:"heart",message:events[0].id,rev:1,active:true});
  // MA67 intentionally hides the visual glyph from Android accessibility.
  // Match the actual message and its announced reaction count in one node.
  await find("incoming heart on sent reply",/(?:text|content-desc)="[^"]*\borbitandroid\b[^"]*\b1 heart\b/);
  publish("OrbitAnswer");
  await find("live reply",/OrbitAnswer/);
  await capture("conversation");
  console.log("PASS M02 navigation, Android send and live peer response");
  // Plan an event as a second user while the phone has a direct chat open.
  const c=account("Maya");
  const invite=db.mutate(b.access,{op:"invite"});
  db.mutate(c.access,{op:"accept",code:invite.token});
  const group=peer({op:"create",room:randomUUID(),members:[a.id,c.id]});
  const meetup=proposal("Friday at the lake",Date.now()+3600000,Date.now());
  peer({op:"send",room:group.room,rev:1,clientId:randomUUID(),payload:encode(planText(meetup))});
  await shell("input","keyevent","KEYCODE_BACK");
  await sleep(1200);
  if (!(await hierarchy()).some(n=>n.includes("Spaces"))) {
    await shell("input","keyevent","KEYCODE_BACK");
  }
  await tap("M02 Spaces",/Spaces/);
  await find("shared meetup",/Friday at the lake/);
  // MA67 merges the meetup-specific accessible action and excludes the
  // visual RSVP label. Target this exact plan, then its exact yes choice.
  await tap("open RSVP for Friday at the lake",/(?:text|content-desc)="Join Friday at the lake"/);
  await tap("respond to meetup",/(?:text|content-desc)="Going"/);
  await find("updated attendance for Friday at the lake",/(?:text|content-desc)="[^"]*Friday at the lake[^"]*\b2 going\b/);
  const history=peer({op:"sync",room:group.room,after:0,limit:10}).events;
  assert.equal(project(history,group,Date.now()).plan.votes.get(a.id),"yes");
  await capture("spaces");
  await tap("group in Spaces", /Nila, Maya|Maya, Nila/);
  peer({op:"send",room:group.room,rev:1,clientId:randomUUID(),payload:encode("শুক্রবার দেখা হবে 🌅")});
  await find("Bangla group message",/শুক্রবার/);
  await capture("group");
  console.log("PASS linked group thread renders a live Bangla message");
  console.log("PASS M02 Spaces sends an RSVP recognized by the web client");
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
