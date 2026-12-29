// B60-B promotion evidence prep: machine-readable
// evidence manifest + fail-closed gate checker.
// This module NEVER promotes anything: even a complete
// manifest only yields eligibleForOwnerPromotion, and
// promotedCount stays 0 until an owner promotion action
// outside this checker (P08). 0/56 production-promoted.
//
// A feature is eligible only with fresh, exact-commit,
// non-synthetic PASS evidence of every required kind:
// real_postgres (embedded PGlite does NOT count), ci,
// device (physical device, emulator does NOT count),
// provider, owner_approval and security_review.
// Missing, malformed, stale, future-dated, synthetic,
// wrong-environment or wrong-commit evidence fails
// closed for that feature; a malformed manifest fails
// closed for all 56. No self-declared waiver field is
// accepted (exact-field shapes refuse one).
// B64-C: shapes are exact plain objects (own keys,
// enumerable or not, string or symbol); the evidence
// array is snapshot-pinned by bounded index reads
// (a custom iterator is never invoked); all-zero
// commit/artifact sentinels are refused (B65-B:
// repeated/periodic/deadbeef shapes and commit-derived
// artifact hashes too); one artifact
// hash reused across evidence kinds (e.g. the same
// copied hash claiming provider + device + CI proof)
// poisons every slot sharing it. Reuse within one
// kind (one CI run covering all features) is allowed.
// This checker still cannot verify that a hash names
// a real provider/device/CI artifact: that remains
// the owner's P08 verification before promotion.
import { createHash } from "node:crypto";
const FEATURES = Object.freeze(Array.from(
  { length: 56 },
  (_, i) => `F${String(i + 1).padStart(2, "0")}`));
export const PROMOTION_FEATURES = FEATURES;
export const PROMOTION_EVIDENCE_KINDS = Object.freeze([
  "real_postgres", "ci", "device", "provider",
  "owner_approval", "security_review"]);
// The only environment label accepted per kind. Anything
// else (embedded, pglite, emulator, synthetic, lab,
// staging-synthetic, local) is refused, not downgraded.
const ENVIRONMENTS = Object.freeze({
  real_postgres: "real_postgres",
  ci: "ci",
  device: "physical_device",
  provider: "provider",
  owner_approval: "owner",
  security_review: "review",
});
export const PROMOTION_MAX_AGE_DAYS = 90;
const SKEW_MS = 5 * 60_000;
const isObj = (v) => v !== null && typeof v === "object" &&
  !Array.isArray(v);
// B64-C: JSON-shaped plain objects only. A class
// instance carrying the fields is shapeless wiring,
// parity with the B63-C plain-object snapshot pinning.
const isPlain = (v) => {
  if (!isObj(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
// B64-C: Reflect.ownKeys, so non-enumerable and
// symbol-keyed waiver fields are extras too (B61-A
// BA61-3 covered enumerable + symbol only).
const exactKeys = (v, keys) => isPlain(v) &&
  exactCapturedKeys(Reflect.ownKeys(v), keys);
const exactCapturedKeys = (captured, keys) =>
  Array.isArray(captured) &&
  captured.length === keys.length &&
  keys.every((k) => captured.includes(k));
// Snapshot-once: getters/Proxies that throw or flip are
// malformed, never re-read (parity with rpc/flags).
const snap = (read) => {
  try { return { ok: true, value: read() }; }
  catch { return { ok: false, value: undefined }; }
};
// B64-C: the all-zero template sentinel is not a real
// commit or artifact, however complete the rest looks.
// B65-B: the same placeholder class beyond all-zero —
// a repeated character (a×40, 1×64 per kind), a
// two-symbol pattern (abab…), or a short-period repeat
// (deadbeef…, 01234567…, 0123456789abcdef…) was still
// eligible 56. A real commit/artifact hash is never
// periodic with period <= 16 or built from <= 2 hex
// symbols; refusing those shapes is fail-closed and
// cannot refuse a genuine hash in practice.
// B66-A: the period cap left the same class open at
// longer periods (a 20-hex chunk repeated as the
// commit, a 32-hex half repeated as an artifact hash,
// both eligible 56), and the canonical empty-string
// hashes passed as commit/artifact. Any period up to
// half the length still imposes at least half-length
// equality constraints, so a genuine hash cannot be
// periodic that way in practice; the empty-string
// SHA-1/SHA-256 are template sentinels like all-zero.
const EMPTY_SHA1 =
  "da39a3ee5e6b4b0d3255bfef95601890afd80709";
const EMPTY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
// B67-A: canonical template-vector hashes (sha1/sha256
// of "", "abc", "test", "0", ...) are filled
// placeholders exactly like the empty-string hash.
const TEMPLATE_HASHES = new Set();
// B68-A/B: the word list missed the obvious filled
// values ("hello", "foo", "secret", "evidence", the
// app names, "password123", ...), and a sha256
// template hash truncated to 40 hex passed as a
// commit. Truncations join the set (they can only
// match the 40-hex commit shape).
for (const word of ["", "abc", "test", "0", "1", "null",
    "{}", "[]", "example", "placeholder", "todo", "pass",
    "hello", "world", "hello world", "foo", "bar",
    "secret", "evidence", "artifact", "promotion",
    "adda", "orbit", "changeme", "password",
    "password123", "letmein", "admin", "default",
    "sample", "demo", "fixture", "synthetic", "staging",
    "production", "owner", "review", "device", "123456",
    "qwerty", "lorem", "welcome", "dummy"])
  for (const algo of ["sha1", "sha256"]) {
    const h = createHash(algo).update(word).digest("hex");
    TEMPLATE_HASHES.add(h);
    TEMPLATE_HASHES.add(h.slice(0, 40));
  }

// B67-B: the same copied-from-docs class beyond the
// empty-string hashes — git empty tree/blob and
// sha1/sha256 of "abc"/"hello world"/"test"/"password"
// were eligible 56 as commit/artifact. None can be a
// real Adda commit or evidence artifact.
const KNOWN_TEMPLATE_HEX = new Set([
  "da39a3ee5e6b4b0d3255bfef95601890afd80709",
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
  "a9993e364706816aba3e25717850c26c9cd0d89d",
  "2aae6c35c94fcfb415dbe95f408b9ce91ee846ed",
  "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3",
  "5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8",
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
  "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8",
]);
const sentinelHex = (v) => {
  if (KNOWN_TEMPLATE_HEX.has(v) || TEMPLATE_HASHES.has(v)) return true;
  // B68-B: a hash built from only a few hex symbols
  // (<= 5 of 16; a genuine commit/artifact hash uses
  // ~15) is a filled placeholder, however non-periodic.
  if (new Set(v).size <= 5) return true;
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
// Shared with the CLI so its --commit pin refuses the
// same sentinel shapes the checker refuses.
export const isPromotionCommit = commitOk;
const timeOk = (v) => typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
    .test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(Date.parse(v)).toISOString()
    .startsWith(v.slice(0, 19));

// B68-B: bounded memo for manifest-derived artifact
// hashes (pure function of commit/feature/kind).
const DERIVED_CACHE = new Map();

export function emptyPromotionManifest(commit) {
  return {
    version: 1,
    commit: commitOk(commit) ? commit : null,
    generatedAt: null,
    evidence: [],
  };
}

// Returns {valid, verdict, promotedCount:0, total:56,
// eligible:[], eligibleCount, blockers:{Fxx:[codes]},
// errors:[codes]}. Pure: no I/O, no clock of its own
// beyond the injected now.
export function evaluatePromotion(manifest, options = {}) {
  const blockers = Object.fromEntries(
    FEATURES.map((f) => [f, []]));
  const failAll = (errors) => ({
    valid: false, verdict: "blocked",
    promotedCount: 0, total: 56,
    eligible: [], eligibleCount: 0,
    blockers: Object.fromEntries(FEATURES.map((f) => [f,
      ["manifest_invalid"]])),
    errors: [...new Set(errors)].slice(0, 32),
  });
  const opts = snap(() => {
    // B61-A: array/function options carrying the fields
    // laundered like plain options. B64-C: class-instance
    // options and extra own keys (waiver/promote, symbol
    // or non-enumerable) are shapeless too; only the
    // three documented option keys may be present.
    if (!isPlain(options)) throw new Error("options");
    const keys = Reflect.ownKeys(options);
    if (!keys.every((k) => ["now", "maxAgeDays",
        "expectedCommit"].includes(k)))
      throw new Error("options");
    return {
      now: options.now,
      maxAgeDays: options.maxAgeDays,
      expectedCommit: options.expectedCommit,
    };
  });
  if (!opts.ok) return failAll(["options_unreadable"]);
  const now = opts.value.now === undefined
    ? Date.now() : opts.value.now;
  const maxAgeDays = opts.value.maxAgeDays === undefined
    ? PROMOTION_MAX_AGE_DAYS : opts.value.maxAgeDays;
  if (!Number.isFinite(now) ||
      !Number.isInteger(maxAgeDays) ||
      // B61-A: the 90-day freshness cap cannot be widened
      // by the caller (PROMOTION_MAX_AGE_DAYS is a cap).
      maxAgeDays < 1 || maxAgeDays > PROMOTION_MAX_AGE_DAYS)
    return failAll(["options_invalid"]);
  const expectedCommit = opts.value.expectedCommit;
  if (expectedCommit !== undefined &&
      !commitOk(expectedCommit))
    return failAll(["expected_commit_invalid"]);

  const head = snap(() => ({
    // B64-C: plain object only, and Reflect.ownKeys so a
    // non-enumerable waiver is captured as an extra.
    plain: isPlain(manifest),
    keys: isObj(manifest) ? Reflect.ownKeys(manifest)
      : null,
    version: manifest?.version,
    commit: manifest?.commit,
    generatedAt: manifest?.generatedAt,
    evidence: manifest?.evidence,
  }));
  // B61-A: exactKeys re-read ownKeys, so a Proxy flipping
  // its key list between reads hid a waiver field. Judge
  // only the captured key list from the single snapshot.
  if (!head.ok || !head.value.plain ||
      !exactCapturedKeys(head.value.keys,
        ["version", "commit", "generatedAt", "evidence"]))
    return failAll(["manifest_shape"]);
  const { version, commit, generatedAt, evidence } =
    head.value;
  if (version !== 1) return failAll(["manifest_version"]);
  if (!commitOk(commit)) return failAll(["manifest_commit"]);
  if (expectedCommit !== undefined &&
      commit !== expectedCommit)
    return failAll(["manifest_commit_mismatch"]);
  if (!timeOk(generatedAt))
    return failAll(["manifest_generated_at"]);
  const generatedMs = Date.parse(generatedAt);
  if (generatedMs > now + SKEW_MS)
    return failAll(["manifest_future_dated"]);
  // B64-C: a manifest generated beyond the freshness
  // cap is stale as a whole, skew edge included.
  if (now - generatedMs > maxAgeDays * 86400_000)
    return failAll(["manifest_stale"]);
  // B64-C snapshot pinning: judge only bounded index
  // reads captured once. The previous for..of invoked
  // a custom Symbol.iterator, so a length-0 array could
  // yield a full passing set that was never an element
  // (and an infinite iterator hung the checker), and a
  // Proxy length flip was re-read per iteration. Extra
  // own keys on the array (waiver/iterator/symbol/
  // non-enumerable) are shape extras; holes are extras
  // missing an index key.
  const evidenceSnap = snap(() => {
    if (!Array.isArray(evidence)) return null;
    const length = evidence.length;
    if (!Number.isInteger(length) || length < 0 ||
        length > FEATURES.length *
          PROMOTION_EVIDENCE_KINDS.length * 2)
      return null;
    const keys = Reflect.ownKeys(evidence);
    if (keys.length !== length + 1 ||
        !keys.every((k) => k === "length" ||
          (typeof k === "string" &&
            /^(0|[1-9]\d*)$/.test(k) &&
            Number(k) < length)))
      return null;
    const entries = new Array(length);
    for (let i = 0; i < length; i++)
      entries[i] = evidence[i];
    return entries;
  });
  if (!evidenceSnap.ok || evidenceSnap.value === null)
    return failAll(["manifest_evidence_shape"]);
  const evidenceEntries = evidenceSnap.value;

  const seen = new Set();
  const satisfied = new Map(FEATURES.map((f) => [f,
    new Set()]));
  const errors = [];
  // B67-B: commit-derived artifact-hash forms.
  const commitForms = [commit,
    [...commit].reverse().join(""),
    commit.match(/../g).reverse().join(""),
    commit.replace(/(.)(.)/g, "$2$1")];
  // B64-C: artifact hash -> first kind + slots using it.
  const artifactUse = new Map();
  // B68-B: per-(hash,kind) cross-kind-copy verdict
  // cache, so
  // the wider checks below stay cheap on a clean
  // manifest (6 distinct hashes, 336 entries). A later
  // conflicting hash still poisons earlier slots via
  // artifactUse.conflict when it is itself judged.
  const reuseCache = new Map();
  for (const raw of evidenceEntries) {
    const entry = snap(() => ({
      keysOk: exactKeys(raw, ["feature", "kind", "result",
        "commit", "artifactSha256", "capturedAt",
        "environment", "synthetic"]),
      feature: raw?.feature, kind: raw?.kind,
      result: raw?.result, commit: raw?.commit,
      artifactSha256: raw?.artifactSha256,
      capturedAt: raw?.capturedAt,
      environment: raw?.environment,
      synthetic: raw?.synthetic,
    }));
    if (!entry.ok || !entry.value.keysOk) {
      errors.push("evidence_shape");
      continue;
    }
    const e = entry.value;
    if (!FEATURES.includes(e.feature) ||
        !PROMOTION_EVIDENCE_KINDS.includes(e.kind)) {
      errors.push("evidence_unknown_feature_or_kind");
      continue;
    }
    const key = `${e.feature}:${e.kind}`;
    if (seen.has(key)) {
      // A duplicate (e.g. a second, passing entry beside a
      // failing one) poisons that kind: fail closed.
      satisfied.get(e.feature).delete(e.kind);
      blockers[e.feature].push(`duplicate_${e.kind}`);
      errors.push("evidence_duplicate");
      continue;
    }
    seen.add(key);
    const reasons = [];
    if (e.result !== "pass") reasons.push(`not_pass_${e.kind}`);
    if (e.synthetic !== false)
      reasons.push(`synthetic_${e.kind}`);
    if (e.environment !== ENVIRONMENTS[e.kind])
      reasons.push(`environment_${e.kind}`);
    if (!commitOk(e.commit) || e.commit !== commit)
      reasons.push(`commit_${e.kind}`);
    // B65-B: an artifact hash derived from the commit
    // itself (commit hex padded out to 64) is a filled
    // placeholder, not an artifact pointer. B66-A: the
    // commit embedded at an offset, or reversed, is the
    // same derived placeholder; a genuine artifact hash
    // does not contain the 40-hex commit either way.
    // B68-A/B: other join orders/separators, case and
    // newline variants, the manifest timestamps, the
    // environment label and a double hash of the
    // commit are the same anyone-can-derive
    // placeholder, as is a derived hash with a few
    // digits tweaked (near-duplicate <= 8 of a derived
    // hash, B67-B class). Cacheable derivations are
    // memoised (B); per-entry timestamps/environment
    // are hashed uncached (A).
    const derivedKey =
      `${commit}:${e.feature}:${e.kind}`;
    if (!DERIVED_CACHE.has(derivedKey)) {
      if (DERIVED_CACHE.size > 8192) DERIVED_CACHE.clear();
      DERIVED_CACHE.set(derivedKey, [commit, e.feature,
        e.kind, `${e.feature}:${e.kind}`,
        `${e.kind}:${e.feature}`, e.feature + e.kind,
        `${e.feature}-${e.kind}`, `${e.kind}-${e.feature}`,
        `${e.feature}/${e.kind}`, `${e.kind}/${e.feature}`,
        `${commit}:${e.kind}`, `${e.kind}:${commit}`,
        `${commit}:${e.feature}`,
        `${commit}:${e.feature}:${e.kind}`,
        `${e.feature}:${e.kind}:${commit}`,
        commit + e.feature, commit + e.kind,
        commit.toUpperCase(), commit + "\n",
        `${e.kind}:pass`, `${e.feature}:${e.kind}:pass`,
        ENVIRONMENTS[e.kind],
        `${e.kind}:${ENVIRONMENTS[e.kind]}`,
        createHash("sha256").update(commit).digest("hex"),
      ].map((s) =>
        createHash("sha256").update(s).digest("hex")));
    }
    const derived = [...DERIVED_CACHE.get(derivedKey),
      ...[generatedAt, e.capturedAt, e.environment]
        .map((s) => typeof s === "string"
          ? createHash("sha256").update(s).digest("hex")
          : "")];
    const nearDerived = shaOk(e.artifactSha256) &&
      derived.some((d) => {
        let diff = 0;
        for (let i = 0; i < 64; i++)
          if (d[i] !== e.artifactSha256[i] && ++diff > 8)
            return false;
        return true;
      });
    if (!shaOk(e.artifactSha256) || nearDerived ||
        commitForms.some((form) =>
          e.artifactSha256.includes(form)))
      reasons.push(`artifact_hash_${e.kind}`);
    if (!timeOk(e.capturedAt)) {
      reasons.push(`captured_at_${e.kind}`);
    } else {
      const at = Date.parse(e.capturedAt);
      if (at > now + SKEW_MS)
        reasons.push(`future_dated_${e.kind}`);
      else if (now - at > maxAgeDays * 86400_000)
        reasons.push(`stale_${e.kind}`);
      if (at > generatedMs + SKEW_MS)
        reasons.push(`after_manifest_${e.kind}`);
    }
    // B64-C: one artifact hash cannot be evidence of
    // two kinds. Cross-kind reuse poisons every slot
    // sharing the hash, including slots already counted
    // satisfied; same-kind reuse stays allowed.
    // B67-B: the same copied hash with a few hex digits
    // tweaked (<= 8 of 64 positions differing) is the
    // same placeholder across kinds — genuine distinct
    // artifacts differ in ~60 positions, so this cannot
    // refuse a real pair in practice.
    if (shaOk(e.artifactSha256)) {
      // B68-B: the copied hash transformed (reversed,
      // byte-reversed, nibble-swapped, rotated) or
      // tweaked in 9-16 positions was eligible 56;
      // genuine distinct artifacts differ in ~60 of 64
      // positions under every such transform.
      const nearDup = (other) => {
        let diff = 0;
        for (let i = 0; i < 64; i++)
          if (other[i] !== e.artifactSha256[i] &&
              ++diff > 16) return false;
        return true;
      };
      const copiedFrom = (other) => {
        if (nearDup(other) ||
            nearDup([...other].reverse().join("")) ||
            nearDup(other.match(/../g).reverse().join("")) ||
            nearDup(other.replace(/(.)(.)/g, "$2$1")))
          return true;
        for (let off = 1; off < 64; off++) {
          let diff = 0;
          for (let i = 0; i < 64; i++)
            if (other[(i + off) % 64] !==
                e.artifactSha256[i] && ++diff > 16)
              break;
          if (diff <= 16) return true;
        }
        return false;
      };
      const self = artifactUse.get(e.artifactSha256);
      // B68-A: the same copied hash transformed --
      // reversed, byte-reversed, nibble-swapped, or
      // rotated by any offset (cyclic substring, incl.
      // rotated transforms, which B68-B's nearDup
      // rotation of the original alone misses) -- is
      // the same placeholder across kinds; a genuine
      // distinct artifact is never a transform of
      // another. Judged alongside B68-B copiedFrom
      // (near-duplicate <= 16 under transforms).
      const transformed = (other) => {
        const forms = [other, [...other].reverse().join(""),
          other.match(/../g).reverse().join(""),
          other.replace(/(.)(.)/g, "$2$1")];
        return forms.some((form) =>
          (form + form).includes(e.artifactSha256));
      };
      const cacheKey = `${e.artifactSha256}:${e.kind}`;
      const conflicts = [];
      if (reuseCache.get(cacheKey)) {
        // Same hash+kind already judged copied: this
        // slot is poisoned too (earlier slots were
        // poisoned when first judged, or via
        // use.conflict by the conflicting entry).
        if (self && !self.conflict) {
          self.conflict = true;
          for (const [f, k] of self.slots) {
            satisfied.get(f).delete(k);
            blockers[f].push(`artifact_reuse_${k}`);
          }
        }
        reasons.push(`artifact_reuse_${e.kind}`);
      } else if (!reuseCache.has(cacheKey) || self?.conflict) {
        for (const [otherHash, use] of artifactUse) {
          if (otherHash === e.artifactSha256) {
            if (use.conflict || use.kind !== e.kind)
              conflicts.push(use);
          } else if ((use.conflict ||
              use.kind !== e.kind) &&
              copiedFrom(otherHash)) {
            conflicts.push(use);
          } else if ((use.conflict ||
              use.kind !== e.kind) &&
              transformed(otherHash)) {
            conflicts.push(use);
          }
        }
        reuseCache.set(cacheKey, conflicts.length > 0);
      }
      if (conflicts.length) {
        for (const use of conflicts) {
          if (!use.conflict) {
            use.conflict = true;
            for (const [f, k] of use.slots) {
              satisfied.get(f).delete(k);
              blockers[f].push(`artifact_reuse_${k}`);
            }
          }
        }
        // Slots already counted under this exact hash
        // (same kind) are poisoned by the cross-kind
        // near-duplicate too.
        if (self && !conflicts.includes(self)) {
          self.conflict = true;
          for (const [f, k] of self.slots) {
            satisfied.get(f).delete(k);
            blockers[f].push(`artifact_reuse_${k}`);
          }
        }
        reasons.push(`artifact_reuse_${e.kind}`);
      }
      if (!self) {
        artifactUse.set(e.artifactSha256,
          { kind: e.kind,
            conflict: conflicts.length > 0,
            slots: [[e.feature, e.kind]] });
      } else {
        self.slots.push([e.feature, e.kind]);
      }
    }
    if (reasons.length) blockers[e.feature].push(...reasons);
    else satisfied.get(e.feature).add(e.kind);
  }
  const eligible = [];
  for (const f of FEATURES) {
    for (const kind of PROMOTION_EVIDENCE_KINDS)
      if (!satisfied.get(f).has(kind) &&
          !blockers[f].some((b) => b.endsWith(`_${kind}`)))
        blockers[f].push(`missing_${kind}`);
    // B63-A BA63-5: BA61-3/BA62-1 blocked the verdict on
    // any error, but eligible/eligibleCount stayed fully
    // populated beside valid:false, so a consumer reading
    // eligible instead of verdict still saw 56 eligible.
    // A malformed manifest makes nobody eligible.
    if (errors.length) blockers[f].push("manifest_invalid");
    blockers[f] = [...new Set(blockers[f])].sort();
    if (blockers[f].length === 0) eligible.push(f);
  }
  return {
    valid: errors.length === 0,
    // B61-A: malformed/unknown extra evidence beside a
    // complete set left valid:false yet verdict eligible
    // (CLI exit 0). Any error blocks the verdict.
    verdict: errors.length === 0 &&
        eligible.length === FEATURES.length
      ? "eligible_for_owner_promotion" : "blocked",
    // The checker promotes nothing, ever.
    promotedCount: 0, total: 56,
    eligible, eligibleCount: eligible.length,
    blockers,
    errors: [...new Set(errors)].slice(0, 32),
  };
}

// B61-B gate-level view over the same fail-closed
// checker. Mapping mirrors x-gates.mjs (X01/X02 from
// B60-B; anchors G01=F31, G02=F29, X03=F56 per plan).
// A gate is eligible only when EVERY constituent
// feature is eligible; promotedCount stays 0 and an
// unknown/malformed gate fails closed with no features.
export const PROMOTION_GATES = Object.freeze({
  X01: Object.freeze(
    ["F38", "F39", "F43", "F44", "F45", "F50", "F53", "F54"]),
  X02: Object.freeze(["F46", "F47", "F49", "F51", "F55"]),
  X03: Object.freeze(["F33", "F35", "F56"]),
  X04: Object.freeze(["F37", "F40", "F41"]),
  X05: Object.freeze(["F10", "F42"]),
  G01: Object.freeze(["F31"]),
  G02: Object.freeze(["F27", "F29", "F34"]),
  G03: Object.freeze(["F36", "F48"]),
});

export function evaluatePromotionGate(manifest, gate,
    options = {}) {
  const features = typeof gate === "string" &&
    Object.hasOwn(PROMOTION_GATES, gate)
    ? PROMOTION_GATES[gate] : null;
  if (!features) return {
    valid: false, verdict: "blocked", gate: null,
    features: [], eligible: [], eligibleCount: 0,
    promotedCount: 0, total: 56,
    blockers: {}, errors: ["gate_unknown"],
  };
  const r = evaluatePromotion(manifest, options);
  const eligible = features.filter(
    (f) => r.eligible.includes(f));
  return {
    valid: r.valid,
    // B62-A BA62-1: BA61-3 fixed evaluatePromotion so
    // any error blocks its verdict, but this wrapper
    // ignored valid/errors: a malformed extra entry
    // beside a complete gate set stayed eligible.
    verdict: r.valid &&
        eligible.length === features.length
      ? "eligible_for_owner_promotion" : "blocked",
    gate, features: [...features],
    eligible, eligibleCount: eligible.length,
    // The checker promotes nothing, ever.
    promotedCount: 0, total: 56,
    blockers: Object.fromEntries(features.map(
      (f) => [f, r.blockers[f] ?? ["manifest_invalid"]])),
    errors: r.errors,
  };
}
