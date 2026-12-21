import assert from "node:assert/strict";
import test from "node:test";
import { presence } from "../presence.mjs";
import {
  scheduleJob,
  dueJobs,
  dispatchDecision,
  cancelJob,
  rescheduleJob,
} from "../scheduled.mjs";

test("typing expires, clears on send/disconnect; hidden never online", () => {
  const p = presence({ typingTtlMs: 6000, presenceTtlMs: 45000 });
  const t0 = 1_000_000;
  p.setVisible("a", true, t0);
  p.setVisible("b", false, t0);
  assert.equal(p.isOnline("a", t0 + 1000), true);
  assert.equal(p.isOnline("b", t0 + 1000), false);
  assert.equal(p.isOnline("a", t0 + 46000), false);
  p.setTyping("room1", "a", t0);
  assert.deepEqual(p.typingIn("room1", t0 + 3000), ["a"]);
  assert.deepEqual(p.typingIn("room1", t0 + 7000), []);
  p.setTyping("room1", "a", t0);
  p.clearTyping("room1", "a"); // send
  assert.deepEqual(p.typingIn("room1", t0), []);
  p.setTyping("room1", "a", t0);
  p.disconnect("a");
  assert.deepEqual(p.typingIn("room1", t0), []);
  assert.equal(p.isOnline("a", t0), false);
});

test("scheduled jobs: due order, roster change fails, cancel/reschedule", () => {
  const now = 2_000_000;
  const j1 = scheduleJob(
    { id: "1", room: "r", rev: 3, clientId: "c1", envelope: "e", sendAt: now + 5000 },
    now,
  );
  const j2 = scheduleJob(
    { id: "2", room: "r", rev: 3, clientId: "c2", envelope: "e", sendAt: now + 1000 },
    now,
  );
  assert.throws(
    () => scheduleJob({ ...j1, sendAt: now - 1 }, now),
    /invalid_time/,
  );
  assert.deepEqual(dueJobs([j1, j2], now + 6000).map((j) => j.id), ["2", "1"]);
  assert.deepEqual(dispatchDecision(j1, { room: "r", rev: 3, member: true, closed: false }, now + 6000), {
    action: "send",
  });
  assert.deepEqual(dispatchDecision(j1, { room: "r", rev: 4, member: true, closed: false }, now + 6000), {
    action: "fail",
    reason: "roster_changed",
  });
  assert.equal(cancelJob(j1).status, "cancelled");
  assert.equal(rescheduleJob(j1, now + 9000, now).sendAt, now + 9000);
});

test("expired presence needs explicit opt-in and a heartbeat cannot resurrect it",()=>{
  const p=presence({presenceTtlMs:100});
  p.setVisible("A",true,0);
  p.heartbeat("A",100);
  assert.equal(p.isOnline("A",101),false);
  p.setVisible("A","false",110);
  assert.equal(p.isOnline("A",111),false);
  p.setVisible("A",true,120);
  p.heartbeat("A",190);
  assert.equal(p.isOnline("A",221),true);
});

test("scheduled dispatch checks the clock, job and exact current room",()=>{
  const job=scheduleJob({id:"j",room:"a",rev:1,clientId:"m",envelope:"e",sendAt:100},0);
  const state={room:"a",rev:1,member:true,closed:false};
  assert.equal(dispatchDecision(job,state,99).action,"skip");
  assert.equal(dispatchDecision(job,state,100).action,"send");
  assert.equal(dispatchDecision(job,{...state,room:"b"},101).action,"fail");
  assert.equal(dispatchDecision(job,{...state,member:"false"},101).action,"fail");
  assert.equal(dispatchDecision({...job,sendAt:NaN},state,101).action,"fail");
  assert.equal(dispatchDecision(cancelJob(job),state,101).action,"skip");
  assert.equal(dispatchDecision(rescheduleJob(job,200,90),state,101).action,"skip");
});
