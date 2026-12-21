import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const routes = ["corecrypto.js", "worker.js", "core_crypto_ffi.wasm"];
const server = createServer((req, res) => {
  const name = req.url.slice(1);
  if (!name) {
    res.setHeader("Content-Type", "text/html");
    return res.end("<!doctype html><title>ORBIT test</title>");
  }
  if (!routes.includes(name) && name !== "client.mjs") {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader(
    "Content-Type",
    name.endsWith("wasm") ? "application/wasm" : "text/javascript",
  );
  res.end(
    readFileSync(
      new URL(
        name === "client.mjs"
          ? name
          : "node_modules/@wireapp/core-crypto/dist/" + name,
        import.meta.url,
      ),
    ),
  );
});
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
});
try {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const open = async () => {
    const page = await browser.newPage(),
      id = randomUUID();
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.evaluate(async () => {
      await import("/client.mjs");
    });
    const cmd = (op, arg) =>
      page.evaluate(([op, arg]) => window.probe[op](arg), [op, arg]);
    await cmd("init", id);
    return {
      cmd,
      id,
      reload: async () => {
        await page.reload();
        await page.evaluate(async () => {
          await import("/client.mjs");
        });
        await cmd("resume", id);
      },
    };
  };
  const [a, b, c] = await Promise.all([open(), open(), open()]);
  await a.cmd("create");
  const initial = await a.cmd(
    "add",
    await Promise.all([b.cmd("offer"), c.cmd("offer")]),
  );
  await Promise.all([b.cmd("join", initial.welcome), c.cmd("join", initial.welcome)]);
  const value = "শুক্রবার • " + randomUUID();
  const packet = await a.cmd("send", value);
  assert(!Buffer.from(packet).includes(value));
  for (const peer of [b, c]) assert((await peer.cmd("read", packet)) === value);
  await assert.rejects(b.cmd("read", packet));
  console.log(
    "PASS three isolated clients exchange an MLS message and reject replay",
  );
  const delayed = await a.cmd("send", "offline-" + value);
  await b.reload();
  assert(await b.cmd("exists"));
  assert((await b.cmd("read", delayed)) === "offline-" + value);
  await assert.rejects(b.cmd("read", packet));
  console.log(
    "PASS reload with wrapped database key, delayed delivery and replay protection across reload",
  );
  const before = await a.cmd("epoch");
  const commit = await a.cmd("remove", c.id);
  await b.cmd("read", commit);

  const after = await a.cmd("epoch");
  assert.equal(BigInt(before) + 1n, BigInt(after));
  assert.equal(await b.cmd("epoch"), after);
  const text = "next-" + randomUUID();
  const post = await b.cmd("send", text);
  // Withhold the removal commit from C first. No new application plaintext may be returned.
  await assert.rejects(c.cmd("read", post));
  assert.equal(await c.cmd("epoch"), before);
  await c.cmd("read", commit);
  assert.equal(await c.cmd("exists"), false);
  await assert.rejects(c.cmd("read", post));
  await c.reload();
  assert.equal(await c.cmd("exists"), false);
  await assert.rejects(c.cmd("read", post));
  const corrupted = [...post];
  corrupted[corrupted.length - 1] ^= 1;
  await assert.rejects(a.cmd("read", corrupted));
  assert((await a.cmd("read", post)) === text);
  console.log(
    "PASS epoch transition, removed-client exclusion and altered ciphertext rejection",
  );
  // Late joining must not hand over historical application secrets.
  const d = await open();
  const oldWelcome = initial.welcome;
  await assert.rejects(d.cmd("join", oldWelcome));
  assert.equal(await d.cmd("exists"), false);
  const addition = await a.cmd("add", [await d.cmd("offer")]);
  await b.cmd("read", addition.commit);
  await d.cmd("join", addition.welcome);
  assert.equal(BigInt(await a.cmd("epoch")), BigInt(after) + 1n);
  assert.equal(await d.cmd("epoch"), await b.cmd("epoch"));
  for (const old of [packet, delayed, post])
    await assert.rejects(d.cmd("read", old));
  const first = "late-join-" + randomUUID();
  const second = "out-of-order-" + randomUUID();
  const firstPacket = await a.cmd("send", first);
  const secondPacket = await a.cmd("send", second);
  await assert.rejects(c.cmd("read", firstPacket));
  // A delayed packet within the same epoch remains readable after the later one.
  assert.equal(await d.cmd("read", secondPacket), second);
  await d.reload();
  assert.equal(await d.cmd("read", firstPacket), first);
  await assert.rejects(d.cmd("read", secondPacket));
  assert.equal(await b.cmd("read", firstPacket), first);
  assert.equal(await b.cmd("read", secondPacket), second);
  console.log(
    "PASS late join without historical plaintext, wrong welcome rejection, removed-client reload and out-of-order delivery",
  );

} finally {
  server.close();
  await browser.close();
}
