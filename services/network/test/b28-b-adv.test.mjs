// B28-B adversarial AX1-AX6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, randomUUID as uuid } from "node:crypto";
import { notificationDispatcher } from "../notifications.mjs";
import { workers } from "../workers.mjs";
import { createNetworkServer } from "../http.mjs";
import { rpc } from "../rpc.mjs";
import { chatControls } from "../chat-controls.mjs";
import { enrollment } from "../enrollment.mjs";
import { testDatabase } from "./database-fixture.mjs";

test("AX1 concurrent duplicate dispatch is not suppressed by an unburned first attempt", async () => {
  // dispatch() burned the dedup key before the muted/quiet/target
  // checks and unburned on suppression, but a concurrent second
  // dispatch during those awaits already returned duplicate:true.
  // When the first attempt then unburned (quiet), the notification
  // was lost: nobody sent it and the second caller was told it was
  // a duplicate of a send that never happened.
  let quietCalls = 0;
  let releaseQuiet;
  const quietGate = new Promise((r) => { releaseQuiet = r; });
  let sent = 0;
  const d = notificationDispatcher({
    database: null,
    pushTokens: { targets: async () => [{ deviceId: "dev1", provider: "fcm" }] },
    provider: { send: async () => { sent++; return { ok: true }; } },
    quietCheck: async () => {
      quietCalls++;
      if (quietCalls === 1) { await quietGate; return true; }
      return false;
    },
  });
  const first = d.dispatch("acct1", "key1", "message");
  const second = d.dispatch("acct1", "key1", "message");
  releaseQuiet();
  assert.deepEqual(await first, { sent: 0, quiet: true });
  const secondResult = await second;
  assert.equal(secondResult.sent, 1,
    "second dispatch must send after the first unburned");
  assert.equal(sent, 1);
  // A later exact duplicate of the completed send still dedups.
  assert.deepEqual(await d.dispatch("acct1", "key1", "message"),
    { sent: 0, duplicate: true });
  assert.equal(sent, 1);
});

test("AX2 a throwing clock in reminder failure handling does not abort later worker stages", async () => {
  // Stage isolation covered throwing sweeps/scheduled/reminders
  // adapters, but the per-job catch evaluated clock() as an
  // argument to recordFailure() outside any guard: a clock that
  // started throwing there propagated out of runOnce, starving
  // notificationRetries and cleanup on every such tick.
  let clockCalls = 0;
  const clock = () => {
    clockCalls++;
    if (clockCalls > 2) throw new Error("clock broke");
    return 1_700_000_000_000;
  };
  let retriesRan = false, cleanupRan = false;
  const w = workers({
    database: { transaction: async (work) =>
      work({ query: async () => ({ rows: [] }) }) },
    scheduled: { dispatchDue: async () => [] },
    reminders: {
      claimDue: async () => [{ jobId: "j1", claimedAt: 1_700_000_000_000 }],
      recordFailure: async () => "retry",
      markSent: async () => true,
      markSkipped: async () => true,
    },
    cleanup: { runOnce: async () => { cleanupRan = true; return {}; } },
    notificationRetries: async () => {
      retriesRan = true;
      return { attempted: 0, dropped: 0, pending: 0 };
    },
    clock,
  });
  const result = await w.runOnce({
    validateReminder: async () => true,
    notify: async () => { throw new Error("provider down"); },
  });
  assert.equal(retriesRan, true, "notificationRetries stage starved");
  assert.equal(cleanupRan, true, "cleanup stage starved");
  assert.equal(result.remindersRetried, 0);
});

test("AX3 http server bounds accepted sockets, not only in-flight handlers", () => {
  // inflight>=256 fast-503s handler work, but maxConnections was
  // left at Node's Infinity default: unbounded sockets could be
  // held in header/body drip (10s/30s timeouts) behind the proxy,
  // each retaining buffers, with no socket-level bound at all.
  const app = createNetworkServer(
    { relationships: {}, delivery: {} },
    { flags: { opEnabled: () => false } });
  assert.ok(Number.isFinite(app.server.maxConnections) &&
    app.server.maxConnections >= 256 &&
    app.server.maxConnections <= 4096,
    "maxConnections=" + app.server.maxConnections);
});

test("AX4 rpc rate buckets do not collide on colon-bearing identity pairs", async () => {
  // AU6 bounded resolved id length, but the bucket key was
  // accountId + ":" + deviceId verbatim, so ("a:b","c") and
  // ("a","b:c") shared one bucket: one identity could exhaust
  // another's per-op allowance (friends limit 60).
  let principal = { accountId: "a:b", deviceId: "c" };
  const handler = rpc({
    relationships: { profile: async () => ({ ok: true }) },
    delivery: {},
    scope: async () => principal,
  }, { opEnabled: () => true });
  const call = () => handler("tok", { version: 1, op: "friends", data: {} });
  for (let i = 0; i < 60; i++) assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 429, "first identity at its limit");
  principal = { accountId: "a", deviceId: "b:c" };
  assert.equal((await call()).status, 200,
    "distinct identity must have its own bucket");
});

test("AX5 savedList returns every saved message up to the save cap", async (t) => {
  // save() caps an account at 1000 saved messages, but savedList
  // silently truncated to the newest 200 with no cursor, so
  // saved messages 201..1000 were unreachable through the API.
  const db = await testDatabase(t);
  const account = uuid(), room = uuid(), device = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [account, account]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, account]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, account]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [device, account]);
    for (let i = 1; i <= 201; i++) {
      const event = uuid();
      await c.query(
        `INSERT INTO orbit_events(room_id,seq,id,sender,device_id,
           client_id,revision,envelope)
         VALUES($1,$2,$3,$4,$5,$6,1,'eA')`,
        [room, i, event, account, device, uuid()]);
      await c.query(
        `INSERT INTO orbit_saved_messages(account_id,room_id,event_id,saved_at)
         VALUES($1,$2,$3,$4)`,
        [account, room, event, new Date(1_700_000_000_000 + i * 1000)]);
    }
  });
  const controls = chatControls(db, async () => ({ accountId: account }));
  const list = await controls.savedList("access");
  assert.equal(list.length, 201);
});

test("AX6 a failed decide audit does not strand the device approval", async (t) => {
  // decide() deleted item.review BEFORE the separate audit
  // transaction, so an audit failure (DB blip) left the approval
  // pending with no review: the same signed decide could never be
  // retried and the pairing was stranded until expiry, even
  // though no decision had been recorded anywhere.
  const db = await testDatabase(t);
  let failAudit = false;
  const wrapped = {
    transaction: (work) => db.transaction(async (c) => work({
      query: async (sql, params) => {
        if (failAudit &&
            sql.includes("INSERT INTO orbit_security_audit")) {
          failAudit = false;
          throw new Error("audit insert blip");
        }
        return c.query(sql, params);
      },
    })),
    close: () => db.close(),
  };
  const phone = () => {
    const { publicKey, privateKey } =
      generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    return {
      spki: publicKey.export({ type: "spki", format: "der" })
        .toString("base64url"),
      sign: (challenge) =>
        sign("sha256", Buffer.from(challenge), privateKey)
          .toString("base64url"),
    };
  };
  const auth = await enrollment(wrapped, { fixture: true });
  const A = phone(), B = phone();
  const beginA = await auth.begin(A.spki, "Maya");
  const a = await auth.finish(beginA.handle, beginA.url,
    A.sign(beginA.challenge));
  const beginB = await auth.begin(B.spki, "Maya");
  const req = await auth.requestDeviceApproval(beginB.handle, beginB.url,
    B.sign(beginB.challenge));
  const review = await auth.reviewDevice(a.access, req.id, A.spki);
  const signature = A.sign(review.approveChallenge);
  failAudit = true;
  await assert.rejects(
    () => auth.decideDevice(a.access, req.id, review.handle, true, signature));
  // The exact signed decide retries cleanly once the blip passes.
  assert.deepEqual(
    await auth.decideDevice(a.access, req.id, review.handle, true, signature),
    { status: "approved" });
  const claim = await auth.claimDevice(req.id, B.sign(req.claimChallenge));
  assert.ok(claim.access);
});
