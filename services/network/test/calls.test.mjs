import assert from "node:assert/strict";
import test from "node:test";
import { createCall, transition, expireIfRinging } from "../calls.mjs";

test("happy path, decline wins, late accept times out, hangup idempotent", () => {
  const t0 = 3_000_000;
  let call = createCall({ id: "c1", caller: "a", callee: "b", now: t0 });
  call = transition(call, "ringing", { now: t0 });
  call = transition(call, "accepted", { now: t0 + 1000 });
  call = transition(call, "connecting", { now: t0 + 1100 });
  call = transition(call, "connected", { now: t0 + 1500 });
  call = transition(call, "reconnecting", { now: t0 + 5000 });
  call = transition(call, "connected", { now: t0 + 7000 });
  call = transition(call, "ended", { now: t0 + 9000 });
  assert.equal(call.endReason, "hangup");
  assert.equal(transition(call, "ended").state, "ended");

  let declined = createCall({ id: "c2", caller: "a", callee: "b", now: t0 });
  declined = transition(declined, "ringing", { now: t0 });
  declined = transition(declined, "ended", { now: t0 + 500, reason: "declined" });
  assert.equal(transition(declined, "accepted", { now: t0 + 600 }).state, "ended");

  let late = createCall({ id: "c3", caller: "a", callee: "b", now: t0, ringMs: 1000 });
  late = transition(late, "ringing", { now: t0 });
  late = transition(late, "accepted", { now: t0 + 2000 });
  assert.equal(late.state, "ended");
  assert.equal(late.endReason, "timeout");

  let ringing = createCall({ id: "c4", caller: "a", callee: "b", now: t0, ringMs: 1000 });
  ringing = transition(ringing, "ringing", { now: t0 });
  assert.equal(expireIfRinging(ringing, t0 + 2000).endReason, "timeout");
  assert.throws(() => transition(ringing, "connected"), /invalid_transition/);
});

test("deadline is exclusive, and stale accept cannot end connected calls", () => {
  const call = createCall({id:"id", caller:"A", callee:"B", now:10, ringMs:50});
  const ringing = transition(call,"ringing",{now:11});
  assert.equal(transition(ringing,"accepted",{now:60}).endReason,"timeout");
  assert.equal(transition(call,"ringing",{now:61}).endReason,"timeout");
  let live = transition(ringing,"accepted",{now:20});
  live = transition(live,"connecting",{now:30});
  live = transition(live,"connected",{now:40});
  assert.throws(()=>transition(live,"accepted",{now:80}),/invalid_transition/);
  assert.equal(expireIfRinging(live,90).state,"connected");
  assert.throws(()=>createCall({id:"id", caller:"A",callee:"B",ringMs:NaN}));
});
