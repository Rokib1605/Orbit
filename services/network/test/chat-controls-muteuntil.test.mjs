// INT-next9-A: muteUntil adopts the D8 Option A house grammar via
// the shared time.mjs helper (sendAt + muteUntil + meetups
// startsAt). Tri-state preserved: absent = no change, null =
// unmute, past instant = invalid_request (never an unmute).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import {
  ISO_WITH_OFFSET_RE,
  MAX_AHEAD_366D_MS,
  parseIsoWithOffsetMs,
} from "../time.mjs";
import { parseMuteUntil } from "../chat-controls.mjs";
import { parseSendAt, SEND_AT_RE, MAX_SEND_AHEAD_MS } from "../scheduled.mjs";

const iso = (ms) => new Date(ms).toISOString();
const plus06 = (ms) => iso(ms + 6 * 3600_000).replace(/Z$/, "+06:00");
const T = 1798761600000; // 2027-01-01T00:00:00Z
const NOW = T - 3600_000;
const parse366 = (v, now = NOW) =>
  parseIsoWithOffsetMs(v, now, MAX_AHEAD_366D_MS);

// ---------- Shared helper ----------
test("time helper: canonical forms, offsets, no-seconds", () => {
  assert.equal(parse366("2027-01-01T00:00:00Z"), T);
  assert.equal(parse366("2027-01-01T06:00:00+06:00"), T);
  assert.equal(parse366("2026-12-31T19:00:00-05:00"), T);
  assert.equal(parse366("2027-01-01T00:00Z"), T);
  assert.equal(parse366("2027-01-01T06:00+06:00"), T);
  assert.equal(parse366(iso(T)), T);
  assert.equal(parse366("2027-01-01T14:00:00+14:00"), T);
  assert.equal(parse366("2026-12-31T10:00:00-14:00"), T);
});

test("time helper: fractional 1-6 digits truncates, 7 rejects", () => {
  assert.equal(parse366("2027-01-01T00:00:00.1Z"), T + 100);
  assert.equal(parse366("2027-01-01T00:00:00.123456Z"), T + 123);
  assert.equal(parse366("2027-01-01T00:00:00.1234567Z"), null);
  assert.equal(parse366("2027-01-01T00:00.123Z"), null); // fraction needs seconds
});

test("time helper: lenient forms all rejected", () => {
  for (const v of [
    T, T + 0.5, String(T), // epoch number / numeric string
    "2027-01-01T06:00:00", // offset-less (server-TZ trap)
    "2027-01-01", // date-only
    "Jan 1 2027", "2027/01/01", "2027-01-01 00:00:00Z",
    "2027-01-01t00:00:00z", "2027-01-01T00:00:00+0000",
    " 2027-01-01T00:00:00Z", "2027-01-01T00:00:00Z ",
    "2027-01-01T00:00:00.123+06",
    true, false, 0, null, undefined, {}, [], ["2027-01-01T00:00:00Z"],
    NaN, Infinity, "",
  ]) assert.equal(parse366(v), null, String(v));
});

test("time helper: rollover and nonexistent offsets rejected", () => {
  for (const v of [
    "2027-02-31T00:00:00Z", "2027-02-29T00:00:00Z",
    "2027-01-01T24:00:00Z", "2027-01-01T23:59:60Z",
    "2027-13-01T00:00:00Z", "2027-00-10T00:00:00Z",
    "2027-01-32T00:00:00Z", "2027-01-01T00:60:00Z",
    "2027-01-01T14:01:00+14:01", "2027-01-01T15:00:00+15:00",
    "2027-01-01T06:00:00+06:60", "2027-01-01T00:00:00+99:99",
    "2026-12-31T09:59:00-14:01",
  ]) assert.equal(parse366(v), null, v);
  assert.equal(parse366("2028-02-29T00:00:00Z", Date.UTC(2028, 0, 1)),
    Date.UTC(2028, 1, 29)); // leap day in a leap year
});

test("time helper: window strict-future, inclusive horizon, param honoured", () => {
  assert.equal(parse366(iso(NOW)), null);
  assert.equal(parse366(iso(NOW - 1)), null);
  assert.equal(parse366(iso(NOW + 1)), NOW + 1);
  assert.equal(parse366(iso(NOW + MAX_AHEAD_366D_MS)),
    NOW + MAX_AHEAD_366D_MS);
  assert.equal(parse366(iso(NOW + MAX_AHEAD_366D_MS + 1)), null);
  // Custom horizon: same grammar, tighter window.
  assert.equal(parseIsoWithOffsetMs(iso(NOW + 1000), NOW, 1000), NOW + 1000);
  assert.equal(parseIsoWithOffsetMs(iso(NOW + 1001), NOW, 1000), null);
  for (const bad of [undefined, null, NaN, Infinity, -1, "366"])
    assert.equal(parseIsoWithOffsetMs(iso(NOW + 1), NOW, bad), null);
});

// ---------- parseMuteUntil tri-state ----------
test("parseMuteUntil: absent / null / value tri-state", () => {
  assert.deepEqual(parseMuteUntil(undefined, NOW), { kind: "absent" });
  assert.deepEqual(parseMuteUntil(null, NOW), { kind: "unmute" });
  assert.deepEqual(parseMuteUntil("2027-01-01T06:00:00+06:00", NOW),
    { kind: "mute", ms: T });
  // Past / =now is a rejection, never an unmute.
  assert.equal(parseMuteUntil(iso(NOW), NOW), null);
  assert.equal(parseMuteUntil(iso(NOW - 3600_000), NOW), null);
  assert.deepEqual(parseMuteUntil(iso(NOW + MAX_AHEAD_366D_MS), NOW),
    { kind: "mute", ms: NOW + MAX_AHEAD_366D_MS });
  assert.equal(parseMuteUntil(iso(NOW + MAX_AHEAD_366D_MS + 1), NOW), null);
});

test("parseMuteUntil: lenient forms rejected (epoch, offset-less, ...)", () => {
  for (const v of [
    T, String(T), "2027-01-01T06:00:00", "2027-01-01",
    "2027-02-31T00:00:00Z", "2027-01-01T15:00:00+15:00",
    ["2027-01-01T00:00:00Z"], true, false, 0, {}, "",
  ]) assert.equal(parseMuteUntil(v, NOW), null, String(v));
});

// ---------- sendAt regression: aliases are the shared helper ----------
test("parseSendAt unchanged: aliases + identical results to helper", () => {
  assert.equal(SEND_AT_RE, ISO_WITH_OFFSET_RE);
  assert.equal(MAX_SEND_AHEAD_MS, MAX_AHEAD_366D_MS);
  for (const v of [
    "2027-01-01T00:00:00Z", "2027-01-01T06:00:00+06:00",
    "2027-01-01T00:00:00.123456Z", T, "2027-01-01T06:00:00",
    "2027-02-31T00:00:00Z", null, undefined, iso(NOW),
    iso(NOW + MAX_AHEAD_366D_MS), iso(NOW + MAX_AHEAD_366D_MS + 1),
  ]) assert.equal(parseSendAt(v, NOW), parse366(v), String(v));
});

// ---------- Integration: embedded PGlite, fixed clock ----------
async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, people[0].accountId]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [group, people[0].accountId]); // people[1] stays an outsider
  });
  const now = Date.now(); // fixed clock: boundaries exact
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [a, outsider] = await Promise.all(people.map(issue));
  return { db, group, s, a, outsider, now };
}
const invalid = (e) => e.code === "invalid_request";
const muteMs = (view) =>
  view.muteUntil === null ? null : new Date(view.muteUntil).getTime();

test("chat_pref_set muteUntil: tri-state, matrix, atomicity, ordering", async (t) => {
  const { db, group, s, a, outsider, now } = await setup(t);
  const at = now + 3600_000;

  // Absent: pin-only set, mute untouched (null), version bumps.
  let v = await s.chatControls.set(a, { room: group, pinned: true });
  assert.equal(v.version, 1); assert.equal(muteMs(v), null);

  // Value: Z form, then absent again leaves it, then +06:00 form.
  v = await s.chatControls.set(a, { room: group, muteUntil: iso(at) });
  assert.equal(v.version, 2); assert.equal(muteMs(v), at);
  v = await s.chatControls.set(a, { room: group, archived: true });
  assert.equal(v.version, 3); assert.equal(muteMs(v), at);
  v = await s.chatControls.set(a,
    { room: group, muteUntil: plus06(at + 60_000) });
  assert.equal(v.version, 4); assert.equal(muteMs(v), at + 60_000);

  // Fractional 6 digits truncates to ms.
  const fracBase = Math.ceil((now + 60_000) / 1000) * 1000;
  v = await s.chatControls.set(a, { room: group,
    muteUntil: iso(fracBase).replace(".000Z", ".123456Z") });
  assert.equal(v.version, 5); assert.equal(muteMs(v), fracBase + 123);

  // Null unmutes (the only way); version still bumps.
  v = await s.chatControls.set(a, { room: group, muteUntil: null });
  assert.equal(v.version, 6); assert.equal(muteMs(v), null);

  // Rejected matrix: every lenient / rollover / out-of-window form.
  const bad = [
    at, at + 0.5, String(at),
    iso(at).slice(0, 19), // offset-less
    iso(at).slice(0, 10), // date-only
    "Jan 1 2027", iso(at).replace("T", " "),
    iso(at).replace("T", "t").replace("Z", "z"),
    iso(at).replace("Z", "+0000"), ` ${iso(at)}`, `${iso(at)} `,
    "2027-02-31T00:00:00Z", iso(at).replace(/T\d\d:/, "T24:"),
    iso(at + 15 * 3600_000).replace("Z", "+15:00"),
    iso(at + 14 * 3600_000 + 60_000).replace("Z", "+14:01"),
    [iso(at)], true, false, 0, {}, "",
    iso(now), iso(now - 1), // =now / past: reject, not unmute
    iso(now + MAX_AHEAD_366D_MS + 1),
    "9999-01-01T00:00:00Z", // no forever mute
  ];
  for (const muteUntil of bad)
    await assert.rejects(
      s.chatControls.set(a, { room: group, muteUntil }),
      invalid, String(muteUntil));

  // Atomicity: bad mute bundled with a pin flip applies nothing.
  await assert.rejects(s.chatControls.set(a,
    { room: group, pinned: false, muteUntil: at }), invalid);
  const listed = await s.chatControls.list(a);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].pinned, true);
  assert.equal(listed[0].version, 6);
  assert.equal(muteMs(listed[0]), null);

  // Boundaries: now+1ms and exactly now+366d accepted.
  v = await s.chatControls.set(a, { room: group, muteUntil: iso(now + 1) });
  assert.equal(v.version, 7); assert.equal(muteMs(v), now + 1);
  v = await s.chatControls.set(a,
    { room: group, muteUntil: iso(now + MAX_AHEAD_366D_MS) });
  assert.equal(v.version, 8);
  assert.equal(muteMs(v), now + MAX_AHEAD_366D_MS);
  v = await s.chatControls.set(a, { room: group, muteUntil: null });
  assert.equal(v.version, 9);

  // Ordering preserved: muteUntil validated pre-transaction, so a
  // bad value beats unavailable (non-member) and id_conflict
  // (stale expectedVersion); a good value reaches those checks.
  await assert.rejects(s.chatControls.set(outsider,
    { room: group, muteUntil: at }), invalid);
  await assert.rejects(s.chatControls.set(outsider,
    { room: group, muteUntil: iso(at) }),
    (e) => e.code === "unavailable");
  await assert.rejects(s.chatControls.set(a,
    { room: group, muteUntil: at, expectedVersion: 0 }), invalid);
  await assert.rejects(s.chatControls.set(a,
    { room: group, muteUntil: iso(at), expectedVersion: 0 }),
    (e) => e.code === "id_conflict");

  // Expired stored mute returns as a past timestamp, never nulled
  // (simulated by writing the past instant directly, as time
  // passing would leave it).
  await db.transaction((c) => c.query(
    "UPDATE orbit_chat_prefs SET mute_until=$1 WHERE room_id=$2",
    [new Date(now - 1000), group]));
  const expired = await s.chatControls.list(a);
  assert.equal(muteMs(expired[0]), now - 1000);
});

test("meetups startsAt on shared helper: fractional-6 in, +15:00 out", async (t) => {
  const { group, s, a, now } = await setup(t);
  const base = Math.ceil((now + 86400_000) / 1000) * 1000;
  // Widened vs old inline regex (1-3): Dart-microsecond form.
  const m = await s.meetups.create(a, { room: group, title: "Adda",
    startsAt: iso(base).replace(".000Z", ".123456Z") });
  assert.equal(new Date(m.startsAt).getTime(), base + 123);
  // +06:00 canonical form still accepted, same instant.
  const m2 = await s.meetups.create(a, { room: group,
    startsAt: plus06(base + 3600_000) });
  assert.equal(new Date(m2.startsAt).getTime(), base + 3600_000);
  // Narrowed vs old inline regex: nonexistent offsets reject;
  // lenient forms were already rejected and stay rejected.
  for (const startsAt of [
    iso(base + 15 * 3600_000).replace("Z", "+15:00"),
    iso(base).slice(0, 19), base, "2027-02-31T00:00:00Z",
    iso(now), iso(now + MAX_AHEAD_366D_MS + 1),
  ]) await assert.rejects(
    s.meetups.create(a, { room: group, startsAt }),
    invalid, String(startsAt));
});
