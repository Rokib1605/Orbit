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
  await a.goto(origin);
  await tap(a,"Friends");
  await tap(a,"Block");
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
