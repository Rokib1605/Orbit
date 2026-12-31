// B82-B MLS promotion gate checker: pure fail-closed
// evaluation of the evidence required before MLS may
// leave the lab (a05 + b37_mls_adapter, both OFF).
// This checker NEVER promotes anything and never lets
// a05 leave the lab: even a complete evidence set only
// yields eligibleForOwnerPromotion, and promoted /
// a05MayLeaveLab stay false until an owner promotion
// action outside this checker. 0/56, production 48.
//
// Eligible only with fresh (<=90d, <=5min future skew),
// same-commit, non-synthetic PASS evidence of every
// required kind: a pinned library (ciphersuite 1 only),
// official test vectors, interop against a different
// implementation, a physical two-phone run (emulator /
// lab / synthetic never counts), keystore review,
// independent external crypto review, supply chain
// pinned to the same lockfile, and owner approval.
// Missing, malformed, stale, future-dated, synthetic,
// wrong-environment, wrong-commit, duplicated or
// unknown-kind evidence fails closed; no waiver field
// is accepted (exact-field shapes refuse one).
// Style parity with promotion-evidence.mjs: exact plain
// objects (own keys, enumerable or not, string or
// symbol), snapshot-once field reads (a flipping or
// throwing getter is judged on its single captured
// value, never re-read), the evidence list is pinned
// by bounded index reads (a custom iterator is never
// invoked), template/periodic/empty-hash sentinels are
// refused, and one artifact hash reused across kinds
// poisons every slot sharing it. This checker cannot
// verify that a hash names a real artifact: that
// remains the owner's verification before promotion.
// Pure: no network, no fs, no clock of its own; the
// caller must inject options.now.
import { createHash } from "node:crypto";

export const MLS_GATE_KINDS = Object.freeze([
  "library_pin", "test_vectors", "interop",
  "device_two_phone", "keystore_review",
  "external_crypto_review", "supply_chain",
  "owner_approval"]);
// The only environment label accepted per kind. Anything
// else (synthetic, lab, emulator, staging-synthetic,
// staging, local) is refused, not downgraded. In
// particular device evidence counts only from physical
// devices.
export const MLS_GATE_ENVIRONMENTS = Object.freeze({
  library_pin: "pinned_library",
  test_vectors: "official_test_vectors",
  interop: "interop",
  device_two_phone: "physical_device",
  keystore_review: "keystore_review",
  external_crypto_review: "external_review",
  supply_chain: "supply_chain",
  owner_approval: "owner",
});
export const MLS_GATE_MAX_AGE_DAYS = 90;
export const MLS_GATE_CIPHERSUITE = 1;
export const MLS_GATE_MAX_EVIDENCE = 16;
const SKEW_MS = 5 * 60_000;
// Exact field shape per kind: the shared evidence fields
// plus the kind-specific pinned fields. Any extra field
// (waiver, synthetic flag, note) is a shape refusal.
const SHARED_FIELDS = ["kind", "environment", "result",
  "commit", "artifactHash", "at"];
const PINNED_FIELDS = Object.freeze({
  library_pin: ["libraryName", "libraryVersion",
    "source", "lockfileHash", "ciphersuite"],
  test_vectors: ["vectorSet", "vectorsPassed",
    "vectorsTotal"],
  interop: ["peerImplementation", "peerVersion",
    "scenariosPassed", "scenariosTotal"],
  device_two_phone: ["deviceCount", "platform"],
  keystore_review: ["reviewer", "findingsOpen"],
  external_crypto_review: ["reviewer", "findingsOpen"],
  supply_chain: ["lockfileHash", "sbomHash"],
  owner_approval: ["approver", "scope"],
});

const isObj = (v) => v !== null && typeof v === "object" &&
  !Array.isArray(v);
// JSON-shaped plain objects only; a class instance
// carrying the fields is shapeless wiring.
const isPlain = (v) => {
  if (!isObj(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
// Snapshot-once: each field is read exactly once and
// judged only on the captured value; a getter that
// throws marks the shape unreadable for that field.
const snapField = (obj, key) => {
  try { return { ok: true, value: obj[key] }; }
  catch { return { ok: false, value: undefined }; }
};
const snapKeys = (obj) => {
  try { return { ok: true, value: Reflect.ownKeys(obj) }; }
  catch { return { ok: false, value: null }; }
};

// Template/periodic/empty-hash sentinels, parity with
// promotion-evidence.mjs: a filled placeholder hash
// (all-zero, deadbeef repeat, empty-string hash, hash
// of a template/MLS word, short-period repeat, few
// symbols, sorted) is not a real commit or artifact.
const TEMPLATE_WORDS = ["", "abc", "test", "0", "1",
  "null", "{}", "[]", "example", "placeholder", "todo",
  "pass", "hello", "world", "hello world", "foo", "bar",
  "secret", "evidence", "artifact", "promotion",
  "adda", "orbit", "changeme", "password", "sample",
  "demo", "fixture", "synthetic", "staging",
  "production", "owner", "review", "device", "mls",
  "openmls", "mls-rs", "a05", "b37_mls_adapter",
  "ciphersuite", "keystore", "interop", "lockfile",
  "sbom", "gate", "eligible", "manifest", "approved",
  "approval", "verified", "complete", "ready", "real",
  "emulator", "lab", "physical_device", "two_phone",
  ...MLS_GATE_KINDS, ...Object.values(MLS_GATE_ENVIRONMENTS),
  ...MLS_GATE_KINDS.map((k) => k.replaceAll("_", "-"))];
const TEMPLATE_HASHES = new Set();
for (const word of TEMPLATE_WORDS)
  for (const variant of [word, word.toUpperCase(),
      word ? word[0].toUpperCase() + word.slice(1) : word,
      word + "\n"]) {
    for (const algo of ["sha256", "sha3-256",
        "blake2s256", "sha512"]) {
      const h = createHash(algo).update(variant)
        .digest("hex");
      TEMPLATE_HASHES.add(h);
      TEMPLATE_HASHES.add(h.slice(0, 40));
      TEMPLATE_HASHES.add(h.slice(0, 64));
      TEMPLATE_HASHES.add(h.slice(-40));
      TEMPLATE_HASHES.add(h.slice(-64));
    }
    const m = createHash("md5").update(variant)
      .digest("hex");
    const pair = m + createHash("md5")
      .update(variant + "x").digest("hex");
    TEMPLATE_HASHES.add(pair);
    TEMPLATE_HASHES.add(pair.slice(0, 40));
    const s1 = createHash("sha1").update(variant)
      .digest("hex");
    TEMPLATE_HASHES.add(s1);
    TEMPLATE_HASHES.add(s1 + s1.slice(0, 24));
  }
const sentinelHex = (v) => {
  if (TEMPLATE_HASHES.has(v)) return true;
  // A genuine hash uses ~15 of 16 hex symbols; a filled
  // placeholder built from <=9, one symbol dominating,
  // or fully sorted is the same shape.
  if (new Set(v).size <= 9) return true;
  const counts = new Map();
  for (const c of v) counts.set(c, (counts.get(c) ?? 0) + 1);
  if (Math.max(...counts.values()) > v.length * 0.4)
    return true;
  const sorted = [...v].sort().join("");
  if (v === sorted || v === [...sorted].reverse().join(""))
    return true;
  for (let p = 1; p <= v.length / 2; p++) {
    let periodic = true;
    for (let i = p; i < v.length; i++)
      if (v[i] !== v[i % p]) { periodic = false; break; }
    if (periodic) return true;
  }
  return false;
};
const commitOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{40}$/.test(v) && !sentinelHex(v);
const shaOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{64}$/.test(v) && !sentinelHex(v);
const timeOk = (v) => typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
    .test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(Date.parse(v)).toISOString()
    .startsWith(v.slice(0, 19));

// Pinned string fields: bounded identifiers that do not
// name themselves synthetic/lab/emulator/example work.
// (vectorSet may legitimately contain "test".)
const BANNED_TOKENS = new Set(["synthetic", "emulator",
  "lab", "staging", "example", "placeholder", "dummy",
  "fixture", "mock", "fake", "sample", "demo", "todo",
  "test"]);
const nameOk = (v, allowTest = false) =>
  typeof v === "string" && v.length >= 2 &&
  v.length <= 64 &&
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v) &&
  !v.toLowerCase().split(/[^a-z0-9]+/)
    .some((t) => BANNED_TOKENS.has(t) &&
      !(allowTest && t === "test"));
const versionOk = (v) => typeof v === "string" &&
  /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(v) &&
  v !== "0.0.0" &&
  !/synthetic|emulator|example/i.test(v);
const sourceOk = (v, libraryName) => {
  if (typeof v !== "string" || v.length > 256 ||
      /\s/.test(v)) return false;
  let url;
  try { url = new URL(v); } catch { return false; }
  if (url.protocol !== "https:" || url.username ||
      url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") ||
      host.endsWith(".test") || host.endsWith(".invalid") ||
      host === "example.com" || host.endsWith(".example.com") ||
      !host.includes(".")) return false;
  // The pinned source must name the pinned library.
  return typeof libraryName === "string" &&
    v.toLowerCase().includes(libraryName.toLowerCase());
};
const countOk = (passed, total) =>
  Number.isInteger(passed) && Number.isInteger(total) &&
  total >= 1 && total <= 1_000_000 && passed === total;

// Returns {eligibleForOwnerPromotion, promoted:false,
// a05MayLeaveLab:false, missing:[kinds], refused:
// ["kind:reason"|code]}. Pure; options.now is required
// (no clock of its own), options.maxAgeDays may only
// narrow the 90-day cap, options.expectedCommit pins
// the one commit all evidence must share.
export function evaluateMlsGate(evidence, options) {
  const result = (missing, refused) => Object.freeze({
    eligibleForOwnerPromotion:
      missing.length === 0 && refused.length === 0,
    promoted: false,
    a05MayLeaveLab: false,
    missing: Object.freeze([...missing]),
    refused: Object.freeze([...refused]),
  });
  const failAll = (code) =>
    result([...MLS_GATE_KINDS], [code]);

  // Options: exact plain object, documented keys only.
  if (!isPlain(options)) return failAll("options_shape");
  const optKeys = snapKeys(options);
  if (!optKeys.ok || !optKeys.value.every((k) =>
      ["now", "maxAgeDays", "expectedCommit"].includes(k)))
    return failAll("options_shape");
  const opt = {};
  for (const k of optKeys.value) {
    const got = snapField(options, k);
    if (!got.ok) return failAll("options_unreadable");
    opt[k] = got.value;
  }
  const maxAgeDays = opt.maxAgeDays === undefined
    ? MLS_GATE_MAX_AGE_DAYS : opt.maxAgeDays;
  if (!Number.isFinite(opt.now) ||
      !Number.isInteger(maxAgeDays) ||
      maxAgeDays < 1 || maxAgeDays > MLS_GATE_MAX_AGE_DAYS)
    return failAll("options_invalid");
  if (opt.expectedCommit !== undefined &&
      !commitOk(opt.expectedCommit))
    return failAll("expected_commit_invalid");
  const now = opt.now;

  // Evidence list: bounded index reads captured once.
  // Extra own keys (waiver/iterator/symbol/non-enumerable)
  // and holes are shape extras; a custom iterator is
  // never invoked.
  if (!Array.isArray(evidence))
    return failAll("evidence_shape");
  const lenGot = snapField(evidence, "length");
  const keysGot = snapKeys(evidence);
  if (!lenGot.ok || !keysGot.ok ||
      !Number.isInteger(lenGot.value) ||
      lenGot.value < 0 ||
      lenGot.value > MLS_GATE_MAX_EVIDENCE ||
      keysGot.value.length !== lenGot.value + 1 ||
      !keysGot.value.every((k) => k === "length" ||
        (typeof k === "string" &&
          /^(0|[1-9]\d*)$/.test(k) &&
          Number(k) < lenGot.value)))
    return failAll("evidence_shape");
  const entries = [];
  for (let i = 0; i < lenGot.value; i++) {
    const got = snapField(evidence, i);
    if (!got.ok) return failAll("evidence_unreadable");
    entries.push(got.value);
  }

  const present = new Set();
  const reasons = new Map(MLS_GATE_KINDS.map(
    (k) => [k, new Set()]));
  const generic = [];
  const refuse = (kind, reason) =>
    reasons.get(kind).add(`${kind}:${reason}`);
  const captured = new Map(); // kind -> field snapshot

  for (const raw of entries) {
    if (!isObj(raw)) { generic.push("evidence_shape"); continue; }
    const keys = snapKeys(raw);
    const fields = {};
    let unreadable = !keys.ok;
    if (keys.ok)
      for (const k of keys.value) {
        if (typeof k !== "string") continue;
        const got = snapField(raw, k);
        if (!got.ok) unreadable = true;
        else fields[k] = got.value;
      }
    const kind = fields.kind;
    if (!MLS_GATE_KINDS.includes(kind)) {
      generic.push(unreadable ? "evidence_unreadable"
        : "unknown_kind");
      continue;
    }
    if (present.has(kind)) {
      refuse(kind, "duplicate");
      continue;
    }
    present.add(kind);
    captured.set(kind, fields);
    const expected = [...SHARED_FIELDS,
      ...PINNED_FIELDS[kind]];
    if (!isPlain(raw) || unreadable || !keys.ok ||
        keys.value.length !== expected.length ||
        !expected.every((k) => keys.value.includes(k))) {
      refuse(kind, "shape");
      continue;
    }
    const e = fields;
    if (e.environment !== MLS_GATE_ENVIRONMENTS[kind])
      refuse(kind, "environment");
    if (e.result !== "pass") refuse(kind, "not_pass");
    if (!commitOk(e.commit)) refuse(kind, "commit");
    else if (opt.expectedCommit !== undefined &&
        e.commit !== opt.expectedCommit)
      refuse(kind, "commit_mismatch");
    if (!shaOk(e.artifactHash))
      refuse(kind, "artifact_hash");
    else if (commitOk(e.commit)) {
      // An artifact hash derived from the commit/kind
      // alone is a filled placeholder, not an artifact.
      const derived = [e.commit,
        [...e.commit].reverse().join("")];
      const hashes = [e.commit, kind,
        `${kind}:${e.commit}`, `${e.commit}:${kind}`,
        MLS_GATE_ENVIRONMENTS[kind]]
        .map((s) => createHash("sha256").update(s)
          .digest("hex"));
      if (derived.some((d) => e.artifactHash.includes(d)) ||
          hashes.includes(e.artifactHash))
        refuse(kind, "artifact_hash_derived");
    }
    if (!timeOk(e.at)) refuse(kind, "at");
    else {
      const atMs = Date.parse(e.at);
      if (atMs > now + SKEW_MS) refuse(kind, "future");
      if (now - atMs > maxAgeDays * 86400_000)
        refuse(kind, "stale");
    }
    // Kind-specific pinned fields.
    if (kind === "library_pin") {
      if (!nameOk(e.libraryName)) refuse(kind, "library_name");
      if (!versionOk(e.libraryVersion))
        refuse(kind, "library_version");
      if (!sourceOk(e.source, e.libraryName))
        refuse(kind, "source");
      if (!shaOk(e.lockfileHash))
        refuse(kind, "lockfile_hash");
      if (e.ciphersuite !== MLS_GATE_CIPHERSUITE)
        refuse(kind, "ciphersuite");
    } else if (kind === "test_vectors") {
      if (!nameOk(e.vectorSet, true))
        refuse(kind, "vector_set");
      if (!countOk(e.vectorsPassed, e.vectorsTotal))
        refuse(kind, "vectors_incomplete");
    } else if (kind === "interop") {
      if (!nameOk(e.peerImplementation))
        refuse(kind, "peer_implementation");
      if (!versionOk(e.peerVersion))
        refuse(kind, "peer_version");
      if (!countOk(e.scenariosPassed, e.scenariosTotal))
        refuse(kind, "scenarios_incomplete");
    } else if (kind === "device_two_phone") {
      if (e.deviceCount !== 2) refuse(kind, "device_count");
      if (e.platform !== "android" && e.platform !== "ios")
        refuse(kind, "platform");
    } else if (kind === "keystore_review" ||
        kind === "external_crypto_review") {
      if (!nameOk(e.reviewer)) refuse(kind, "reviewer");
      if (e.findingsOpen !== 0)
        refuse(kind, "findings_open");
    } else if (kind === "supply_chain") {
      if (!shaOk(e.lockfileHash))
        refuse(kind, "lockfile_hash");
      if (!shaOk(e.sbomHash)) refuse(kind, "sbom_hash");
      else if (e.sbomHash === e.lockfileHash)
        refuse(kind, "sbom_is_lockfile");
    } else if (kind === "owner_approval") {
      if (!nameOk(e.approver)) refuse(kind, "approver");
      if (e.scope !== "mls_promotion")
        refuse(kind, "scope");
    }
  }

  // Cross-kind consistency, judged only on snapshots.
  const get = (kind) => captured.get(kind);
  // All evidence must share one commit; with no pinned
  // expected commit there is no canonical side to keep,
  // so a split poisons every present kind.
  const commits = new Set([...captured.values()]
    .map((e) => e.commit).filter(commitOk));
  if (commits.size > 1)
    for (const kind of present) refuse(kind, "commit_mismatch");
  // One artifact hash reused across kinds poisons every
  // slot sharing it; naming the lockfile/SBOM as an
  // artifact is the same reuse.
  const artifactKinds = new Map();
  for (const [kind, e] of captured)
    if (shaOk(e.artifactHash)) {
      if (!artifactKinds.has(e.artifactHash))
        artifactKinds.set(e.artifactHash, []);
      artifactKinds.get(e.artifactHash).push(kind);
    }
  for (const kinds of artifactKinds.values())
    if (kinds.length > 1)
      for (const kind of kinds)
        refuse(kind, "artifact_hash_reuse");
  const pinnedHashes = new Map();
  for (const kind of ["library_pin", "supply_chain"]) {
    const e = get(kind);
    if (!e) continue;
    for (const f of ["lockfileHash", "sbomHash"])
      if (shaOk(e[f])) pinnedHashes.set(e[f], kind);
  }
  for (const [kind, e] of captured)
    if (shaOk(e.artifactHash) &&
        pinnedHashes.has(e.artifactHash)) {
      refuse(kind, "artifact_hash_reuse");
      refuse(pinnedHashes.get(e.artifactHash),
        "artifact_hash_reuse");
    }
  // Supply chain must pin the same lockfile as the
  // library pin; interop must be a different
  // implementation than the pinned library.
  const lib = get("library_pin");
  const supply = get("supply_chain");
  if (lib && supply && shaOk(lib.lockfileHash) &&
      shaOk(supply.lockfileHash) &&
      lib.lockfileHash !== supply.lockfileHash)
    refuse("supply_chain", "lockfile_mismatch");
  const interop = get("interop");
  if (lib && interop &&
      typeof lib.libraryName === "string" &&
      typeof interop.peerImplementation === "string" &&
      lib.libraryName.toLowerCase() ===
        interop.peerImplementation.toLowerCase())
    refuse("interop", "peer_is_library");
  // Reviews must be independent of each other, and the
  // owner approver independent of both reviewers.
  const keystore = get("keystore_review");
  const external = get("external_crypto_review");
  const owner = get("owner_approval");
  const samePerson = (a, b) =>
    typeof a === "string" && typeof b === "string" &&
    a.toLowerCase() === b.toLowerCase();
  if (keystore && external &&
      samePerson(keystore.reviewer, external.reviewer)) {
    refuse("keystore_review", "reviewer_not_independent");
    refuse("external_crypto_review",
      "reviewer_not_independent");
  }
  if (owner && ((keystore &&
        samePerson(owner.approver, keystore.reviewer)) ||
      (external &&
        samePerson(owner.approver, external.reviewer))))
    refuse("owner_approval", "approver_not_independent");

  const missing = MLS_GATE_KINDS.filter(
    (k) => !present.has(k));
  const refused = [...new Set(generic)];
  for (const kind of MLS_GATE_KINDS)
    refused.push(...[...reasons.get(kind)].sort());
  return result(missing, refused);
}
