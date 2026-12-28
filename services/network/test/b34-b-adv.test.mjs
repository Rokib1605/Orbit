// B34-B adversarial BD1-BD6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { watchers } from "../../alpha/watch.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { store } from "../../identity/store.mjs";
import { fixture } from "../../identity/fixture.mjs";
import { installDelivery } from "../../alpha/delivery.mjs";

test("BD1 watcher finish survives a throwing response.off", async () => {
  // finish() deleted the entry and cleared the timer, then
  // response.off() threw before resolve() ran: the wait promise
  // never settled and notify() aborted before waking later
  // watchers (verified). A broken listener-removal must not
  // strand the waiter or its peers.
  const w = watchers(50);
  let state = { changed: false };
  const response = () => {
    let offCalls = 0;
    return {
      once() {}, destroyed: false,
      off() { if (++offCalls === 1) throw new Error("off_broken"); },
    };
  };
  const first = w.wait("s1", () => state, response());
  const second = w.wait("s2", () => state, response());
  assert.equal(w.size, 2);
  state = { changed: true };
  let notifyError = null;
  try { w.notify(); } catch (e) { notifyError = e; }
  // Race a deadline so the pre-fix stranded promise fails the
  // test instead of hanging the runner.
  const settled = await Promise.race([
    Promise.all([first, second]),
    new Promise((r) => setTimeout(() => r(null), 300)),
  ]);
  assert.equal(notifyError, null);
  assert.deepEqual(settled, [{ changed: true }, { changed: true }]);
  assert.equal(w.size, 0);
});

test("BD2 push register snapshots provider/token before any await", async () => {
  // data.provider was re-read inside the transaction after
  // await resolve(), and data.token was read once for the shape
  // check and again for hashing: a getter/mutation between the
  // reads stored an unvalidated provider and the hash of a
  // different token than the one validated (verified).
  const queries = [];
  const data = { provider: "fcm" };
  let tokenReads = 0;
  Object.defineProperty(data, "token", {
    get: () => (++tokenReads === 1
      ? "a".repeat(32) : "b".repeat(32)),
  });
  const database = {
    transaction: async (fn) => fn({
      query: async (_sql, params) => {
        queries.push(params);
        return { rows: [], rowCount: 1 };
      },
    }),
  };
  const resolve = async () => {
    data.provider = "x".repeat(500); // mutate across the await
    return { deviceId: "d1", accountId: "a1" };
  };
  const api = pushTokens(database, resolve);
  const result = await api.register("access", data);
  assert.deepEqual(result, { provider: "fcm", registered: true });
  const expectedHash = createHash("sha256")
    .update("a".repeat(32)).digest("base64url");
  assert.ok(queries.flat().includes(expectedHash),
    "hash of the validated token");
  assert.ok(queries.flat().includes("fcm"));
  assert.ok(!queries.flat().includes("x".repeat(500)),
    "mutated provider never reaches the query");
  // unregister snapshots the same way.
  queries.length = 0;
  const data2 = { provider: "apns" };
  const api2 = pushTokens(database, async () => {
    data2.provider = "y".repeat(500);
    return { deviceId: "d1", accountId: "a1" };
  });
  assert.deepEqual(await api2.unregister("access", data2),
    { provider: "apns", registered: false });
  assert.deepEqual(queries, [["d1", "apns"]]);
});

test("BD3 object-store refuses shapeless args/proxy bytes cleanly", async () => {
  // put(null)/get(null)/remove("x") destructured-threw a
  // TypeError, and a Proxy around a Uint8Array passed instanceof
  // then threw a TypeError out of the intrinsic byteLength
  // getter (verified) -- neither is the pinned invalid_request
  // NetworkFailure every other refusal uses.
  const accountId = uuid();
  const sha256 = createHash("sha256")
    .update(new Uint8Array([1])).digest("base64url");
  const store = syntheticObjectStore({ mode: "lab" });
  const invalid = (e) => e.code === "invalid_request";
  await assert.rejects(store.put(null), invalid);
  await assert.rejects(store.get(null), invalid);
  await assert.rejects(store.remove("x"), invalid);
  await assert.rejects(store.put({ accountId, blobRef: "blobref0",
    sha256, sizeBytes: 1,
    bytes: new Proxy(new Uint8Array([1]), {}) }), invalid);
  // A conforming put/get still works.
  await store.put({ accountId, blobRef: "blobref0", sha256,
    sizeBytes: 1, bytes: new Uint8Array([1]) });
  assert.deepEqual(
    [...await store.get({ accountId, blobRef: "blobref0", sha256 })],
    [1]);
});

test("BD4 identity store refuses shapeless tokens/data cleanly", () => {
  // actor(123)/rotate({}) reached createHash().update() and
  // threw an opaque TypeError instead of 401 sign_in, an
  // unbounded token string was hashed whole, and
  // mutate(access, null) destructured-threw (verified).
  const s = store();
  try {
    const user = s.account("https://orbit.invalid", "Rokib", "Rokib");
    const { tokens } = s.register(user.id,
      { id: "cred1", publicKey: new Uint8Array([1, 2]), counter: 0 },
      "Browser");
    const signIn = (e) => e.status === 401 && e.message === "sign_in";
    assert.throws(() => s.actor(123), signIn);
    assert.throws(() => s.actor({}), signIn);
    assert.throws(() => s.actor("x".repeat(100_000)), signIn);
    assert.throws(() => s.rotate({}), signIn);
    assert.throws(() => s.rotate(123), signIn);
    assert.throws(() => s.mutate(tokens.access, null),
      (e) => e.status === 400);
    assert.throws(() => s.mutate(tokens.access, "logout"),
      (e) => e.status === 400);
    // Conforming paths unchanged.
    assert.equal(s.state(tokens.access).status, "trusted");
    assert.ok(s.rotate(tokens.refresh).access);
  } finally {
    s.close();
  }
});

test("BD5 fixture redirect validates params and redirect_uri", async () => {
  // redirect() trusted params wholesale: an arbitrary
  // https://evil.example redirect_uri received a live code,
  // a missing state was coerced to "undefined", and null params
  // threw a TypeError (verified). The fixture is synthetic, but
  // provider.mjs G11 already pins this contract for every other
  // caller; the stub itself must not be an open redirect.
  const f = await fixture("orbit-local", "https://orbit.invalid");
  const params = {
    redirect_uri: "https://client.invalid/orbit/callback",
    state: "state-1", nonce: "nonce-1", code_challenge: "chal-1",
  };
  assert.throws(() => f.redirect(
    { ...params, redirect_uri: "https://evil.example/cb" }, "Rokib"));
  assert.throws(() => f.redirect(
    { ...params, redirect_uri: "javascript:alert(1)" }, "Rokib"));
  assert.throws(() => f.redirect(
    { ...params, redirect_uri: "http://evil.example/cb" }, "Rokib"));
  assert.throws(() => f.redirect(
    { redirect_uri: params.redirect_uri }, "Rokib"));
  assert.throws(() => f.redirect(null, "Rokib"),
    (e) => e.status === 403);
  // The two legitimate shapes still work: the fixture
  // enrollment redirect and the identity-lab loopback callback.
  const url = new URL(f.redirect(params, "Rokib"));
  assert.equal(url.origin + url.pathname,
    "https://client.invalid/orbit/callback");
  assert.equal(url.searchParams.get("state"), "state-1");
  assert.ok(url.searchParams.get("code"));
  const local = new URL(f.redirect(
    { ...params, redirect_uri: "http://localhost:4182/callback" },
    "Nila"));
  assert.equal(local.origin, "http://localhost:4182");
  assert.ok(local.searchParams.get("code"));
});

test("BD6 alpha delivery refuses a broken clock on send", () => {
  // send stamped the event with now() unchecked: a NaN/fractional
  // clock stored at=NaN (SQLite binds it NULL against NOT NULL,
  // an opaque constraint abort of the whole transaction) or a
  // fractional/negative stamp that ordering/unread logic never
  // expects (verified with stub deps). Fail closed before any
  // write, like transfer.mjs nowMs.
  const room = uuid(), uid = uuid();
  const make = (now, writes) => installDelivery({
    db: { exec() {} },
    get: (sql) => sql.includes("alpha_rooms")
      ? { id: room, kind: "group", owner: uid, rev: 1, seq: 0, closed: 0 }
      : undefined,
    all: () => [],
    run: (...args) => { writes.push(args); return { changes: 1 }; },
    check: (ok, status = 403, code = "unavailable") => {
      if (!ok) { const e = new Error(code); e.status = status; throw e; }
    },
    actor: () => ({ uid, sid: "sess1" }),
    now,
    tx: (fn) => fn(),
  });
  const data = { op: "send", session: "sess1", room, rev: 1,
    clientId: uuid(),
    payload: Buffer.from("hi").toString("base64url") };
  for (const bad of [() => NaN, () => 1.5, () => -1, () => "now"]) {
    const writes = [];
    assert.throws(() => make(bad, writes)("access", data),
      (e) => e.status === 500 && e.message === "unavailable");
    assert.deepEqual(writes, [], "no write on a broken clock");
  }
  const writes = [];
  const result = make(() => 1_700_000_000_000, writes)("access", data);
  assert.equal(result.event.at, 1_700_000_000_000);
  assert.equal(result.event.seq, 1);
  assert.equal(writes.length, 2);
});
