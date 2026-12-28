// D8 Option A: sendAt is ISO-8601 with offset only. Helper matrix
// (from int-next7 d8/sendat.test.mjs Option A rows) plus
// schedule/reschedule integration on the embedded-PGlite harness,
// including each op's preserved validation ordering.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { parseSendAt, MAX_SEND_AHEAD_MS } from "../scheduled.mjs";

const env = (text) => Buffer.from(text).toString("base64url");
const iso = (ms) => new Date(ms).toISOString();
// Same instant rendered with a +06:00 offset.
const plus06 = (ms) => iso(ms + 6 * 3600_000).replace(/Z$/, "+06:00");

// ---------- Helper: Option A strict ISO-offset ----------
const T = 1798761600000; // 2027-01-01T00:00:00Z
const NOW = T - 3600_000;

test("parseSendAt: canonical forms accepted", () => {
  assert.equal(parseSendAt("2027-01-01T00:00:00Z", NOW), T);
  assert.equal(parseSendAt("2027-01-01T06:00:00+06:00", NOW), T);
  assert.equal(parseSendAt("2026-12-31T19:00:00-05:00", NOW), T);
  assert.equal(parseSendAt("2027-01-01T00:00Z", NOW), T); // no seconds
  assert.equal(parseSendAt("2027-01-01T06:00+06:00", NOW), T);
  assert.equal(parseSendAt(iso(T), NOW), T); // JS toISOString .000Z
});

test("parseSendAt: fractional 1-6 digits, truncates to ms", () => {
  assert.equal(parseSendAt("2027-01-01T00:00:00.1Z", NOW), T + 100);
  assert.equal(parseSendAt("2027-01-01T00:00:00.123Z", NOW), T + 123);
  assert.equal(parseSendAt("2027-01-01T00:00:00.123456Z", NOW), T + 123);
  assert.equal(parseSendAt("2027-01-01T00:00:00.1234567Z", NOW), null);
});

test("parseSendAt: offset bounds — +14:00 ok, +14:01/+15:00/+06:60 rejected", () => {
  assert.equal(parseSendAt("2027-01-01T14:00:00+14:00", NOW), T);
  assert.equal(parseSendAt("2027-01-01T14:01:00+14:01", NOW), null);
  assert.equal(parseSendAt("2027-01-01T15:00:00+15:00", NOW), null);
  assert.equal(parseSendAt("2027-01-01T06:60:00+06:60", NOW), null);
  assert.equal(parseSendAt("2027-01-01T00:00:00+99:99", NOW), null);
});

test("parseSendAt: lenient forms all rejected", () => {
  for (const v of [
    T, T + 0.5, "1798761600000", // epoch number / numeric string
    "2027-01-01T06:00:00", // offset-less (server-TZ trap)
    "2027-01-01", // date-only
    "Jan 1 2027", "2027/01/01", "2027-01-01 00:00:00Z",
    "2027-01-01t00:00:00z", "2027-01-01T00:00:00+0000",
    " 2027-01-01T00:00:00Z", "2027-01-01T00:00:00Z ",
    "2027-01-01T00:00:00.123+06", // offset without minutes
    true, null, undefined, {}, [], ["2027-01-01T00:00:00Z"],
    NaN, Infinity, "",
  ]) {
    assert.equal(parseSendAt(v, NOW), null, String(v));
  }
});

test("parseSendAt: impossible calendar values rejected, no rollover", () => {
  for (const v of ["2027-02-31T00:00:00Z", "2027-02-29T00:00:00Z",
    "2027-01-01T24:00:00Z", "2027-01-01T23:59:60Z",
    "2027-13-01T00:00:00Z", "2027-00-10T00:00:00Z",
    "2027-01-32T00:00:00Z", "2027-01-01T00:60:00Z"]) {
    assert.equal(parseSendAt(v, NOW), null, v);
  }
  assert.equal(parseSendAt("2028-02-29T00:00:00Z", Date.UTC(2028, 0, 1)),
    Date.UTC(2028, 1, 29)); // leap day in a leap year
});

test("parseSendAt: window — =now rejected, =now+366d accepted", () => {
  assert.equal(parseSendAt(iso(NOW), NOW), null);
  assert.equal(parseSendAt(iso(NOW - 1), NOW), null);
  assert.equal(parseSendAt(iso(NOW + 1), NOW), NOW + 1);
  assert.equal(parseSendAt(iso(NOW + MAX_SEND_AHEAD_MS), NOW),
    NOW + MAX_SEND_AHEAD_MS);
  assert.equal(parseSendAt(iso(NOW + MAX_SEND_AHEAD_MS + 1), NOW), null);
});

test("parseSendAt: same instant, different offset = same ms", () => {
  assert.equal(parseSendAt("2027-01-01T06:00:00+06:00", NOW),
    parseSendAt("2027-01-01T00:00:00Z", NOW));
});

// ---------- Integration: both ops on embedded PGlite ----------
async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [group, people[0].accountId]);
    for (const p of people) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [group, p.accountId]);
    }
  });
  const now = Date.now(); // fixed clock: window boundaries are exact
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const tokens = await Promise.all(people.map(issue));
  return { db, people, group, s, tokens, now };
}

const invalid = (e) => e.code === "invalid_request";

test("schedule + reschedule enforce ISO-offset sendAt (D8 matrix)", async (t) => {
  const { group, s, tokens: [a], now } = await setup(t);
  const at = now + 60_000;

  // Accepted: Z form; idempotent replay in +06:00 form, same instant.
  const clientId = uuid();
  const job = await s.scheduled.schedule(a, {
    room: group, clientId, envelope: env("d8"), sendAt: iso(at) });
  assert.equal(new Date(job.sendAt).getTime(), at);
  const dup = await s.scheduled.schedule(a, {
    room: group, clientId, envelope: env("d8"), sendAt: plus06(at) });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.id, job.id);

  // Accepted: no-seconds form, 6-digit fractional (truncates to ms),
  // and exactly now+366d (inclusive boundary).
  const minute = Math.ceil((now + 60_000) / 60_000) * 60_000;
  const noSec = await s.scheduled.schedule(a, { room: group,
    clientId: uuid(), envelope: env("nosec"),
    sendAt: iso(minute).slice(0, 16) + "Z" });
  assert.equal(new Date(noSec.sendAt).getTime(), minute);
  const fracBase = Math.ceil((now + 60_000) / 1000) * 1000;
  const frac = await s.scheduled.schedule(a, { room: group,
    clientId: uuid(), envelope: env("frac"),
    sendAt: iso(fracBase).replace(".000Z", ".123456Z") });
  assert.equal(new Date(frac.sendAt).getTime(), fracBase + 123);
  const edge = await s.scheduled.schedule(a, { room: group,
    clientId: uuid(), envelope: env("edge"),
    sendAt: iso(now + MAX_SEND_AHEAD_MS) });
  assert.equal(new Date(edge.sendAt).getTime(), now + MAX_SEND_AHEAD_MS);

  // Rejected on BOTH ops: every lenient/out-of-window form.
  const bad = [
    at, at + 0.5, String(at), // epoch number / numeric string
    iso(at).slice(0, 19), // offset-less
    iso(at).slice(0, 10), // date-only
    iso(at).replace("T", "t").replace("Z", "z"),
    iso(at).replace("Z", "+0000"),
    ` ${iso(at)}`, `${iso(at)} `,
    "2027-02-31T00:00:00Z", // calendar rollover
    iso(at + 15 * 3600_000).replace("Z", "+15:00"), // nonexistent offset
    [iso(at)], true, null, undefined, {}, "",
    iso(now), iso(now - 1), // not strictly future
    iso(now + MAX_SEND_AHEAD_MS + 1), // beyond +366d
  ];
  for (const sendAt of bad) {
    await assert.rejects(s.scheduled.schedule(a, { room: group,
      clientId: uuid(), envelope: env("bad"), sendAt }),
      invalid, `schedule ${String(sendAt)}`);
    await assert.rejects(s.scheduled.reschedule(a, { id: job.id, sendAt }),
      invalid, `reschedule ${String(sendAt)}`);
  }
  // Missing key entirely.
  await assert.rejects(s.scheduled.schedule(a, { room: group,
    clientId: uuid(), envelope: env("bad") }), invalid);
  await assert.rejects(s.scheduled.reschedule(a, { id: job.id }), invalid);
  // Rejected reschedules left the job untouched.
  const listed = (await s.scheduled.list(a)).find((j) => j.id === job.id);
  assert.equal(new Date(listed.sendAt).getTime(), at);

  // Accepted reschedule: offset form, then the +366d boundary.
  const moved = await s.scheduled.reschedule(a,
    { id: job.id, sendAt: plus06(at + 60_000) });
  assert.equal(new Date(moved.sendAt).getTime(), at + 60_000);
  const movedEdge = await s.scheduled.reschedule(a,
    { id: job.id, sendAt: iso(now + MAX_SEND_AHEAD_MS) });
  assert.equal(new Date(movedEdge.sendAt).getTime(),
    now + MAX_SEND_AHEAD_MS);
});

test("sendAt validation ordering preserved per op (D8 pin)", async (t) => {
  const { people, group, s, tokens: [a], now } = await setup(t);
  const job = await s.scheduled.schedule(a, { room: group,
    clientId: uuid(), envelope: env("order"),
    sendAt: iso(now + 60_000) });

  // schedule: sendAt checked before auth resolution — a bad sendAt
  // with a bogus token is invalid_request, not sign_in; a good
  // sendAt with the same token reaches auth and is sign_in.
  await assert.rejects(s.scheduled.schedule("bogus", { room: group,
    clientId: uuid(), envelope: env("x"), sendAt: now + 60_000 }),
    invalid);
  await assert.rejects(s.scheduled.schedule("bogus", { room: group,
    clientId: uuid(), envelope: env("x"), sendAt: iso(now + 60_000) }),
    (e) => e.code === "sign_in");

  // reschedule: sendAt checked after resolve/row/membership/roster —
  // unknown id masks a bad sendAt as unavailable...
  await assert.rejects(s.scheduled.reschedule(a,
    { id: uuid(), sendAt: now + 60_000 }),
    (e) => e.code === "unavailable");
  // ...and a roster-changed job masks it as roster_changed.
  await s.delivery.remove(a,
    { room: group, rev: 1, member: people[2].accountId });
  await assert.rejects(s.scheduled.reschedule(a,
    { id: job.id, sendAt: now + 60_000 }),
    (e) => e.code === "roster_changed");
  await assert.rejects(s.scheduled.reschedule(a,
    { id: job.id, sendAt: iso(now + 120_000) }),
    (e) => e.code === "roster_changed");
});
