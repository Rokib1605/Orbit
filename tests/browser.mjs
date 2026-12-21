import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { pilot } from "../services/dev/server.mjs";
const server = pilot().listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const url = "http://127.0.0.1:" + server.address().port;
let browser;
const errors = [];
async function page(width, offline = false) {
  const p = await browser.newPage({
    viewport: { width, height: width === 360 ? 720 : 848 },
  });
  p.setDefaultTimeout(5000);
  p.on("pageerror", (e) => errors.push(e));
  await p.goto(
    offline ? new URL("../dist/ORBIT.html", import.meta.url).href : url,
  );
  await p.locator(".chat").first().waitFor();
  assert.equal(
    await p.evaluate(() => document.body.scrollWidth <= innerWidth),
    true,
  );
  return p;
}
const tap = (p, name) =>
  p.getByRole("button", { name, exact: true }).first().click();
const thread = (p, name) =>
  p
    .locator(".chat")
    .filter({ has: p.getByText(name, { exact: true }) })
    .first()
    .click();
const message = (p, txt) =>
  p.locator(".bubble").filter({ hasText: txt }).last();
async function send(p, text) {
  await p.locator("textarea").fill(text);
  await tap(p, "Send");
  await message(p, text).waitFor();
}
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    headless: true,
  });
  const a = await page(1360),
    b = await page(360);
  await tap(b, "Profile");
  await b.locator(".list button").filter({ hasText: "Nila" }).first().click();
  await b.getByText("Nila · Demo").waitFor();
  await thread(b, "Friday Adda");
  await send(a, "আসছি! See you soon.");
  await message(b, "আসছি!").waitFor();
  await message(b, "আসছি!").click();
  await tap(b, "Reply");
  await send(b, "See you there!");
  await message(a, "See you there!").locator("blockquote").waitFor();
  await tap(b, "Magic");
  await tap(b, "Meetup details");
  await tap(b, "Cancel RSVP");
  await a
    .locator("main .plan .stack svg")
    .nth(1)
    .waitFor({ state: "detached" });
  await tap(b, "Back to chats");
  await tap(b, "Direct");
  await thread(b, "Rokib");
  await send(b, "Direct message");
  await thread(a, "Nila");
  await message(a, "Direct message").waitFor();
  await a.reload();
  await thread(a, "Nila");
  await message(a, "Direct message").waitFor();
  await message(a, "Direct message").click();
  await tap(a, "Save to Moments");
  await tap(a, "Moments");
  await a.locator(".list").getByText("Direct message").waitFor();
  console.log(
    "PASS two sessions, group, Bangla, quoted reply, RSVP, direct, reload and save",
  );
  const f = await page(360, true);
  await thread(f, "Friday Adda");
  await f.locator("textarea").fill("unsent");
  await tap(f, "Back to chats");
  await thread(f, "Nila");
  assert.equal(await f.locator("textarea").inputValue(), "");
  await tap(f, "Back to chats");
  await thread(f, "Friday Adda");
  assert.equal(await f.locator("textarea").inputValue(), "unsent");
  await send(f, "ক".repeat(640));
  assert(
    await f.locator(".log").evaluate((e) => e.scrollWidth <= e.clientWidth),
  );
  await tap(f, "Search conversation");
  await f.getByLabel("Filter messages").fill("gate");
  await f.keyboard.press("Escape");
  await tap(f, "Back to chats");
  assert.equal(await f.locator(".chat").count(), 6);
  assert.deepEqual(errors, []);
  console.log(
    "PASS standalone, 360px layout, drafts, long Bangla, isolated search and keyboard dismiss",
  );
} finally {
  await browser?.close();
  server.close();
}
