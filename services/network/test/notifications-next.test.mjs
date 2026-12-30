// MB17 notification dispatch with a synthetic provider (labelled:
// no real FCM/APNs delivery is exercised or claimed).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { notificationDispatcher } from "../notifications.mjs";

test("dedup, mute, expired and retry behaviour", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), d = uuid(), room = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, a]);
    await c.query(`INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
      VALUES($1,$2,'fcm','0123456789abcdef')`, [d, a]);
  });
  const s = sessions(db);
  let calls = 0;
  const provider = { async send(payload) {
    calls++;
    assert.deepEqual(Object.keys(payload).sort(),
      ["dedupKey", "deviceId", "kind", "provider"]); // content-free
    if (payload.dedupKey === "boom") throw new Error("transient");
    if (payload.dedupKey === "gone") return { expired: true };
    return { ok: true };
  } };
  let now = Date.now();
  const n = notificationDispatcher({ database: db, pushTokens: s.pushTokens,
    provider, clock: () => now });
  assert.deepEqual(await n.dispatch(a, "m1", "message", room),
    { sent: 1, expired: 0, targets: 1 });
  assert.equal((await n.dispatch(a, "m1", "message", room)).duplicate, true);
  assert.equal(calls, 1);
  await db.transaction((c) => c.query(
    `INSERT INTO orbit_chat_prefs(account_id,room_id,mute_until)
     VALUES($1,$2,$3)`, [a, room, new Date(now + 3600_000)]));
  assert.equal((await n.dispatch(a, "m2", "message", room)).muted, true);
  assert.equal((await n.dispatch(a, "gone", "call")).expired, 1);
  await n.dispatch(a, "boom", "message");
  assert.equal(n.pendingRetries(), 1);
  now += 61_000;
  const retried = await n.runRetries();
  assert.equal(retried.attempted, 1);
  assert.equal(n.pendingRetries(), 1); // re-queued with backoff
});

test("retry is recipient/device scoped and preserves mute", async () => {
  let now = 1000000;
  let mute = false;
  let fail = true;
  const calls = [];
  const targets = {a: [{deviceId:"d1",provider:"fcm"},{deviceId:"d2",provider:"fcm"}],
    b: [{deviceId:"d3",provider:"fcm"}]};
  const service = notificationDispatcher({
    clock: () => now,
    database: {transaction: fn => fn({query: async () =>
      ({rows: [{mute_until: mute ? new Date(now + 10000) : null}]})})},
    pushTokens: {targets: async account => targets[account]},
    provider: {send: async p => {
      calls.push(p.deviceId);
      if (p.deviceId === "d2" && fail) throw Error("synthetic failure");
      return {ok:true};
    }}
  });
  await service.dispatch("a","same","message","room");
  await service.dispatch("b","same","message","room");
  assert.deepEqual(calls, ["d1","d2","d3"]);
  fail = false;
  now += 61000;
  assert.equal((await service.runRetries()).attempted, 1);
  assert.deepEqual(calls, ["d1","d2","d3","d2"]);
  fail = true;
  await service.dispatch("a","second","message","room");
  mute = true;
  now += 61000;
  assert.equal((await service.runRetries()).dropped, 1);
  assert.equal(calls.filter(d => d === "d1").length, 2);
});

test("concurrent dispatch reserves the dedup key before async mute lookup", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const n = notificationDispatcher({
    database: { transaction: async fn => { await gate; return fn({ query: async () => ({ rows: [] }) }); } },
    pushTokens: { targets: async () => [{ deviceId: "d", provider: "fcm" }] },
    provider: { send: async () => { calls++; return { ok: true }; } },
  });
  const first = n.dispatch("a", "event", "message", "room");
  assert.equal((await n.dispatch("a", "event", "message", "room")).duplicate, true);
  release();
  assert.equal((await first).sent, 1);
  assert.equal(calls, 1);
});

test("revoked and unregistered targets are dropped before retry", async () => {
  let now = 1000, active = true, calls = 0;
  const n = notificationDispatcher({
    clock: () => now,
    pushTokens: { targets: async () => active ? [{ deviceId: "d", provider: "fcm" }] : [] },
    provider: { send: async () => { calls++; throw Error("transient"); } },
  });
  await n.dispatch("a", "event", "message");
  assert.equal(n.pendingRetries(), 1);
  active = false; now += 61_000;
  assert.deepEqual(await n.runRetries(), {attempted: 0, dropped: 1, pending: 0});
  assert.equal(calls, 1);
});

test("concurrent retries share one drain; lookup failure preserves queued job", async () => {
  let now = 1000, queries = 0, calls = 0, failLookup = false;
  const n = notificationDispatcher({
    clock: () => now,
    pushTokens: { targets: async () => { queries++; if (failLookup) throw Error("DB temporarily unavailable"); return [{deviceId:"d",provider:"fcm"}]; } },
    provider: { send: async () => { calls++; if (calls === 1) throw Error("transient"); return {ok:true}; } },
  });
  await n.dispatch("a", "event", "message");
  failLookup = true; now += 61_000;
  const p1=n.runRetries(), p2=n.runRetries();
  assert.equal(p1,p2);
  assert.equal((await p1).pending,1);
  assert.equal(queries,2);
  failLookup=false; now+=121_000;
  assert.deepEqual(await n.runRetries(),{attempted:1,dropped:0,pending:0});
  assert.equal(calls,2);
});

test("provider must explicitly accept a wake-up before it is counted as sent", async () => {
  const n = notificationDispatcher({
    pushTokens: { targets: async () => [{deviceId:"d",provider:"fcm"}] },
    provider: { send: async () => ({ok:false}) },
  });
  assert.deepEqual(await n.dispatch("a","event","message"),{sent:0,expired:0,targets:1});
  assert.equal(n.pendingRetries(),1);
});
