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
  assert.deepEqual(dispatchDecision(j1, { rev: 3, member: true, closed: false }), {
    action: "send",
  });
  assert.deepEqual(dispatchDecision(j1, { rev: 4, member: true, closed: false }), {
    action: "fail",
    reason: "roster_changed",
  });
  assert.equal(cancelJob(j1).status, "cancelled");
  assert.equal(rescheduleJob(j1, now + 9000, now).sendAt, now + 9000);
});
