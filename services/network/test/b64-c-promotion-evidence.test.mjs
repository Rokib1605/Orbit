// B64-C provider/promotion evidence hardening:
// snapshot-pinned evidence array, exact plain-object
// shapes, zero-sentinel + cross-kind artifact reuse,
// mandatory CLI commit pin, duplicate JSON keys.
// No real PG/CI/device/provider claim: fixtures are
// synthetic manifests judged by the fail-closed
// checker only; flags OFF, 0/56 promoted.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePromotion, evaluatePromotionGate,
  PROMOTION_FEATURES, PROMOTION_EVIDENCE_KINDS }
  from "../promotion-evidence.mjs";

const NOW = Date.UTC(2026, 11, 29, 0, 0);
const ISO = new Date(NOW).toISOString();
const COMMIT = "4672c18a88586bc74d450d40ef54e36878c5e3f5"; // B65-B realistic fixture
const ENV = { real_postgres: "real_postgres", ci: "ci",
  device: "physical_device", provider: "provider",
  owner_approval: "owner", security_review: "review" };
// One distinct artifact per evidence kind; reuse within
// a kind (one CI run covering all features) is allowed.
const HASH = {
  real_postgres: "111966f3307173a69adf5faef29a843bcc866d71af13bb2a32bb0944100f3c9e",
  ci: "c858d3902a3fd4ca792b3afec6129b8e026cf31c774818ff3c5364c1ab4e69ae",
  device: "e5cf893445a188d8e0948a10819ee8541c44b309deb40ee99cc3c92397af4caf",
  provider: "c7c89c7e87a7e8818ed6d4aee6703f64321b41ac3bcc4ecf8608c07c8ceaaf7b",
  owner_approval: "a441776b5ed08fa9db12d43f6594120691375decfe685c8405ac5fa56198250d",
  security_review: "0fce54b7d231c0a68f01f9928b91d285b8f6c20820f1900129a91b5ab5c87197", };
const fullManifest = () => ({ version: 1, commit: COMMIT,
  generatedAt: ISO,
  evidence: PROMOTION_FEATURES.flatMap((feature) =>
    PROMOTION_EVIDENCE_KINDS.map((kind) => ({
      feature, kind, result: "pass", commit: COMMIT,
      artifactSha256: HASH[kind], capturedAt: ISO,
      environment: ENV[kind], synthetic: false }))) });
const CLI = fileURLToPath(new URL(
  "../../../scripts/promotion-evidence-check.mjs",
  import.meta.url));
const runCli = (args) => spawnSync(process.execPath,
  [CLI, ...args], { encoding: "utf8", timeout: 10_000 });
const cliManifest = (raw) => {
  const dir = mkdtempSync(join(tmpdir(), "b64c-"));
  const file = join(dir, "manifest.json");
  const nowIso = new Date().toISOString();
  const manifest = fullManifest();
  manifest.generatedAt = nowIso;
  for (const e of manifest.evidence) e.capturedAt = nowIso;
  writeFileSync(file, raw ?? JSON.stringify(manifest));
  return { file, manifest, nowIso };
};

test("B64C-1 evidence array is snapshot-pinned: iterator laundering and unbounded iteration fail closed", () => {
  const clean = evaluatePromotion(fullManifest(),
    { now: NOW });
  assert.equal(clean.verdict,
    "eligible_for_owner_promotion");
  assert.equal(clean.promotedCount, 0);
  // Length-0 array whose custom iterator yields a full
  // passing set: the judged evidence must be the pinned
  // elements, never iterator output.
  const laundered = fullManifest();
  const full = laundered.evidence;
  const arr = [];
  arr[Symbol.iterator] = function* () { yield* full; };
  laundered.evidence = arr;
  const r = evaluatePromotion(laundered, { now: NOW });
  assert.equal(r.verdict, "blocked");
  assert.equal(r.eligibleCount, 0);
  // Extra own properties on the evidence array (string,
  // symbol, non-enumerable) are waiver-shaped extras.
  for (const decorate of [
    (a) => { a.waiver = true; },
    (a) => { a[Symbol("waiver")] = true; },
    (a) => Object.defineProperty(a, "waiver",
      { value: true, enumerable: false }),
  ]) {
    const m = fullManifest();
    decorate(m.evidence);
    const bad = evaluatePromotion(m, { now: NOW });
    assert.equal(bad.verdict, "blocked");
    assert.equal(bad.eligibleCount, 0);
  }
  // Proxy length flips after the first read: length is
  // read once and pinned, reads stay bounded.
  const proxied = fullManifest();
  let lenReads = 0;
  proxied.evidence = new Proxy(proxied.evidence, {
    get(target, prop, receiver) {
      if (prop === "length") {
        lenReads++;
        return lenReads === 1 ? target.length : 999_999;
      }
      return Reflect.get(target, prop, receiver);
    } });
  const pinned = evaluatePromotion(proxied, { now: NOW });
  assert.equal(pinned.verdict,
    "eligible_for_owner_promotion");
  assert.equal(lenReads, 1);
  // Infinite iterator must not hang the checker (child
  // process so a regression times out instead of
  // wedging the suite).
  const moduleUrl = new URL("../promotion-evidence.mjs",
    import.meta.url).href;
  const child = spawnSync(process.execPath, [
    "--input-type=module", "-e", `
      import { evaluatePromotion } from ${JSON.stringify(moduleUrl)};
      const iso = new Date(${NOW}).toISOString();
      const commit = "4672c18a88586bc74d450d40ef54e36878c5e3f5";
      const evidence = [];
      evidence[Symbol.iterator] = function* () {
        while (true) yield { feature: "F01", kind: "ci",
          result: "pass", commit,
          artifactSha256: "c858d3902a3fd4ca792b3afec6129b8e026cf31c774818ff3c5364c1ab4e69ae", capturedAt: iso,
          environment: "ci", synthetic: false };
      };
      const r = evaluatePromotion(
        { version: 1, commit, generatedAt: iso, evidence },
        { now: ${NOW} });
      console.log(r.verdict, r.eligibleCount, r.promotedCount);
    `], { encoding: "utf8", timeout: 5_000 });
  assert.equal(child.status, 0,
    `infinite iterator child: ${child.error ?? child.stderr}`);
  assert.match(child.stdout, /blocked 0 0/);
});

test("B64C-2 exact plain-object shapes: non-enumerable extras, options extras, class instances fail closed", () => {
  class Shape {}
  const cases = [];
  const nonEnumManifest = fullManifest();
  Object.defineProperty(nonEnumManifest, "waiver",
    { value: true, enumerable: false });
  cases.push(nonEnumManifest);
  const nonEnumEntry = fullManifest();
  Object.defineProperty(nonEnumEntry.evidence[0], "waiver",
    { value: true, enumerable: false });
  cases.push(nonEnumEntry);
  cases.push(Object.assign(new Shape(), fullManifest()));
  const classEntries = fullManifest();
  classEntries.evidence = classEntries.evidence.map(
    (e) => Object.assign(new Shape(), e));
  cases.push(classEntries);
  for (const m of cases) {
    const r = evaluatePromotion(m, { now: NOW });
    assert.equal(r.verdict, "blocked");
    assert.equal(r.eligibleCount, 0);
    assert.equal(r.promotedCount, 0);
  }
  for (const opts of [{ now: NOW, waiver: true },
      { now: NOW, promote: true },
      Object.assign(new Shape(), { now: NOW })]) {
    const r = evaluatePromotion(fullManifest(), opts);
    assert.equal(r.verdict, "blocked");
    assert.equal(r.eligibleCount, 0);
  }
  const symOpts = { now: NOW };
  symOpts[Symbol("waiver")] = true;
  assert.equal(evaluatePromotion(fullManifest(), symOpts)
    .verdict, "blocked");
  // Null-prototype plain objects (JSON-shaped) still pass.
  const nullProto = Object.assign(
    Object.create(null), fullManifest());
  nullProto.evidence = nullProto.evidence.map(
    (e) => Object.assign(Object.create(null), e));
  assert.equal(evaluatePromotion(nullProto, { now: NOW })
    .verdict, "eligible_for_owner_promotion");
});

test("B64C-3 zero sentinels, cross-kind artifact reuse and stale manifest fail closed", () => {
  const zeroCommit = fullManifest();
  zeroCommit.commit = "0".repeat(40);
  for (const e of zeroCommit.evidence)
    e.commit = "0".repeat(40);
  assert.equal(evaluatePromotion(zeroCommit, { now: NOW })
    .eligibleCount, 0);
  const zeroHash = fullManifest();
  for (const e of zeroHash.evidence)
    if (e.kind === "provider")
      e.artifactSha256 = "0".repeat(64);
  const zh = evaluatePromotion(zeroHash, { now: NOW });
  assert.equal(zh.verdict, "blocked");
  assert.equal(zh.eligibleCount, 0);
  assert.ok(zh.blockers.F01.includes(
    "artifact_hash_provider"));
  // One copied artifact hash claiming to be real PG, CI,
  // physical device, provider, owner approval and
  // security review evidence at once is not six kinds
  // of evidence.
  const copied = fullManifest();
  for (const e of copied.evidence)
    e.artifactSha256 = "c66cf5a06b51e90b422d5005fef6c02af4939f9141e4c4896adea7dbc4ce7340";
  const cp = evaluatePromotion(copied, { now: NOW });
  assert.equal(cp.verdict, "blocked");
  assert.equal(cp.eligibleCount, 0);
  assert.equal(cp.promotedCount, 0);
  assert.ok(cp.blockers.F01.includes(
    "artifact_reuse_provider"));
  assert.ok(cp.blockers.F01.includes(
    "artifact_reuse_device"));
  // Precision: F01 provider reusing F02's device artifact
  // poisons exactly those two feature/kind slots.
  const pair = fullManifest();
  pair.evidence.find((e) => e.feature === "F01" &&
    e.kind === "provider").artifactSha256 = HASH.device;
  // Isolate: give every other device entry its own hash
  // so only F02/device shares with F01/provider.
  for (const e of pair.evidence)
    if (e.kind === "device" && e.feature !== "F02")
      e.artifactSha256 = "b2f320c8e1f6d206eee9b75649bf300e9238cb4d44dd44609842ce673e6ce825";
  const pr = evaluatePromotion(pair, { now: NOW });
  assert.equal(pr.verdict, "blocked");
  assert.equal(pr.eligibleCount, 54);
  assert.ok(!pr.eligible.includes("F01"));
  assert.ok(!pr.eligible.includes("F02"));
  assert.ok(pr.blockers.F01.includes(
    "artifact_reuse_provider"));
  assert.ok(pr.blockers.F02.includes(
    "artifact_reuse_device"));
  // Manifest generated beyond the freshness cap is stale
  // even if its evidence sits inside the skew edge.
  const staleManifest = fullManifest();
  staleManifest.generatedAt =
    new Date(NOW - 91 * 86400_000).toISOString();
  for (const e of staleManifest.evidence)
    e.capturedAt = staleManifest.generatedAt;
  const sm = evaluatePromotion(staleManifest, { now: NOW });
  assert.equal(sm.verdict, "blocked");
  assert.equal(sm.eligibleCount, 0);
});

test("B64C-4 CLI requires exactly one --commit pin; appended duplicate pin cannot override", () => {
  const { file } = cliManifest();
  const noPin = runCli([file]);
  assert.equal(noPin.status, 2,
    `no pin: ${noPin.stdout} ${noPin.stderr}`);
  assert.doesNotMatch(noPin.stdout,
    /eligible_for_owner_promotion/);
  for (const args of [
    [file, "--commit", "bdf31b6aec4f0e350b062b3aa40433a5a3ef05d0",
      "--commit", COMMIT],
    [file, "--commit", COMMIT,
      "--commit", COMMIT],
    [file, "--commit", "not-hex"],
    [file, "--commit", "0".repeat(40)],
  ]) {
    const r = runCli(args);
    assert.notEqual(r.status, 0, args.join(" "));
    assert.doesNotMatch(r.stdout,
      /"verdict": "eligible_for_owner_promotion"/);
  }
  const wrong = runCli([file, "--commit", "bdf31b6aec4f0e350b062b3aa40433a5a3ef05d0"]);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stdout, /"verdict": "blocked"/);
  const ok = runCli([file, "--commit", COMMIT]);
  assert.equal(ok.status, 0, ok.stderr);
  const verdict = JSON.parse(ok.stdout);
  assert.equal(verdict.verdict,
    "eligible_for_owner_promotion");
  assert.equal(verdict.promotedCount, 0);
  assert.equal(verdict.eligibleCount, 56);
});

test("B64C-5 CLI rejects duplicate JSON keys, including escaped and nested duplicates", () => {
  const { manifest, nowIso } = cliManifest();
  const evidence = JSON.stringify(manifest.evidence);
  const dupTop = `{"version":1,"commit":"${COMMIT}",` +
    `"generatedAt":"${nowIso}","evidence":[],` +
    `"evidence":${evidence}}`;
  const dupEscaped = `{"version":1,"commit":"${COMMIT}",` +
    `"generatedAt":"${nowIso}","evidence":${evidence},` +
    `"evid\\u0065nce":[]}`;
  const entry = { ...manifest.evidence[0] };
  const dupNestedEntry =
    `{"feature":"${entry.feature}","kind":"${entry.kind}",` +
    `"result":"fail","result":"pass",` +
    `"commit":"${COMMIT}",` +
    `"artifactSha256":"${entry.artifactSha256}",` +
    `"capturedAt":"${nowIso}",` +
    `"environment":"${entry.environment}",` +
    `"synthetic":false}`;
  const dupNested = `{"version":1,"commit":"${COMMIT}",` +
    `"generatedAt":"${nowIso}","evidence":[` +
    `${dupNestedEntry},` +
    `${manifest.evidence.slice(1)
      .map((e) => JSON.stringify(e)).join(",")}]}`;
  for (const raw of [dupTop, dupEscaped, dupNested]) {
    const { file } = cliManifest(raw);
    const r = runCli([file, "--commit", COMMIT]);
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stdout, /"verdict": "blocked"/);
    assert.match(r.stdout, /manifest_unreadable/);
  }
  // Clean manifest still passes the same CLI path.
  const { file } = cliManifest();
  assert.equal(runCli([file, "--commit", COMMIT]).status, 0);
});

test("B64C-6 gate wrapper inherits evidence hardening; clean gate stays eligible-only", () => {
  const clean = evaluatePromotionGate(fullManifest(),
    "G01", { now: NOW });
  assert.equal(clean.verdict,
    "eligible_for_owner_promotion");
  assert.equal(clean.promotedCount, 0);
  const copied = fullManifest();
  for (const e of copied.evidence)
    e.artifactSha256 = "c66cf5a06b51e90b422d5005fef6c02af4939f9141e4c4896adea7dbc4ce7340";
  const gate = evaluatePromotionGate(copied, "G01",
    { now: NOW });
  assert.equal(gate.verdict, "blocked");
  assert.equal(gate.eligibleCount, 0);
  assert.equal(gate.promotedCount, 0);
  const laundered = fullManifest();
  const full = laundered.evidence;
  const arr = [];
  arr[Symbol.iterator] = function* () { yield* full; };
  laundered.evidence = arr;
  const gate2 = evaluatePromotionGate(laundered, "X01",
    { now: NOW });
  assert.equal(gate2.verdict, "blocked");
  assert.equal(gate2.eligibleCount, 0);
});
