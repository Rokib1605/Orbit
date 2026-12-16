import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { identity } from "../services/identity/server.mjs";
const { server, origin } = await identity({ fixture: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
});
const errors = [];
async function open(width) {
  const page = await browser.newPage({ viewport: { width, height: 760 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  const session = await page.context().newCDPSession(page);
  await session.send("WebAuthn.enable");
  await session.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "usb",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto(origin);
  return page;
}
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const tap = (page, name) => btn(page, name).click();
async function enroll(page, name, label, existing = false) {
  await tap(page, name);
  await page.getByLabel("Device name").fill(label);
  await tap(page, existing ? "Add a new passkey" : "Create passkey");
}
async function shot(page, name) {
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  if (process.env.SCREENSHOTS)
    await page.screenshot({
      path: process.env.SCREENSHOTS + "/" + name + ".png",
      fullPage: true,
    });
}
try {
  const laptop = await open(1280),
    phone = await open(360),
    friend = await open(390);
  await btn(laptop, "Rokib").waitFor();
  await shot(laptop, "accounts");
  await enroll(laptop, "Rokib", "Home computer");
  await btn(laptop, "Friends").waitFor();
  // A stale tab must not perform a mutation under another active sign-in.
  assert.equal(
    await laptop.evaluate(
      async () =>
        (
          await fetch("/action", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ op: "invite", session: "outdated" }),
          })
        ).status,
    ),
    409,
  );
  await laptop.context().clearCookies({ name: "__Host-orbit-fixture-access" });
  await laptop.reload();
  await btn(laptop, "Friends").waitFor();
  await enroll(phone, "Rokib", "New phone", true);
  const code = await phone.locator("output").innerText();
  assert.match(code, /^[0-9]{6}$/);
  assert.equal(await btn(phone, "Friends").count(), 0);
  await tap(laptop, "Review");
  await shot(laptop, "review");
  await laptop.getByLabel("Six-digit code").fill("000000");
  await tap(laptop, "Approve device");
  await laptop.getByRole("alert").waitFor();
  await laptop.getByLabel("Six-digit code").fill(code);
  await tap(laptop, "Approve device");
  await btn(phone, "Friends").waitFor();
  await shot(phone, "trusted");
  console.log(
    "PASS real WebAuthn browser flow with virtual authenticators, denial, pairing and 360px rendering",
  );
  await tap(phone, "Sign out");
  await tap(phone, "Rokib");
  await tap(phone, "Use existing passkey");
  await btn(phone, "Friends").waitFor();
  await enroll(friend, "Nila", "Tablet");
  await tap(friend, "Friends");
  await tap(phone, "Friends");
  await tap(phone, "Create invite");
  const token = await phone.getByLabel("Your invite").inputValue();
  await friend.getByLabel("Received an invite?").fill(token);
  await tap(friend, "Accept invite");
  await btn(friend, "Block").waitFor();
  await tap(friend, "Block");
  await btn(friend, "Unblock").waitFor();
  await tap(laptop, "Manage");
  await tap(laptop, "Revoke access");
  await btn(phone, "Rokib").waitFor();
  await laptop.reload();
  await btn(laptop, "Friends").waitFor();
  assert.equal(await btn(laptop, "Manage").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS returning sign-in, invite, block, remote revocation and session restoration",
  );
} catch (e) {
  for (const ctx of browser.contexts())
    for (const page of ctx.pages())
      console.error(
        "Page status",
        await page.locator("h1,[role=alert]").allTextContents(),
      );
  console.error(errors);
  throw e;
} finally {
  await browser.close();
  server.close();
}
