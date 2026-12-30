// B91-C call arbitration/lifecycle: multi-device first-accept,
// answered-elsewhere visibility, block mid-call busy release,
// idempotent invite retry, desired-state reconnect, glare,
// revoked-device disconnect, restart-state-loss honesty.
// Stub transactions (concurrent shape; PGlite serializes).
// Flags/gates OFF, 0/56, no media claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { callService } from "../calls.mjs";

const code = (c) => (e) => e?.code === c;

// Principals: A (2 devices), B (2 devices), C (1 device).
// `blocked` holds "x|y" pairs (either order) the permitted
// friend/block query refuses.
function harness() {
  const a = uuid(), b = uuid(), c = uuid();
  const principals = {
    A1: { accountId: a, deviceId: uuid() },
    A2: { accountId: a, deviceId: uuid() },
    B1: { accountId: b, deviceId: uuid() },
    B2: { accountId: b, deviceId: uuid() },
    C1: { accountId: c, deviceId: uuid() },
  };
  const blocked = new Set();
  const client = { query: async (_sql, [x, y]) => ({
    rows: blocked.has(`${x}|${y}`) || blocked.has(`${y}|${x}`)
      ? [] : [{ ok: 1 }],
  }) };
  let now = 1_700_000_000_000;
  const make = () => callService(
    { transaction: async (w) => w(client) },
    async (_db, access) => principals[access],
    () => now);
  return { a, b, c, principals, blocked, calls: make(), make,
    tick: (ms) => { now += ms; } };
}

test("answered elsewhere: losing callee device sees ended, cannot act", async () => {
  const { a, b, calls } = harness();
  const call = await calls.invite("A1", { callee: b });
  // Both callee devices ring.
  assert.equal((await calls.incoming("B1")).call.id, call.id);
  assert.equal((await calls.incoming("B2")).call.id, call.id);
  assert.equal((await calls.accept("B1", { id: call.id })).state,
    "accepted");
  // First-accept wins; the other device stops ringing and can
  // learn why (not a bare unavailable indistinguishable from
  // cancel/decline/timeout), without gaining any action rights.
  assert.equal((await calls.incoming("B2")).call, null);
  const seen = await calls.state("B2", { id: call.id });
  assert.equal(seen.state, "ended");
  assert.equal(seen.endReason, "answered_elsewhere");
  assert.equal(seen.caller, a); assert.equal(seen.callee, b);
  for (const op of ["accept", "decline", "hangup", "reconnect",
      "signalPoll", "iceServers"])
    await assert.rejects(calls[op]("B2", { id: call.id }),
      code("unavailable"), op);
  await assert.rejects(calls.signal("B2",
    { id: call.id, kind: "ice", payload: "abc" }),
    code("unavailable"));
  // The live call is untouched by the losing device's probes.
  assert.equal((await calls.state("B1", { id: call.id })).state,
    "accepted");
  assert.equal((await calls.state("A1", { id: call.id })).state,
    "accepted");
});

test("answered elsewhere: losing device sees the real end after hangup", async () => {
  const { b, calls } = harness();
  const call = await calls.invite("A1", { callee: b });
  await calls.accept("B1", { id: call.id });
  await calls.hangup("A1", { id: call.id });
  const seen = await calls.state("B2", { id: call.id });
  assert.equal(seen.state, "ended");
  assert.equal(seen.endReason, "hangup");
  // Caller-side other device never rang: still no visibility.
  await assert.rejects(calls.state("A2", { id: call.id }),
    code("unavailable"));
});

test("block mid-call releases busy on the next invite (accepted)", async () => {
  const { a, b, c, blocked, calls } = harness();
  const call = await calls.invite("A1", { callee: b });
  await calls.accept("B1", { id: call.id });
  blocked.add(`${b}|${a}`); // B blocks A mid-call
  // Neither party polls state/signal again; B's next invite
  // must end the blocked call instead of reporting busy for
  // up to the 4 h connected ceiling.
  const next = await calls.invite("B1", { callee: c });
  assert.equal(next.state, "ringing");
  assert.equal((await calls.state("A1", { id: call.id })).state,
    "ended");
  await calls.cancel("B1", { id: next.id });
});

test("block mid-ring releases busy on the next invite (ringing)", async () => {
  const { a, b, c, blocked, calls } = harness();
  const call = await calls.invite("A1", { callee: b });
  blocked.add(`${b}|${a}`);
  const next = await calls.invite("A1", { callee: c });
  assert.equal(next.state, "ringing");
  assert.equal((await calls.incoming("B1")).call, null);
  assert.equal((await calls.state("B1", { id: call.id })).state,
    "ended");
  await calls.cancel("A1", { id: next.id });
});

test("invite retry from same caller device is idempotent", async () => {
  const { b, c, calls } = harness();
  const call = await calls.invite("A1", { callee: b });
  // Lost-response retries: same call back, no second ringing,
  // no rate allowance burned (12 retries > 10/min cap).
  for (let i = 0; i < 12; i++) {
    const retry = await calls.invite("A1", { callee: b });
    assert.equal(retry.id, call.id);
    assert.equal(retry.state, "ringing");
  }
  assert.equal((await calls.incoming("B1")).call.id, call.id);
  // Still idempotent after accept; a different video intent or
  // the caller's other device is busy, not a silent takeover.
  await calls.accept("B1", { id: call.id });
  const retry = await calls.invite("A1", { callee: b });
  assert.equal(retry.id, call.id);
  assert.equal(retry.state, "accepted");
  await assert.rejects(calls.invite("A1", { callee: b, video: true }),
    code("unavailable"));
  await assert.rejects(calls.invite("A2", { callee: b }),
    code("unavailable"));
  await calls.hangup("A1", { id: call.id });
  assert.equal((await calls.invite("A1", { callee: c })).state,
    "ringing"); // retries burned no allowance
});

test("reconnect desired-state retry does not flip back", async () => {
  const { b, calls } = harness();
  const call = await calls.invite("A1", { callee: b });
  await calls.accept("B1", { id: call.id });
  await calls.signal("A1", { id: call.id, kind: "offer", payload: "abc" });
  await calls.signal("B1", { id: call.id, kind: "answer", payload: "abc" });
  assert.equal((await calls.state("A1", { id: call.id })).state,
    "connected");
  // Lost-response retry of "enter reconnecting" must stay
  // reconnecting, not declare the call connected again.
  assert.equal((await calls.reconnect("A1",
    { id: call.id, reconnecting: true })).state, "reconnecting");
  assert.equal((await calls.reconnect("A1",
    { id: call.id, reconnecting: true })).state, "reconnecting");
  assert.equal((await calls.reconnect("B1",
    { id: call.id, reconnecting: false })).state, "connected");
  assert.equal((await calls.reconnect("B1",
    { id: call.id, reconnecting: false })).state, "connected");
  // Shapeless desired state refuses without moving the call.
  await assert.rejects(calls.reconnect("A1",
    { id: call.id, reconnecting: "yes" }), code("invalid_request"));
  assert.equal((await calls.state("A1", { id: call.id })).state,
    "connected");
  // Legacy toggle (no field) unchanged.
  assert.equal((await calls.reconnect("A1", { id: call.id })).state,
    "reconnecting");
  assert.equal((await calls.reconnect("A1", { id: call.id })).state,
    "connected");
});

test("glare: concurrent mutual invites, exactly one rings", async () => {
  const { a, b, calls } = harness();
  const results = await Promise.allSettled([
    calls.invite("A1", { callee: b }),
    calls.invite("B1", { callee: a }),
  ]);
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(lost[0].reason.code, "unavailable");
  // The loser sees the winner's call ringing and can accept it;
  // no second call exists between the pair.
  const loser = won[0].value.caller === a ? "B1" : "A1";
  const incoming = await calls.incoming(loser);
  assert.equal(incoming.call.id, won[0].value.id);
  assert.equal((await calls.accept(loser,
    { id: won[0].value.id })).state, "accepted");
});

test("disconnect: bound device ends call, ringing callee device does not", async () => {
  const { b, principals, calls } = harness();
  // One callee device revoked/logged out while ringing: the
  // call keeps ringing the account's other device.
  const call = await calls.invite("A1", { callee: b });
  calls.disconnect(b, principals.B2.deviceId);
  assert.equal((await calls.incoming("B1")).call.id, call.id);
  await calls.accept("B1", { id: call.id });
  // The bound accepting device disconnecting ends the call and
  // frees both parties (busy cleared).
  calls.disconnect(b, principals.B1.deviceId);
  assert.equal((await calls.state("A1", { id: call.id })).state,
    "ended");
  const call2 = await calls.invite("A1", { callee: b });
  assert.equal(call2.state, "ringing");
  // Caller bound device disconnect while ringing ends it too.
  calls.disconnect(principals.A1.accountId, principals.A1.deviceId);
  assert.equal((await calls.incoming("B1")).call, null);
  assert.equal((await calls.state("B1", { id: call2.id })).endReason,
    "disconnected");
});

test("restart: in-memory call state is lost honestly, parties freed", async () => {
  const { b, calls, make } = harness();
  const call = await calls.invite("A1", { callee: b });
  await calls.accept("B1", { id: call.id });
  // A fresh service instance is a process restart: no durable
  // call record exists, so the call is simply gone (state
  // unavailable, nothing ringing) and neither party stays
  // busy. Clients must re-call; nothing fakes recovery.
  const restarted = make();
  await assert.rejects(restarted.state("A1", { id: call.id }),
    code("unavailable"));
  assert.equal((await restarted.incoming("B1")).call, null);
  assert.equal((await restarted.invite("A1", { callee: b })).state,
    "ringing");
});
