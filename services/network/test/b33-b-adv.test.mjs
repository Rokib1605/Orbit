// B33-B adversarial BC1-BC6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { syntheticObjectStore } from "../object-store.mjs";
import { watchers } from "../../alpha/watch.mjs";
import { timedFetch } from "../../identity/idp-fetch.mjs";
import { installPhone } from "../../alpha/phone.mjs";
import { attributeSource } from "../source-attribution.mjs";
import { migrate } from "../database.mjs";

test("BC1 object-store quota uses the copied bytes, not a lying length", async () => {
  // A Uint8Array subclass whose length getter under-reported on
  // the total-accounting access stored 4 bytes charged as 1, so
  // a second 4-byte blob fit under a 5-byte cap (verified).
  const accountId = uuid();
  const sha256 = createHash("sha256")
    .update(new Uint8Array([1, 2, 3, 4])).digest("base64url");
  let accesses = 0;
  class Evil extends Uint8Array {
    get length() { return ++accesses === 8 ? 1 : 4; }
  }
  const store = syntheticObjectStore(
    { mode: "lab", maxTotalBytes: 5, maxBlobs: 10 });
  const put = await store.put({ accountId, blobRef: "blobref0",
    sha256, sizeBytes: 4, bytes: new Evil([1, 2, 3, 4]) });
  assert.equal(put.sizeBytes, 4);
  await assert.rejects(store.put({ accountId, blobRef: "blobref1",
    sha256, sizeBytes: 4, bytes: new Uint8Array([1, 2, 3, 4]) }),
    (e) => e.code === "rate_limited");
  assert.equal(
    (await store.get({ accountId, blobRef: "blobref0", sha256 })).length, 4);
});

test("BC2 watchers refuse shapeless snapshot/response without leaking", async () => {
  // A response without once/off threw inside the promise
  // executor after the entry and timer were armed, holding a
  // watcher slot until timeout; a null snapshot threw opaque.
  const w = watchers(60_000);
  assert.throws(
    () => w.wait("s", () => ({ changed: false }), {}),
    (e) => e.status === 400);
  assert.equal(w.size, 0);
  assert.throws(
    () => w.wait("s", () => null, { once() {}, off() {} }),
    (e) => e.status === 400);
  assert.equal(w.size, 0);
  // A normal watcher still wakes on notify and frees its slot.
  let state = { changed: false };
  const pending = w.wait("s", () => state,
    { once() {}, off() {}, destroyed: false });
  assert.equal(w.size, 1);
  state = { changed: true };
  w.notify();
  assert.deepEqual(await pending, { changed: true });
  assert.equal(w.size, 0);
});

test("BC3 timedFetch rejects shapeless options instead of throwing sync", async () => {
  // signal:123 threw synchronously out of AbortSignal.any and
  // string/array opts spread into the fetch call; a fetch-shaped
  // function must reject, and never call through shapeless opts.
  let calls = 0;
  const f = timedFetch(async (url, opts) => {
    calls++;
    return { url, signal: opts.signal instanceof AbortSignal };
  }, 1000);
  for (const opts of [{ signal: 123 }, "abc", ["x"], 42, null]) {
    const p = f("https://idp.invalid/token", opts);
    assert.equal(typeof p.then, "function");
    await assert.rejects(p, TypeError);
  }
  assert.equal(calls, 0);
  const syncThrow = timedFetch(() => { throw new Error("boom"); }, 1000);
  await assert.rejects(syncThrow("https://idp.invalid/token"), /boom/);
  assert.deepEqual(await f("https://idp.invalid/token"),
    { url: "https://idp.invalid/token", signal: true });
  const caller = new AbortController();
  assert.equal(
    (await f("https://idp.invalid/token", { signal: caller.signal })).signal,
    true);
});

test("BC4 alpha phone refuses shapeless data with 400, not TypeError", () => {
  // manage/redeem/control dereferenced data before shape checks,
  // so null data was an opaque TypeError (500-class) and an
  // array/string read as session_changed instead of invalid.
  class Rejected extends Error {
    constructor(status, code) { super(code); this.status = status; }
  }
  const check = (ok, status = 403, code = "unavailable") => {
    if (!ok) throw new Rejected(status, code);
  };
  const phone = installPhone({
    db: { exec() {} },
    get: () => ({ sid: "s1", uid: "u1", alias: "A", expires: 2000 }),
    all: () => [], run: () => ({}), check,
    actor: () => ({ sid: "s1" }), now: () => 1000,
    tx: (fn) => fn(), digest: (x) => "d:" + x, secret: () => "tok",
    relationships: () => ({}), relationship: () => ({}),
  });
  for (const bad of [null, undefined, [], "x", 42]) {
    assert.throws(() => phone.manage("a", bad),
      (e) => e.status === 400 && e.message === "invalid_request");
    assert.throws(() => phone.redeem(bad),
      (e) => e.status === 400 && e.message === "invalid_request");
    assert.throws(() => phone.control("t", bad),
      (e) => e.status === 400 && e.message === "invalid_request");
  }
  assert.deepEqual(phone.manage("a", { session: "s1", op: "status" }),
    { linked: true, expires: 2000 });
});

test("BC5 forwarded chain is bounded before any join/split work", () => {
  // headerValue joined a raw array header first, coercing every
  // element (throwing toString escaped attributeSource), and an
  // over-long string chain was split/trimmed in full before the
  // 8-entry cap ran. Malformed/over-long falls back to socket.
  const trusted = new Set(["127.0.0.1"]);
  const evil = Array.from({ length: 9 },
    () => ({ toString() { throw new Error("joined"); } }));
  assert.deepEqual(
    attributeSource({ remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": evil } }, trusted),
    { source: "127.0.0.1", via: "socket", forwardedIgnored: true });
  assert.deepEqual(
    attributeSource({ remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "1.2.3.4,".repeat(200) + "5.6.7.8" } },
      trusted),
    { source: "127.0.0.1", via: "socket", forwardedIgnored: true });
  assert.deepEqual(
    attributeSource({ remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": ["203.0.113.9", "127.0.0.1"] } },
      trusted),
    { source: "203.0.113.9", via: "forwarded", forwardedIgnored: false });
});

test("BC6 migrate fails closed on a malformed applied-version row", async () => {
  // prior.rows was trusted by truthiness/length: rows:"x" (or a
  // row for the wrong version) skipped every migration and
  // migrate() resolved as if the schema were applied.
  const stub = (rowsFor) => {
    let queries = 0;
    return { queries: () => queries,
      transaction: async (fn) => fn({ query: async (sql, args) => {
        queries++;
        return sql.includes("WHERE version=$1")
          ? { rows: rowsFor(args[0]) } : { rows: [] };
      } }) };
  };
  await assert.rejects(migrate(stub(() => "x")),
    /migration_state_invalid/);
  await assert.rejects(migrate(stub(() => [{ version: 999 }])),
    /migration_state_invalid/);
  await assert.rejects(migrate(stub(() => [{ version: 1 }, { version: 1 }])),
    /migration_state_invalid/);
  const applied = stub((v) => [{ version: v }]);
  await migrate(applied);
  assert.equal(applied.queries(), 89); // B97-B +1 ALTER checksum column // +086 (B63-B) // +085 double-lock (B62-B) // +084 xg-gates (B61-B, pin missed in merge; B62-A) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055..058 (B53-B) // +053/+054 (B52-B) // +051/+052 (B51-B) // +050 (B50-B) // +048/+049 (B49-B) // lock + create + 47 checks (+046/+047 B48-B) (+044/+045 B47-B) (+042/+043 B46-B) (+041 claim-cover B45-B) (035 reactions B40-B, 036 branches B41-B, 037 push vault B41-C, 038 fair meet B42-B, 039 date keeper B43-B, 040 since-left B44-B)
  const fresh = stub(() => []);
  await migrate(fresh);
  assert.ok(fresh.queries() > 52);
});
