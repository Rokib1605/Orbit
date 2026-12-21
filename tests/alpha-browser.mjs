import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { identity } from "../services/identity/server.mjs";

const { server, origin } = await identity({ fixture:true, alpha1:true });
let browser;
const faults = [];
const tap = (p,name) => p.getByRole("button",{name,exact:true}).click();
const wait = (p,name) => p.getByRole("button",{name,exact:true}).waitFor();
async function enroll(name,width) {
  const page = await browser.newPage({ viewport:{width,height:720} });
  page.setDefaultTimeout(14000);
  page.on("pageerror",(e) => faults.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator",{options:{
    protocol:"ctap2", transport:"usb", hasResidentKey:true, hasUserVerification:true,
    isUserVerified:true, automaticPresenceSimulation:true,
  }});
  await page.goto(origin);
  await tap(page,name);
  await tap(page,"Create passkey");
  await tap(page,"Friends");
  return page;
}
async function compose(page,text) {
  await page.getByRole("textbox",{name:"Message",exact:true}).fill(text);
  await tap(page,"Send ↑");
}
async function visible(page,text) {
  await page.locator("article p").filter({hasText:text}).first().waitFor();
}
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
  const a = await enroll("Rokib",1000);
  const b = await enroll("Nila",360);
  await tap(a,"Devices");
  await a.locator("summary").filter({hasText:"USB pairing"}).click();
  await tap(a,"Generate phone code");
  await a.getByRole("timer").waitFor();
  const code = (await a.getByLabel("Phone pairing code").innerText()).replaceAll(" ","");
  const phone = (body,bearer) => fetch(origin+"/v1/alpha/phone",{
    method:"POST",headers:{origin,"content-type":"application/json",
      ...(bearer ? {authorization:"Bearer "+bearer} : {})},body:JSON.stringify(body)
  });
  const link = await phone({op:"pair",code});
  assert.equal(link.status,200);
  const account = await link.json();
  assert.equal(account.alias,"Rokib");
  await a.getByText("Android linked",{exact:true}).waitFor();
  assert.equal(await a.getByLabel("Phone pairing code").count(),0);
  a.once("dialog",d=>d.dismiss());
  await tap(a,"Replace phone link");
  const mobile = async data=>{
    const response = await phone({...data,session:account.session},account.token);
    assert.equal(response.status,200);
    return response.json();
  };
  await tap(a,"Friends");
  await tap(a,"Create invite");
  const token = await a.getByLabel("Your invite").inputValue();
  await b.getByPlaceholder("Paste invite").fill(token);
  await tap(b,"Accept invite");
  await Promise.all([wait(a,"Block"),wait(b,"Block")]);
  await Promise.all([tap(a,"Open chats"),tap(b,"Open chats")]);
  await tap(a,"+ New chat");
  await a.getByRole("checkbox",{name:"Nila"}).check();
  await tap(a,"Start chat");
  await b.locator("nav button").filter({hasText:"Rokib"}).click();
  await compose(a,"চলো শুক্রবার 🥭");
  await visible(b,"চলো শুক্রবার 🥭");
  await tap(b,"Heart");
  await wait(a,"Heart, 1");
  await tap(b,"Remove heart, 1");
  await wait(a,"Heart");
  console.log("PASS shared heart, removal and unread state");
  await tap(b,"Mark as read");
  await a.getByText(/Read by 1/).waitFor();
  await tap(b,"Reply");
  await compose(b,"Yes, Friday!");
  await visible(a,"Yes, Friday!");
  assert.equal(await a.locator("blockquote").innerText(),"চলো শুক্রবার 🥭");
  await b.context().setOffline(true);
  await compose(b,"Queued on the phone");
  await b.getByText("Queued",{exact:true}).waitFor();
  await b.context().setOffline(false);
  await b.reload();
  await b.locator("nav button").first().click();
  await visible(a,"Queued on the phone");
  await visible(b,"Queued on the phone");
  for (const page of [a,b]) {
    assert.equal(await page.locator("article p").filter({hasText:"Queued on the phone"}).count(),1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  const {rooms} = await mobile({op:"list"});
  assert.equal(rooms.length,1);
  const {room,rev} = rooms[0];
  const {events} = await mobile({op:"sync",room,after:0});
  assert.equal(events.length,3);
  assert.equal(events[1].reply,events[0].id);
  const msg = {op:"send",room,rev,clientId:crypto.randomUUID(),reply:events[2].id,
    payload:Buffer.from("ফোন থেকে উত্তর").toString("base64url")};
  const receipt = await mobile(msg);
  assert.equal((await mobile(msg)).event.id,receipt.event.id);
  for (const page of [a,b]) {
    await visible(page,"ফোন থেকে উত্তর");
    assert.equal(await page.locator("article p").filter({hasText:"ফোন থেকে উত্তর"}).count(),1);
  }
  // Find both Bangla messages, keep just the inbound reply and jump back to it.
  await tap(a,"Find messages");
  await a.getByLabel("Search this chat").fill("থেকে");
  await a.locator("article.found p").filter({hasText:"ফোন থেকে উত্তর"}).waitFor();
  await a.locator("article.found").getByRole("button",{name:"Save",exact:true}).click();
  await a.getByLabel("Search this chat").fill("e");
  await a.getByText("2 of 2",{exact:true}).waitFor();
  await tap(a,"Earlier match");
  await a.locator("article.found p").filter({hasText:"Yes, Friday!"}).waitFor();
  await tap(a,"Later match");
  await a.locator("article.found p").filter({hasText:"Queued on the phone"}).waitFor();
  await a.getByLabel("Search this chat").fill("");
  await tap(a,"Saved");
  await a.locator("article.found p").filter({hasText:"ফোন থেকে উত্তর"}).waitFor();
  await tap(a,"Close search");
  await tap(b,"Find messages");
  await tap(b,"Saved");
  await b.getByText("No saved messages",{exact:true}).waitFor();
  await tap(b,"Close search");
  await tap(a,"Groups");
  await a.getByText("No matching chats",{exact:true}).waitFor();
  await tap(a,"Direct");
  await a.locator("nav button").filter({hasText:"Nila"}).waitFor();
  await tap(a,"All");
  console.log("PASS find, navigate, filter and keep personal bookmarks per tab");
  console.log("PASS phone history and a retried Bangla reply in both browsers");
  let previousToken = token;
  const peers = [b];
  await a.goto(origin);
  await tap(a,"Devices");
  await a.locator("summary").filter({hasText:"USB pairing"}).click();
  await a.getByText("Android linked",{exact:true}).waitFor();
  await tap(a,"Disconnect phone");
  await a.getByText("Android linked",{exact:true}).waitFor({state:"hidden"});
  assert.equal((await phone({op:"list",session:account.session},account.token)).status,401);
  console.log("PASS browser code, phone identity and immediate disconnect");
  await tap(a,"Friends");
  for (const name of ["Farhan","Maya","Ayan"]) {
    const friend = await enroll(name,390);
    await tap(a,"Create invite");
    await a.waitForFunction((last) => {
      const value = document.querySelector('input[aria-label="Your invite"]')?.value;
      return value && value !== last;
    },previousToken);
    previousToken = await a.getByLabel("Your invite").inputValue();
    await friend.getByPlaceholder("Paste invite").fill(previousToken);
    await tap(friend,"Accept invite");
    await wait(friend,"Block");
    await tap(friend,"Open chats");
    peers.push(friend);
  }
  await a.getByRole("button",{name:"Block",exact:true}).nth(3).waitFor();
  await tap(a,"Open chats");
  await tap(a,"+ New chat");
  for (const name of ["Nila","Farhan","Maya","Ayan"])
    await a.getByRole("checkbox",{name}).check();
  await tap(a,"Start chat");
  await tap(b,"Back to chats");
  await Promise.all(peers.map((p) => p.locator("nav button").filter({hasText:"5 people"}).click()));
  await tap(a,"+ Plan a meetup");
  await a.getByLabel("Meetup name").fill("শুক্রবারের আড্ডা");
  const when = new Date(Date.now()+86400000+6*3600000).toISOString().slice(0,16);
  await a.getByLabel("Date and time").fill(when);
  await tap(a,"Suggest plan");
  const openPlan = (p) => p.locator("#plan").filter({hasText:"শুক্রবারের আড্ডা"}).click();
  await openPlan(b);
  await tap(b,"Going");
  await visible(a,"RSVP · Going");
  await openPlan(a);
  await tap(a,"Confirm plan");
  await Promise.all([a,...peers].map((p) => p.locator("#plan").filter({hasText:"Confirmed"}).waitFor()));
  await openPlan(b);
  await tap(b,"Mute reminders");
  await openPlan(b);
  await wait(b,"Unmute reminders");
  await tap(b,"Close");
  await openPlan(a);
  a.once("dialog",(d) => d.accept());
  await tap(a,"Cancel plan");
  await Promise.all(peers.map((p) => wait(p,"+ Plan a meetup")));
  await tap(b,"Find messages");
  await b.getByLabel("Search this chat").fill("আড্ডা");
  await tap(a,"People");
  a.once("dialog",(d) => d.accept());
  await a.locator(".contact").filter({hasText:"Nila"}).getByRole("button",{name:"Remove"}).click();
  await b.getByText("This conversation is no longer available.").waitFor();
  assert.equal(await b.locator("#query").inputValue(),"");
  assert.equal(await b.locator("#lookup").isVisible(),false);
  assert.equal(await b.locator("#timeline article").count(),0);
  await b.locator("nav button").filter({hasText:"Direct"}).click();
  await visible(b,"Yes, Friday!");
  console.log("PASS five accounts, Dhaka plan, RSVP, confirm, mute, cancel and removal");
  await a.goto(origin);
  await tap(a,"Friends");
  await a.locator(".heading").filter({hasText:"Nila"}).getByRole("button",{name:"Block",exact:true}).click();
  await b.getByText("This conversation is no longer available.").waitFor();
  assert.equal(await b.locator("article").count(),0);
  assert.deepEqual(faults,[]);
  console.log("PASS two independent browsers, passkeys, live Bangla, reply, receipt, offline queue, reload, block");
} catch (error) {
  for (const ctx of browser?.contexts() || []) for (const page of ctx.pages())
    console.error("Alpha state",await page.locator("h1,#connection,[role=alert]").allTextContents());
  console.error(faults);
  throw error;
} finally {
  await browser?.close();
  server.close();
}
