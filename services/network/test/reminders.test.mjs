import assert from "node:assert/strict";
import test from "node:test";
import { planReminders, reminderStillValid, dhakaLabel } from "../reminders.mjs";

const now = Date.UTC(2026, 11, 25, 6, 0); // 12:00 Dhaka
const plan = {
  id: "p1",
  revision: 2,
  startsAt: now + 2 * 3600_000,
  cancelled: false,
  confirmed: true,
};
const attendees = [
  { accountId: "a", going: true, muted: false },
  { accountId: "b", going: true, muted: true },
  { accountId: "c", going: false, muted: false },
];

test("30m and 10m jobs only for going, unmuted attendees", () => {
  const jobs = planReminders(plan, attendees, now);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs.map((j) => j.offsetMinutes), [30, 10]);
  assert.ok(jobs.every((j) => j.accountId === "a" && j.revision === 2));
});

test("cancelled/unconfirmed/past plans produce no jobs", () => {
  assert.deepEqual(planReminders({ ...plan, cancelled: true }, attendees, now), []);
  assert.deepEqual(planReminders({ ...plan, confirmed: false }, attendees, now), []);
  assert.deepEqual(
    planReminders({ ...plan, startsAt: now + 5 * 60_000 }, attendees, now),
    [],
  );
});

test("reschedule invalidates old revision jobs at dispatch", () => {
  const [job] = planReminders(plan, attendees, now);
  assert.equal(reminderStillValid(job, plan, attendees[0],job.at), true);
  assert.equal(
    reminderStillValid(job, { ...plan, revision: 3 }, attendees[0],job.at),
    false,
  );
  assert.equal(
    reminderStillValid(job, { ...plan, cancelled: true }, attendees[0],job.at),
    false,
  );
  assert.equal(
    reminderStillValid(job, plan, { ...attendees[0], going: false },job.at),
    false,
  );
});

test("Dhaka label converts UTC", () => {
  // 2026-12-25 11:00 UTC = 17:00 Dhaka.
  assert.match(dhakaLabel(Date.UTC(2026, 11, 25, 11, 0)), /5:00/);
});

test("dispatch validates plan, recipient, exact time and window",()=>{
  const [job]=planReminders(plan,attendees,now);
  assert.equal(reminderStillValid(job,{...plan,id:"other"},attendees[0],job.at),false);
  assert.equal(reminderStillValid(job,plan,{...attendees[0],accountId:"other"},job.at),false);
  assert.equal(reminderStillValid(job,plan,attendees[0],job.at-1),false);
  assert.equal(reminderStillValid(job,plan,attendees[0],plan.startsAt),false);
  assert.equal(reminderStillValid(job,{...plan,startsAt:plan.startsAt+1},attendees[0],job.at),false);
  assert.deepEqual(planReminders(plan,[attendees[0],attendees[0]],now),[]);
});
