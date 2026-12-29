// B57-C: direct-construction database.transaction pinning
// for the remaining feature services named in the B55-C /
// B56-C residuals (presence/relationships/polls/meetups/
// chat-controls/inbox/mood), plus snapshot-once options and
// intrinsic-bind residuals in the same wiring. In integrated
// wiring these receive the frozen sessions facade, but direct
// construction re-read database.transaction per op, so
// swapping it after wiring retargeted every op (verified
// EVIL), shapeless database/resolve crashed raw, and
// relationships/polls/meetups destructured options in the
// signature (throwing getter / null crashed raw). Wiring is
// pinned/snapshotted exactly once; flipping it is inert;
// unreadable wiring fails closed with the pinned error,
// never raw and never a synthetic fallback. Test doubles
// only; no provider, credential or crypto claim, gates
// unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { presence, presenceService } from "../presence.mjs";
import { relationships } from "../relationships.mjs";
import { polls } from "../polls.mjs";
import { meetups } from "../meetups.mjs";
import { chatControls } from "../chat-controls.mjs";
import { inbox } from "../inbox.mjs";
import { moodService } from "../mood.mjs";

const code = (c) => (e) => e?.code === c;
const UUID = "123e4567-e89b-42d3-a456-426614174000";
const resolve = async () => ({ accountId: UUID, deviceId: UUID });
const throwing = (field) => Object.defineProperty({}, field,
  { get() { throw new Error("RAW"); } });

// A database whose transaction records use without running
// the callback (which op ran is not in question -- which
// transaction function was invoked is).
const recordingDb = () => {
  const calls = { good: 0, evil: 0 };
  const db = { transaction: async () => { calls.good++; return "GOOD"; } };
  const swap = () => {
    db.transaction = async () => { calls.evil++; return "EVIL"; };
  };
  return { db, calls, swap };
};
// A database whose transaction runs the callback against a
// stub client, so a shapeless resolve is actually reached.
const runningDb = () => ({
  transaction: async (fn) =>
    fn({ query: async () => ({ rows: [] }) }),
});

// Each case: build(db, resolve, options?) -> service,
// op(service) -> promise reaching the transaction.
const cases = [
  ["presence", (db, r) => presenceService(db, r),
    (s) => s.setPresence("a", { visible: false })],
  ["relationships", (db, r, o) => relationships(db, r, Date.now, o),
    (s) => s.profile("a")],
  ["polls", (db, r, o) => polls(db, r, Date.now, o),
    (s) => s.close("a", { poll: UUID })],
  ["meetups", (db, r, o) => meetups(db, r, Date.now, o),
    (s) => s.list("a", { room: UUID })],
  ["chat-controls", (db, r) => chatControls(db, r),
    (s) => s.list("a")],
  ["inbox", (db, r) => inbox(db, r),
    (s) => s.summary("a", {})],
  ["mood", (db, r) => moodService(db, r),
    (s) => s.list("a")],
];

for (const [name, build, op] of cases) {
  test(`${name}: transaction pinned, shapeless wiring pinned`,
    async () => {
      // Swap after wiring: the pinned transaction runs, the
      // swapped-in one never does.
      const { db, calls, swap } = recordingDb();
      const service = build(db, resolve);
      swap();
      assert.equal(await op(service), "GOOD");
      assert.deepEqual(calls, { good: 1, evil: 0 });
      // Shapeless / unreadable database: pinned unavailable,
      // never a raw TypeError from the first op.
      for (const bad of [null, {}, "x", throwing("transaction"),
          { transaction: 42 }])
        await assert.rejects(async () => op(build(bad, resolve)),
          code("unavailable"));
      // Shapeless resolve: pinned sign_in once the callback
      // is reached, never raw.
      await assert.rejects(async () => op(build(runningDb(), null)),
        code("sign_in"));
      await assert.rejects(async () => op(build(runningDb(), "x")),
        code("sign_in"));
    });
}

test("options: snapshot once, unreadable = features off", () => {
  // relationships/polls/meetups destructured options in the
  // signature: throwing getter / null / array crashed raw.
  const { db } = recordingDb();
  for (const [, build] of cases.slice(1, 4))
    for (const bad of [throwing("digestEnabled"), null, [], "x"])
      assert.ok(build(db, resolve, bad));
  // Each option field is read exactly once.
  let reads = 0;
  const opts = {};
  for (const field of ["remindersEnabled", "digestEnabled",
      "coverEnabled"])
    Object.defineProperty(opts, field,
      { get() { reads++; return false; } });
  assert.ok(meetups(db, resolve, Date.now, opts));
  assert.equal(reads, 3);
  reads = 0;
  const pollOpts = {};
  for (const field of ["remindersEnabled", "digestEnabled"])
    Object.defineProperty(pollOpts, field,
      { get() { reads++; return false; } });
  assert.ok(polls(db, resolve, Date.now, pollOpts));
  assert.equal(reads, 2);
  // Pure presence factory: same destructured-signature
  // residual, pinned TTL refusal instead of raw.
  for (const bad of [throwing("typingTtlMs"), null, [], "x"])
    assert.throws(() => presence(bad),
      /presence TTLs must be integers/);
  assert.ok(presence());
  assert.ok(presence({ typingTtlMs: 1000 }));
});

test("inbox: delivery sync pinned, shapeless fails closed",
  async () => {
    // deliveryApi.sync was re-read per room: swapping it
    // after wiring fabricated sync pages.
    const calls = { good: 0, evil: 0 };
    const api = { sync: async () => {
      calls.good++;
      return { events: [], rev: 0, floor: 0, next: 0 };
    } };
    const service = inbox(runningDb(), resolve, api);
    api.sync = async () => {
      calls.evil++;
      return { events: [{ seq: 1, kind: "message" }] };
    };
    const out = await service.syncAll("a",
      { cursors: { [UUID]: 0 }, waitMs: 0 });
    assert.deepEqual(calls, { good: 1, evil: 0 });
    assert.deepEqual(out.rooms[UUID].events, []);
    // Shapeless / unreadable delivery wiring: pinned
    // unavailable, never raw, never a fabricated page.
    for (const bad of [null, {}, throwing("sync"), { sync: 42 }])
      await assert.rejects(
        inbox(runningDb(), resolve, bad)
          .syncAll("a", { cursors: {}, waitMs: 0 }),
        code("unavailable"));
  });

test("broken clock wiring fails closed, never raw", async () => {
  // Non-function / throwing clocks crashed raw in polls
  // nowMs, relationships saneNow, meetups boundDate and
  // chat-controls set; presence sweep default likewise.
  const { db } = recordingDb();
  const boom = () => { throw new Error("RAW"); };
  await assert.rejects(
    polls(db, resolve, boom).close("a", { poll: UUID }),
    code("unavailable"));
  await assert.rejects(
    polls(db, resolve, null).close("a", { poll: UUID }),
    code("unavailable"));
  const running = runningDb();
  // Meetups list consults the clock (boundDate) after the
  // membership check: stub a member row so it is reached.
  const memberDb = { transaction: async (fn) => fn({
    query: async (sql) => ({ rows: sql.includes("orbit_rooms")
      ? [{ kind: "group", owner: UUID, revision: 1 }]
      : [{ ok: 1 }] }),
  }) };
  await assert.rejects(
    meetups(memberDb, resolve, boom).list("a", { room: UUID }),
    code("unavailable"));
  await assert.rejects(
    relationships(running, resolve, boom).invite("a"),
    code("unavailable"));
  // chat-controls: a state-changing mute under a broken
  // clock refuses instead of crashing raw.
  await assert.rejects(
    chatControls(running, resolve, boom)
      .set("a", { room: UUID, pinned: true }),
    (e) => e?.code !== undefined);
  assert.equal(
    presenceService(db, resolve, boom).sweep(), 0);
  assert.equal(
    presenceService(db, resolve, null).sweep(), 0);
});
