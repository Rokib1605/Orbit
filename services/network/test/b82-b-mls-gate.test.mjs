// B82-B MLS promotion gate checker: pure fail-closed
// evidence evaluation for leaving the lab. Fixtures are
// synthetic evidence judged by the checker only; no real
// MLS library, device, review or owner claim is made.
// a05 + b37_mls_adapter stay OFF, 0/56, production 48.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { evaluateMlsGate, MLS_GATE_KINDS,
  MLS_GATE_ENVIRONMENTS, MLS_GATE_MAX_AGE_DAYS,
  MLS_GATE_CIPHERSUITE }
  from "../mls-promotion-gate.mjs";

const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);
const ISO = new Date(NOW).toISOString();
const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5";
const OTHER_COMMIT =
  "9b1f4c72d8a03e5f61c9472ab5d0e83f16c2a495";
const HASH = {
  library_pin:
    "150cd629322af7cb7f1606dd3fc104f9c2a5c89e08d994792c8a62404731119e",
  test_vectors:
    "d4ba30c22c2f5dc540e7e7e5a832b7c718564a06fbdad79fe1b2712c723cebdf",
  interop:
    "4a076fa21d60078a06d12f23cdafbe70721aee57366b634b6e5528893334d561",
  device_two_phone:
    "c17d5d896d178282c2acc04d9d0ff6c6c5515f8d08b10c3ef4f7c2dd79abace3",
  keystore_review:
    "e2eda96142f4bfbbf283742728af04a8e6866e8e45566f9c0e9f16052c8bff91",
  external_crypto_review:
    "dd1cb8be6a55da5b6231c28d27938d38987348acc056b479f4ed57d8c67e9ade",
  supply_chain:
    "3282d1b1609638b034e9a7fec0b2c0efd08f14f5cdd2bb4aaf80f7a6436f0d12",
  owner_approval:
    "47e8bde0bc11bfa1a96b5918451ac463253fde77b74602b8374f9773e62a2bf3",
};
const LOCKFILE_HASH =
  "be7b36196ceee38efd6208bf0b229c22b5cf97fd5062961469c44292747a1f94";
const SBOM_HASH =
  "39f470cdf9d2fb3a6c3e06f70dfbeb70d6c76ebde48187e5b3f70077040453c1";
const PINNED = {
  library_pin: { libraryName: "openmls",
    libraryVersion: "0.7.1",
    source: "https://crates.io/crates/openmls",
    lockfileHash: LOCKFILE_HASH, ciphersuite: 1 },
  test_vectors: { vectorSet: "mls-wg-test-vectors",
    vectorsPassed: 128, vectorsTotal: 128 },
  interop: { peerImplementation: "mls-rs",
    peerVersion: "0.40.0",
    scenariosPassed: 24, scenariosTotal: 24 },
  device_two_phone: { deviceCount: 2,
    platform: "android" },
  keystore_review: { reviewer: "keystore-reviewer-a",
    findingsOpen: 0 },
  external_crypto_review: {
    reviewer: "external-crypto-reviewer-b",
    findingsOpen: 0 },
  supply_chain: { lockfileHash: LOCKFILE_HASH,
    sbomHash: SBOM_HASH },
  owner_approval: { approver: "adda-owner",
    scope: "mls_promotion" },
};
const entry = (kind, over = {}) => ({
  kind, environment: MLS_GATE_ENVIRONMENTS[kind],
  result: "pass", commit: COMMIT,
  artifactHash: HASH[kind], at: ISO,
  ...structuredClone(PINNED[kind]), ...over });
const full = () => MLS_GATE_KINDS.map((k) => entry(k));
const gate = (evidence, options = { now: NOW }) =>
  evaluateMlsGate(evidence, options);
const blocked = (r, kind) => {
  assert.equal(r.eligibleForOwnerPromotion, false);
  assert.equal(r.promoted, false);
  assert.equal(r.a05MayLeaveLab, false);
  if (kind) assert.ok(
    r.missing.includes(kind) ||
    r.refused.some((x) => x.startsWith(`${kind}:`)),
    `expected ${kind} missing/refused, got ` +
    JSON.stringify(r));
};

test("B82B-1 complete evidence is only eligible, never promoted", () => {
  const r = gate(full().reverse(),
    { now: NOW, expectedCommit: COMMIT });
  assert.deepEqual(r, { eligibleForOwnerPromotion: true,
    promoted: false, a05MayLeaveLab: false,
    missing: [], refused: [] });
  assert.ok(Object.isFrozen(r));
  assert.ok(Object.isFrozen(r.missing));
  assert.ok(Object.isFrozen(r.refused));
  assert.ok(Object.isFrozen(MLS_GATE_KINDS));
  assert.ok(Object.isFrozen(MLS_GATE_ENVIRONMENTS));
  assert.equal(MLS_GATE_MAX_AGE_DAYS, 90);
  assert.equal(MLS_GATE_CIPHERSUITE, 1);
  assert.deepEqual([...MLS_GATE_KINDS], [
    "library_pin", "test_vectors", "interop",
    "device_two_phone", "keystore_review",
    "external_crypto_review", "supply_chain",
    "owner_approval"]);
});

test("B82B-2 each missing kind is named, nothing else refused", () => {
  for (const kind of MLS_GATE_KINDS) {
    const r = gate(full().filter((e) => e.kind !== kind));
    blocked(r, kind);
    assert.deepEqual(r.missing, [kind]);
    assert.deepEqual(r.refused, []);
  }
  const empty = gate([]);
  blocked(empty);
  assert.deepEqual(empty.missing, [...MLS_GATE_KINDS]);
});

test("B82B-3 synthetic/lab/emulator/staging environments refused", () => {
  for (const env of ["synthetic", "lab", "emulator",
      "staging-synthetic", "staging", "local",
      "physical_device", ""]) {
    const ev = full();
    ev[3] = entry("device_two_phone", { environment: env });
    // physical_device is the one accepted label.
    if (env === "physical_device") {
      assert.equal(gate(ev).eligibleForOwnerPromotion,
        true);
    } else blocked(gate(ev), "device_two_phone");
  }
  for (const kind of MLS_GATE_KINDS) {
    const ev = full();
    const i = ev.findIndex((e) => e.kind === kind);
    ev[i] = entry(kind, { environment: "synthetic" });
    blocked(gate(ev), kind);
    ev[i] = entry(kind, { result: "fail" });
    blocked(gate(ev), kind);
    ev[i] = entry(kind, { result: "PASS" });
    blocked(gate(ev), kind);
  }
});

test("B82B-4 library pin: ciphersuite 1 only, pinned fields exact", () => {
  for (const over of [
    { ciphersuite: 0 }, { ciphersuite: 2 },
    { ciphersuite: "1" }, { ciphersuite: 1.0 + 0.5 },
    { libraryName: "" }, { libraryName: "test" },
    { libraryName: "synthetic-mls" },
    { libraryVersion: "latest" },
    { libraryVersion: "0.0.0" },
    { libraryVersion: "1" },
    { source: "http://crates.io/crates/openmls" },
    { source: "https://example.com/openmls" },
    { source: "https://localhost/openmls" },
    { source: "crates.io" },
    { lockfileHash: "0".repeat(64) },
    { lockfileHash: HASH.library_pin },
  ]) {
    const ev = full();
    ev[0] = entry("library_pin", over);
    blocked(gate(ev), "library_pin");
  }
});

test("B82B-5 freshness: 90d cap, 5min skew, strict ISO", () => {
  const at = (ms) => new Date(ms).toISOString();
  const withAt = (value) => {
    const ev = full();
    ev[1] = entry("test_vectors", { at: value });
    return gate(ev);
  };
  assert.equal(withAt(at(NOW - 90 * 86400_000))
    .eligibleForOwnerPromotion, true);
  blocked(withAt(at(NOW - 90 * 86400_000 - 1)),
    "test_vectors");
  assert.equal(withAt(at(NOW + 5 * 60_000))
    .eligibleForOwnerPromotion, true);
  blocked(withAt(at(NOW + 5 * 60_000 + 1)),
    "test_vectors");
  for (const bad of ["2026-02-30T00:00:00Z",
      "2026-12-29T12:00:00+06:00", "2026-12-29",
      "not-a-date", NOW, null])
    blocked(withAt(bad), "test_vectors");
  // Caller may narrow, never widen, the freshness cap.
  blocked(gate(full(), { now: NOW, maxAgeDays: 91 }));
  blocked(gate(full(), { now: NOW, maxAgeDays: 0 }));
  assert.equal(gate(full(), { now: NOW, maxAgeDays: 90 })
    .eligibleForOwnerPromotion, true);
});

test("B82B-6 all evidence must share one real commit", () => {
  const ev = full();
  ev[2] = entry("interop", { commit: OTHER_COMMIT });
  blocked(gate(ev), "interop");
  blocked(gate(full(),
    { now: NOW, expectedCommit: OTHER_COMMIT }));
  for (const commit of ["0".repeat(40),
      "deadbeef".repeat(5), COMMIT.toUpperCase(),
      COMMIT.slice(0, 39), "xyz"])
    blocked(gate(full().map((e) => ({ ...e, commit }))));
});

test("B82B-7 cross-kind artifact hash reuse poisons both slots", () => {
  const ev = full();
  ev[2] = entry("interop",
    { artifactHash: HASH.test_vectors });
  const r = gate(ev);
  blocked(r, "interop");
  blocked(r, "test_vectors");
  // Supply-chain lockfile must be the pinned lockfile.
  const ev2 = full();
  ev2[6] = entry("supply_chain", { lockfileHash: SBOM_HASH,
    sbomHash: LOCKFILE_HASH });
  blocked(gate(ev2), "supply_chain");
  // An artifact hash naming the lockfile/SBOM is reuse.
  const ev3 = full();
  ev3[7] = entry("owner_approval",
    { artifactHash: LOCKFILE_HASH });
  blocked(gate(ev3), "owner_approval");
  const ev4 = full();
  ev4[6] = entry("supply_chain", { sbomHash: HASH.interop });
  blocked(gate(ev4), "supply_chain");
});

test("B82B-8 template/periodic/empty artifact hashes refused", () => {
  const sha256 = (s) => createHash("sha256")
    .update(s).digest("hex");
  const half = HASH.interop.slice(0, 32);
  for (const artifactHash of [
    "0".repeat(64), "deadbeef".repeat(8),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    sha256("test"), sha256("mls"), sha256("openmls"),
    sha256("library_pin"), sha256("pass"), sha256(""),
    half + half, "0123456789abcdef".repeat(4),
    [...HASH.interop].sort().join(""),
    HASH.interop.toUpperCase(), HASH.interop.slice(0, 63),
    sha256(COMMIT), COMMIT + COMMIT.slice(0, 24),
  ]) {
    const ev = full();
    ev[0] = entry("library_pin", { artifactHash });
    blocked(gate(ev), "library_pin");
  }
});

test("B82B-9 exact shapes: waiver/extra/symbol/non-enumerable refused", () => {
  const decorate = [
    (e) => { e.waiver = true; },
    (e) => { e.synthetic = false; },
    (e) => { e[Symbol("waiver")] = true; },
    (e) => Object.defineProperty(e, "waiver",
      { value: true, enumerable: false }),
    (e) => { delete e.at; },
  ];
  for (const fn of decorate) {
    const ev = full();
    fn(ev[0]);
    blocked(gate(ev), "library_pin");
  }
  // Unknown kind, duplicate kind, class instance, junk.
  const unknown = full();
  unknown.push({ ...entry("interop"), kind: "ci" });
  blocked(gate(unknown));
  const dup = full();
  dup.push(entry("interop"));
  blocked(gate(dup), "interop");
  class Entry {}
  const inst = full();
  inst[0] = Object.assign(new Entry(), entry("library_pin"));
  blocked(gate(inst), "library_pin");
  for (const junk of [null, "pass", 42, [], undefined]) {
    const ev = full();
    ev[0] = junk;
    blocked(gate(ev));
  }
});

test("B82B-10 snapshot-once: flipping/throwing getters judged once", () => {
  const ev = full();
  let reads = 0;
  const target = entry("library_pin");
  Object.defineProperty(target, "result", {
    enumerable: true,
    get() { reads++; return reads === 1 ? "pass" : "fail"; },
  });
  ev[0] = target;
  assert.equal(gate(ev).eligibleForOwnerPromotion, true);
  assert.equal(reads, 1);
  const ev2 = full();
  const throwing = entry("library_pin");
  Object.defineProperty(throwing, "commit", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  ev2[0] = throwing;
  blocked(gate(ev2));
});

test("B82B-11 bounded list: iterator never invoked, holes/extras refused", () => {
  let iterated = 0;
  const ev = full();
  ev[Symbol.iterator] = function* () {
    iterated++; yield* full();
  };
  blocked(gate(ev));
  assert.equal(iterated, 0);
  const holed = full();
  delete holed[3];
  blocked(gate(holed));
  const extra = full();
  extra.waiver = true;
  blocked(gate(extra));
  const big = Array.from({ length: 17 },
    () => entry("interop"));
  blocked(gate(big));
  for (const junk of [null, {}, "evidence", 8])
    blocked(gate(junk));
});

test("B82B-12 options exact, now injected (no own clock)", () => {
  blocked(evaluateMlsGate(full()));
  blocked(evaluateMlsGate(full(), {}));
  blocked(evaluateMlsGate(full(), { now: "now" }));
  blocked(evaluateMlsGate(full(),
    { now: NOW, waiver: true }));
  blocked(evaluateMlsGate(full(),
    { now: NOW, [Symbol("waiver")]: true }));
  blocked(evaluateMlsGate(full(),
    { now: NOW, expectedCommit: "0".repeat(40) }));
  const opts = { now: NOW };
  Object.defineProperty(opts, "waiver",
    { value: true, enumerable: false });
  blocked(evaluateMlsGate(full(), opts));
});

test("B82B-13 kind-specific pinned evidence cannot be hollow", () => {
  const cases = [
    ["test_vectors", { vectorsPassed: 127 }],
    ["test_vectors", { vectorsPassed: 0, vectorsTotal: 0 }],
    ["test_vectors", { vectorSet: "synthetic-vectors" }],
    ["interop", { scenariosPassed: 23 }],
    ["interop", { peerImplementation: "openmls" }],
    ["interop", { peerImplementation: "emulator-peer" }],
    ["device_two_phone", { deviceCount: 1 }],
    ["device_two_phone", { deviceCount: 3 }],
    ["device_two_phone", { platform: "emulator" }],
    ["keystore_review", { findingsOpen: 1 }],
    ["external_crypto_review", { findingsOpen: -1 }],
    ["external_crypto_review",
      { reviewer: "keystore-reviewer-a" }],
    ["owner_approval", { scope: "everything" }],
    ["owner_approval", { approver: "external-crypto-reviewer-b" }],
    ["supply_chain", { sbomHash: LOCKFILE_HASH }],
  ];
  for (const [kind, over] of cases) {
    const ev = full();
    const i = ev.findIndex((e) => e.kind === kind);
    ev[i] = entry(kind, over);
    blocked(gate(ev), kind);
  }
});
