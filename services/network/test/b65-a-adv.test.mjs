// B65-A adversarial probe of the newest B64 surfaces:
// F13 audience snapshot (B64-A), tx-pinning wiring
// (B64-B: clock is wiring too), promotion CLI input
// bounds (B64-C). Direct-construction / CLI doubles
// only; flags OFF, 0/56 promoted, no provider claim.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { messageLayerService }
  from "../message-layers.mjs";
import { claimCoverService } from "../claim-cover.mjs";
import { dateKeeperService } from "../datekeeper.mjs";
import { fairMeetService } from "../fairmeet.mjs";
import { focusOrbitService } from "../focus-orbit.mjs";
import { homeCircleService } from "../home-circle.mjs";
import { sinceLeftService } from "../since-left.mjs";
import { skyClockService } from "../sky-clock.mjs";
import { universeService } from "../universe.mjs";

const UUID = "123e4567-e89b-42d3-a456-426614174000";
const UUID2 = "123e4567-e89b-42d3-a456-426614174001";
const code = (c) => (e) => e?.code === c;

test("BA65-1 F13 audience snapshot never invokes a custom iterator and is bounded by length", async () => {
  // Shapeless database: validation must refuse before
  // any transaction, on the pinned elements only.
  const svc = messageLayerService(null, null,
    () => 1_700_000_000_000);
  let iterated = 0;
  const audience = [UUID, UUID2];
  audience[Symbol.iterator] = function* () {
    // Endless in effect: counting, capped here so a
    // regression fails instead of wedging the suite.
    while (iterated < 10_000) { iterated++; yield UUID; }
  };
  await assert.rejects(
    svc.create("a", { room: UUID, rev: 1, audience }),
    code("invalid_request"));
  assert.equal(iterated, 0,
    "custom audience iterator was invoked");
  // Extra own keys on the audience array are shape
  // extras (promotion-evidence parity), not ignored.
  const decorated = [UUID, UUID2];
  decorated.waiver = true;
  await assert.rejects(
    svc.create("a", { room: UUID, rev: 1,
      audience: decorated }),
    code("invalid_request"));
  // Holes are missing indices, not undefined members.
  const sparse = [UUID, , UUID2];
  await assert.rejects(
    svc.create("a", { room: UUID, rev: 1,
      audience: sparse }),
    code("invalid_request"));
  // A plain audience still passes validation and only
  // then hits the shapeless-wiring refusal.
  await assert.rejects(
    svc.create("a", { room: UUID, rev: 1,
      audience: [UUID, UUID2] }),
    code("unavailable"));
});

test("BA65-2 B64-B clock wiring: shapeless/throwing clock refuses unavailable, never raw (8 services)", async () => {
  const resolve = async () =>
    ({ accountId: UUID, deviceId: UUID });
  // Transaction double that runs the callback against
  // an empty-rows db; every op reaches nowMs() before
  // any row-dependent branch (focus/sky take their
  // advisory lock query first, rows [] is fine there).
  const database = { transaction: async (fn) =>
    fn({ query: async () => ({ rows: [], rowCount: 0 }) }) };
  const cases = [
    ["claim-cover", claimCoverService,
      (s) => s.list("a", { room: UUID })],
    ["datekeeper", dateKeeperService,
      (s) => s.delete("a", { id: UUID })],
    ["fairmeet", fairMeetService,
      (s) => s.cancel("a", { id: UUID })],
    ["focus-orbit", focusOrbitService, (s) => s.state("a")],
    ["home-circle", homeCircleService,
      (s) => s.view("a", { id: UUID })],
    ["since-left", sinceLeftService, (s) => s.get("a", {})],
    ["sky-clock", skyClockService, (s) => s.set("a", {
      zone: "dhaka", overrideMinutes: null,
      clientAt: "2026-12-29T00:00:00.000Z" })],
    ["universe", universeService, (s) => s.view("a")],
  ];
  const bad = [];
  for (const [name, factory, op] of cases) {
    for (const clock of [null, "x",
        () => { throw new Error("boom"); }]) {
      try {
        await assert.rejects(
          async () => op(factory(database, resolve, clock)),
          code("unavailable"), name);
      } catch (e) { bad.push(`${name}: ${e.message}`); }
    }
  }
  assert.deepEqual(bad, []);
});

test("BA65-2b focus quietInfo: broken clock stays fail-closed quiet", async () => {
  const resolve = async () =>
    ({ accountId: UUID, deviceId: UUID });
  const database = { transaction: async (fn) =>
    fn({ query: async () => ({ rows: [], rowCount: 0 }) }) };
  for (const clock of [null, "x",
      () => { throw new Error("boom"); },
      () => "not-a-number"]) {
    const svc = focusOrbitService(database, resolve, clock);
    // now omitted: the seam reads its own clock and a
    // broken one must not throw raw into dispatch.
    assert.deepEqual(await svc.quietInfo(UUID),
      { quiet: true, until: null });
  }
  // Working clock + no focus row still reports not-quiet.
  const svc = focusOrbitService(database, resolve,
    () => 1_700_000_000_000);
  assert.deepEqual(await svc.quietInfo(UUID),
    { quiet: false, until: null });
});

test("BA65-3 promotion CLI: manifest read is bounded (FIFO / oversized refuse unreadable, never hang)", () => {
  const CLI = fileURLToPath(new URL(
    "../../../scripts/promotion-evidence-check.mjs",
    import.meta.url));
  // B65 integrator: B sentinel-hex refusal rejects
  // a*40 as expected-commit; use realistic-shaped hex.
  const commit = "4672c18a88586bc74d450d40ef54e36878c5e3f5";
  const run = (file) => spawnSync(process.execPath,
    [CLI, file, "--commit", commit],
    { encoding: "utf8", timeout: 5_000 });
  const dir = mkdtempSync(join(tmpdir(), "b65a-"));
  // A FIFO manifest (e.g. a symlink in a submitted
  // bundle) must not block the reviewer forever.
  const fifo = join(dir, "manifest.fifo");
  const mk = spawnSync("mkfifo", [fifo],
    { encoding: "utf8", timeout: 5_000 });
  assert.equal(mk.status, 0, "mkfifo available");
  const r1 = run(fifo);
  assert.equal(r1.status, 2,
    `fifo: status ${r1.status} signal ${r1.signal}`);
  assert.match(r1.stdout, /manifest_unreadable/);
  // Oversized input refuses unreadable (cap enforced
  // while reading, not after an unbounded read).
  const big = join(dir, "big.json");
  writeFileSync(big, " ".repeat(1_000_001));
  const r2 = run(big);
  assert.equal(r2.status, 2);
  assert.match(r2.stdout, /manifest_unreadable/);
  // A small well-formed but empty-evidence manifest is
  // still judged blocked (exit 1), not unreadable.
  const small = join(dir, "small.json");
  writeFileSync(small, JSON.stringify({
    version: 1, commit,
    generatedAt: new Date().toISOString(),
    evidence: [] }));
  const r3 = run(small);
  assert.equal(r3.status, 1);
  assert.match(r3.stdout, /"verdict": "blocked"/);
});
