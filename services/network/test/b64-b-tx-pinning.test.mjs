// B64-B: residual direct database.transaction pinning in
// the 28 feature services named in the B63-C residual
// (adda-switch .. wrapped). Each re-read
// database.transaction per op, so swapping it after
// wiring, or a getter/proxy that flips after the first
// read, retargeted every op to a substitute transaction;
// an array/function database pinned its transaction and
// shapeless/unreadable wiring crashed raw. Fix parity
// with polls/B57-C + B63-C: snapshot + pin transaction
// exactly once at construction (intrinsic bind,
// plain-object database only), shapeless wiring refuses
// the pinned unavailable before any query, shapeless
// resolve refuses sign_in. Direct construction only;
// integrated wiring passes the frozen plain sessions
// facade. Test doubles only; no provider/credential/
// crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { addaSwitchService } from "../adda-switch.mjs";
import { blindTypingService } from "../blind-typing.mjs";
import { branchService } from "../branches.mjs";
import { claimCoverService } from "../claim-cover.mjs";
import { dateKeeperService } from "../datekeeper.mjs";
import { digitalTouchService } from "../digital-touch.mjs";
import { echoService } from "../echo.mjs";
import { fairMeetService } from "../fairmeet.mjs";
import { focusOrbitService } from "../focus-orbit.mjs";
import { ghostService } from "../ghost.mjs";
import { homeCircleService } from "../home-circle.mjs";
import { insideJokeService } from "../inside-joke.mjs";
import { liveThoughtsService } from "../live-thoughts.mjs";
import { liveTranslationService }
  from "../live-translation.mjs";
import { memoryEngineService } from "../memory-engine.mjs";
import { memorySearchService } from "../memory-search.mjs";
import { messageTeleportService }
  from "../message-teleport.mjs";
import { mutualWishesService } from "../mutual-wishes.mjs";
import { parallelWatchService } from "../parallel-watch.mjs";
import { passTheMicService } from "../pass-the-mic.mjs";
import { pulseService } from "../pulse.mjs";
import { sameMinuteService } from "../same-minute.mjs";
import { sinceLeftService } from "../since-left.mjs";
import { skyClockService } from "../sky-clock.mjs";
import { soundTablesService } from "../sound-tables.mjs";
import { universeService } from "../universe.mjs";
import { whoSaidItService } from "../who-said-it.mjs";
import { wrappedService } from "../wrapped.mjs";

const UUID = "123e4567-e89b-42d3-a456-426614174000";
const UUID2 = "123e4567-e89b-42d3-a456-426614174001";
const NOW = 1_700_000_000_000;
const resolve = async () => ({ accountId: UUID, deviceId: UUID });
const code = (c) => (e) => e?.code === c;

// One op per service that reaches the transaction and
// returns its result. The recording transaction never
// runs the callback, so which transaction function was
// invoked is the whole question.
const cases = [
  ["adda-switch", addaSwitchService,
    (s) => s.state("a", { room: UUID })],
  ["blind-typing", blindTypingService,
    (s) => s.state("a", { room: UUID })],
  ["branches", branchService,
    (s) => s.list("a", { room: UUID })],
  ["claim-cover", claimCoverService,
    (s) => s.list("a", { room: UUID })],
  ["datekeeper", dateKeeperService, (s) => s.list("a")],
  ["digital-touch", digitalTouchService,
    (s) => s.inbox("a")],
  ["echo", echoService,
    (s) => s.today("a", { room: UUID, rev: 1 })],
  ["fairmeet", fairMeetService,
    (s) => s.list("a", { room: UUID })],
  ["focus-orbit", focusOrbitService, (s) => s.state("a")],
  ["ghost", ghostService,
    (s) => s.list("a", { room: UUID })],
  ["home-circle", homeCircleService, (s) => s.list("a")],
  ["inside-joke", insideJokeService,
    (s) => s.list("a", { room: UUID })],
  ["live-thoughts", liveThoughtsService,
    (s) => s.state("a", { room: UUID })],
  ["live-translation", liveTranslationService,
    (s) => s.glossaryList("a", {})],
  ["memory-engine", memoryEngineService,
    (s) => s.list("a", {})],
  ["memory-search", memorySearchService,
    (s) => s.list("a", {})],
  ["message-teleport", messageTeleportService,
    (s) => s.list("a", {})],
  ["mutual-wishes", mutualWishesService,
    (s) => s.state("a", { to: UUID2 })],
  ["parallel-watch", parallelWatchService,
    (s) => s.state("a", { room: UUID })],
  ["pass-the-mic", passTheMicService,
    (s) => s.state("a", { room: UUID, session: UUID })],
  ["pulse", pulseService, (s) => s.today("a")],
  ["same-minute", sameMinuteService,
    (s) => s.state("a", { room: UUID, session: UUID })],
  ["since-left", sinceLeftService, (s) => s.get("a", {})],
  ["sky-clock", skyClockService, (s) => s.get("a")],
  ["sound-tables", soundTablesService,
    (s) => s.list("a", { room: UUID })],
  ["universe", universeService,
    (s) => s.consentList("a")],
  ["who-said-it", whoSaidItService,
    (s) => s.state("a", { room: UUID, session: UUID })],
  ["wrapped", wrappedService, (s) => s.consentGet("a")],
];
assert.equal(cases.length, 28);

const build = (factory, db, res = resolve) =>
  factory(db, res, () => NOW);
// Recording good/evil transaction pair.
const pair = () => {
  const calls = { good: 0, evil: 0 };
  const good = async () => { calls.good++; return "GOOD"; };
  const evil = async () => { calls.evil++; return "EVIL"; };
  return { calls, good, evil };
};

// Run fn over all 28 cases, collecting every failure so
// one service cannot mask the rest.
const eachCase = async (fn) => {
  const bad = [];
  for (const [name, factory, op] of cases) {
    try { await fn(name, factory, op); }
    catch (e) { bad.push(`${name}: ${e?.message ?? e}`); }
  }
  assert.deepEqual(bad, []);
};

test("28 services: swap after wiring never retargets tx",
  async () => {
    await eachCase(async (name, factory, op) => {
      const { calls, good, evil } = pair();
      const db = { transaction: good };
      const svc = build(factory, db);
      db.transaction = evil;
      assert.equal(await op(svc), "GOOD", name);
      assert.ok(calls.good >= 1, name);
      assert.equal(calls.evil, 0, `${name}: swapped tx ran`);
    });
  });

test("28 services: flipping getter read exactly once",
  async () => {
    await eachCase(async (name, factory, op) => {
      const { calls, good, evil } = pair();
      let reads = 0;
      const db = {};
      Object.defineProperty(db, "transaction", {
        enumerable: true,
        get: () => (++reads === 1 ? good : evil),
      });
      const svc = build(factory, db);
      assert.equal(await op(svc), "GOOD", name);
      assert.equal(await op(svc), "GOOD", name);
      assert.equal(reads, 1, `${name}: tx re-read`);
      assert.equal(calls.evil, 0, `${name}: flipped tx ran`);
    });
  });

test("28 services: flipping proxy never retargets tx",
  async () => {
    await eachCase(async (name, factory, op) => {
      const { calls, good, evil } = pair();
      let reads = 0;
      const db = new Proxy({}, {
        get: (target, prop) => {
          if (prop !== "transaction") return target[prop];
          return ++reads === 1 ? good : evil;
        },
      });
      const svc = build(factory, db);
      assert.equal(await op(svc), "GOOD", name);
      assert.equal(await op(svc), "GOOD", name);
      assert.equal(reads, 1, `${name}: tx re-read via proxy`);
      assert.equal(calls.evil, 0, `${name}: proxy tx ran`);
    });
  });

test("28 services: shapeless database refuses unavailable",
  async () => {
    await eachCase(async (name, factory, op) => {
      const { calls, good } = pair();
      const shapeless = [
        Object.assign([], { transaction: good }),
        Object.assign(() => {}, { transaction: good }),
        null, undefined, {}, { transaction: "x" },
        { transaction: null },
      ];
      // Throwing getter: construction must not crash raw.
      const throwing = {};
      Object.defineProperty(throwing, "transaction", {
        enumerable: true,
        get: () => { throw new Error("boom"); },
      });
      shapeless.push(throwing);
      for (const db of shapeless) {
        const svc = build(factory, db);
        await assert.rejects(async () => op(svc),
          code("unavailable"), name);
      }
      assert.equal(calls.good, 0,
        `${name}: shapeless tx ran`);
      // Plain-object wiring still reaches the transaction.
      const svc = build(factory, { transaction: good });
      assert.equal(await op(svc), "GOOD", name);
      assert.ok(calls.good >= 1, name);
    });
  });

test("28 services: intrinsic bind, this preserved",
  async () => {
    await eachCase(async (name, factory, op) => {
      const db = {};
      const tx = function () {
        return Promise.resolve(
          this === db ? "GOOD" : "WRONG-THIS");
      };
      // Own .bind substitution must not be honoured.
      tx.bind = () => async () => "EVIL";
      db.transaction = tx;
      assert.equal(await op(build(factory, db)), "GOOD",
        name);
    });
  });

test("28 services: shapeless resolve refuses sign_in",
  async () => {
    await eachCase(async (name, factory, op) => {
      const { calls, good } = pair();
      const svc = build(factory, { transaction: good },
        null);
      await assert.rejects(async () => op(svc),
        code("sign_in"), name);
      assert.equal(calls.good, 0,
        `${name}: tx ran without resolve`);
    });
  });

test("focus quietInfo: shapeless tx stays fail-closed quiet",
  async () => {
    const { good } = pair();
    for (const db of [null, {}, { transaction: null },
      Object.assign([], { transaction: good })]) {
      const svc = build(focusOrbitService, db);
      assert.deepEqual(await svc.quietInfo(UUID, NOW),
        { quiet: true, until: null });
    }
    // Internal seam needs no resolve: a running tx with
    // no focus row reports not-quiet even if resolve is
    // shapeless.
    const running = { transaction: async (fn) =>
      fn({ query: async () => ({ rows: [] }) }) };
    const svc = build(focusOrbitService, running, null);
    assert.deepEqual(await svc.quietInfo(UUID, NOW),
      { quiet: false, until: null });
  });
