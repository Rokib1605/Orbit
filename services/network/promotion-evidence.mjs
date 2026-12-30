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
import { createHash, createHmac } from "node:crypto";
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
// B69-B: result/feature/kind/environment words and
// case/newline variants, plus sha512 truncations, were
// eligible as artifacts of another kind/feature
// (sha256("ci") as provider, sha256("F02") for F01,
// sha256("TEST"), sha512("test") truncated).
const TEMPLATE_WORDS = ["", "abc", "test", "0", "1", "null",
  "{}", "[]", "example", "placeholder", "todo", "pass",
  "hello", "world", "hello world", "foo", "bar",
  "secret", "evidence", "artifact", "promotion",
  "adda", "orbit", "changeme", "password",
  "password123", "letmein", "admin", "default",
  "sample", "demo", "fixture", "synthetic", "staging",
  "production", "owner", "review", "device", "123456",
  "qwerty", "lorem", "welcome", "dummy",
  "true", "false", "yes", "no", "ok", "okay", "done",
  "success", "successful", "passed", "passing",
  "approved", "approval", "verified", "complete",
  "completed", "ready", "real", "actual", "genuine",
  "provider", "ci", "postgres", "real_postgres",
  // B70-B: gate/manifest/result vocabulary, example-
  // company/filler words and the IdP/product names
  // were eligible template hashes (sha256("gate") as
  // provider evidence, sha256("zitadel")).
  "gate", "eligible", "manifest", "foobar",
  "lorem ipsum", "asdf", "12345678", "changeme123",
  "secret123", "admin123", "artifactSha256", "sha256",
  "zitadel", "logto", "client-secret", "oidc",
  "evidence.json", "provider.json", "adda-app",
  "blocked", "acme", "contoso",
  // B71-B: hyphenated kind/environment labels and
  // verdict vocabulary were eligible template hashes
  // (sha256("owner-approval"), sha256 of the verdict
  // string itself, sha256("P08")).
  "eligible_for_owner_promotion", "promotion-ready",
  // B72-A: digit-extended template words and
  // lowercase feature labels (sha256("f01")).
  "qwerty123", "hello123", "welcome123", "password1",
  "loremipsum", "test1234", "adda123", "orbit123",
  ...FEATURES.map((f) => f.toLowerCase()),
  "p08",
  // B72-B: digit-extended and hyphenated template
  // words were eligible template hashes.
  "test123", "lorem-ipsum", "foo-bar",
  // B73-A: common-password / digit-extended words.
  // B73-B: weak/common + 123 and bare common words.
  "letmein123", "admin1234", "secret1234", "password1234",
  "qwerty1234", "monkey", "dragon", "football", "sunshine", "iloveyou",
  "trustno1", "foobar123", "welcome1", "test12345", "adda2026",
  "orbit2026", "princess", "superman", "charlie", "computer",
  "starwars", "shadow", "master", "killer", "soccer", "baseball",
  "banana123", "football123", "monkey123", "dragon123", "shadow123",
  "master123", "sunshine123", "princess123", "pokemon", "batman",
  "internet", "zxcvbnm",
  // B74-B: more common-word template hashes.
  "qwertyuiop", "123456789012", "andrew", "andrew123",
  "liverpool", "chocolate", "1q2w3e4r",
  "hello-world", "evidence123", "sample123",
  "example123", "dummy123", "fixture123",
  "demo123", "placeholder123", "artifact123",
  "promotion123", "gate123", "pass123",
  // B74-A: digit-extended template words.
  "pass123456", "hello2026", "foobar123456",
  "demo123456", "qwertyuiop", "asdf123456",
  "cricket123", "dhaka123", "bangladesh123",
  // B75-A: year/common template words.
  // B75-B: more common/digit/year template words.
  "password2026", "admin2026", "secret2026", "welcome2026",
  "qwerty2026", "letmein2026", "cricket", "dhaka", "bangladesh",
  "adda2025", "orbit2025", "password123456", "admin123456",
  "secret123456", "hello123456", "test123456", "demo2026",
  "sample2026", "michael123", "jennifer123", "arsenal123",
  "chelsea123", "coffee123", "cookie123", "strawberry", "yankees",
  "arsenal", "chelsea", "coffee", "cookie", "cricket123456",
  "dhaka2026", "bangladesh2026", "adda-app123", "provider123",
  "owner123", "device123", "review123", "evidence2026", "123456789",
  "1234567890", "qazwsx", "daniel123", "qwerty12345", "password12345",
  "adda2027", "test2026",
  ...PROMOTION_EVIDENCE_KINDS.map(
    (k) => k.replaceAll("_", "-")),
  ...Object.values(ENVIRONMENTS).map(
    (k) => k.replaceAll("_", "-")),
  "physical_device", "owner_approval",
  "security_review", "evidence-pass", "pass-evidence",
  ...FEATURES, ...PROMOTION_EVIDENCE_KINDS,
  ...Object.values(ENVIRONMENTS)];
for (const word of TEMPLATE_WORDS)
  for (const variant of [word, word.toUpperCase(),
      word ? word[0].toUpperCase() + word.slice(1) : word,
      word + "\n"])
    // B71-A: sha3-256 template hashes were eligible.
    for (const algo of ["sha1", "sha256", "sha384",
        "sha512", "sha3-256",
        // B72-A: other-algorithm template hashes.
        "sha512-256", "shake128", "blake2s256",
        // B73-A: remaining other-algorithm hashes.
        // B73-B: blake2b/shake256 template hashes.
        "sha3-512", "sha3-384", "shake256", "blake2b512", "sha512-224"]) {
      const h = createHash(algo, algo.startsWith("shake")
        ? { outputLength: 32 } : undefined)
        .update(variant)
        .digest("hex");
      TEMPLATE_HASHES.add(h);
      TEMPLATE_HASHES.add(h.slice(0, 40));
      TEMPLATE_HASHES.add(h.slice(0, 64));
      // B72-B: tail/second-half windows of a
      // template hash (sha512 second half as an
      // artifact, sha256 tail as a commit pin)
      // were eligible; head slices alone missed
      // them.
      TEMPLATE_HASHES.add(h.slice(-40));
      TEMPLATE_HASHES.add(h.slice(-64));
      if (h.length > 64)
        TEMPLATE_HASHES.add(h.slice(64, 104));
      // B73-A: short digest padded by repetition
      // (sha512-224 + its head) as an artifact.
      if (h.length < 64)
        TEMPLATE_HASHES.add(h + h.slice(0, 64 - h.length));
    }
// B71-B: md5-pair template hashes (md5("test") +
// md5("testx") as an artifact) and an md5 template
// hash padded to 40 hex as a commit pin were
// eligible; the sha-family set above missed both.
for (const word of TEMPLATE_WORDS)
  for (const variant of [word, word.toUpperCase(),
      word ? word[0].toUpperCase() + word.slice(1) : word,
      word + "\n"]) {
    const m = createHash("md5").update(variant)
      .digest("hex");
    const pair = m + createHash("md5")
      .update(variant + "x").digest("hex");
    TEMPLATE_HASHES.add(pair);
    // B72-B: md5-pair truncated to a 40-hex
    // commit pin was eligible.
    TEMPLATE_HASHES.add(pair.slice(0, 40));
    TEMPLATE_HASHES.add(m + m.slice(0, 8));
    // B73-B: md5 pair with a "1" suffix, sha1 pair
    // and sha224-padded template hashes (and their
    // 40-hex commit-pin truncations) were eligible.
    const pair1 = m + createHash("md5")
      .update(variant + "1").digest("hex");
    TEMPLATE_HASHES.add(pair1);
    TEMPLATE_HASHES.add(pair1.slice(0, 40));
    const s1 = createHash("sha1").update(variant)
      .digest("hex");
    const s1pair = s1 + createHash("sha1")
      .update(variant + "1").digest("hex")
      .slice(0, 24);
    TEMPLATE_HASHES.add(s1pair);
    TEMPLATE_HASHES.add(s1pair.slice(0, 40));
    const s224 = createHash("sha224").update(variant)
      .digest("hex");
    TEMPLATE_HASHES.add(s224 + s224.slice(0, 8));
    TEMPLATE_HASHES.add(s224.slice(0, 40));
    // B74-B: md5 pair with a "2" suffix, sha1 pair
    // with an "x" suffix, ripemd160 pair and
    // sha3-224-padded template hashes (and their
    // 40-hex commit-pin truncations) were eligible.
    const pair2 = m + createHash("md5")
      .update(variant + "2").digest("hex");
    TEMPLATE_HASHES.add(pair2);
    TEMPLATE_HASHES.add(pair2.slice(0, 40));
    const s1pairx = s1 + createHash("sha1")
      .update(variant + "x").digest("hex")
      .slice(0, 24);
    TEMPLATE_HASHES.add(s1pairx);
    TEMPLATE_HASHES.add(s1pairx.slice(0, 40));
    const rmd = createHash("ripemd160")
      .update(variant).digest("hex") +
      createHash("ripemd160").update(variant + "x")
        .digest("hex").slice(0, 24);
    TEMPLATE_HASHES.add(rmd);
    TEMPLATE_HASHES.add(rmd.slice(0, 40));
    const s3224 = createHash("sha3-224")
      .update(variant).digest("hex");
    TEMPLATE_HASHES.add(s3224 + s3224.slice(0, 8));
    TEMPLATE_HASHES.add(s3224.slice(0, 40));
    // B75-B: md5 pair "3"/"a", sha1 pair "2",
    // ripemd160 pair "2" and sha224 pair template
    // hashes (and 40-hex commit-pin truncations).
    for (const suffix of ["3", "a"]) {
      const mp = m + createHash("md5")
        .update(variant + suffix).digest("hex");
      TEMPLATE_HASHES.add(mp);
      TEMPLATE_HASHES.add(mp.slice(0, 40));
    }
    const s1pair2 = s1 + createHash("sha1")
      .update(variant + "2").digest("hex")
      .slice(0, 24);
    TEMPLATE_HASHES.add(s1pair2);
    TEMPLATE_HASHES.add(s1pair2.slice(0, 40));
    const rmd2 = createHash("ripemd160")
      .update(variant).digest("hex") +
      createHash("ripemd160").update(variant + "2")
        .digest("hex").slice(0, 24);
    TEMPLATE_HASHES.add(rmd2);
    TEMPLATE_HASHES.add(rmd2.slice(0, 40));
    const s224pair = s224 + createHash("sha224")
      .update(variant + "x").digest("hex")
      .slice(0, 8);
    TEMPLATE_HASHES.add(s224pair);
    TEMPLATE_HASHES.add(s224pair.slice(0, 40));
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
  // B70-A: digits of pi / e / sqrt(2) filled as a
  // 64-hex artifact hash.
  "3141592653589793238462643383279502884197169399375105820974944592",
  "2718281828459045235360287471352662497757247093699959574966967627",
  "1414213562373095048801688724209698078569671875376948073176679737",
  // B71-A: digits of phi / sqrt(3) / ln(2) likewise.
  "1618033988749894848204586834365638117720309179805762862135448622",
  "1732050807568877293527446341505872366942805257653815480638078800",
  "0693147180559945309417232121458176649455309417232121458176649455",
  // B72-A: digits of sqrt(5) / Fibonacci likewise.
  "2236067977499789696409173668731276235440618359611525724270897259",
  "1123581321345589144233377610987159725844181676510946177112865746",
  // B72-B: digits of sqrt(5) / Euler-Mascheroni.
  "2236067977499789696409173668731276235440618359611525724270892724",
  "0577215664901532860606512090082402431042159335939399235988057672",
  // B73-A: digits of sqrt(6)/sqrt(7)/ln(10).
  // B73-B: digits of ln(10) / primes likewise.
  "2449489742783178098197284074452301283615904257102515662434252357",
  "2645751311064590590503612491527715202591832782403112160517905210",
  "2302585092994045684017991454684364207601101488628772976033327900",
  "2302585092994045684017991454684364207601101488628772972603327900",
  "0203050711131719232931374143475359616771737983899710110310710911",
  // B74-A: digits of Catalan/sqrt(8)/sqrt(10)/
  // ln(3)/log10(2)/1/e/pi^2 likewise.
  // B74-B: digits of sqrt(8)/sqrt(10)/ln(3) likewise.
  "0915965594177219015054603514932384110774149374281672134266498119",
  "2828427124746190097603377448419396157139343750753896146353359475",
  "3162277660168379331998893544432718533719555139325216826857504852",
  "1098612288668109691395245236922525704647490557822749451734694333",
  "0301029995663981195213738894724493026768189881462108541310427461",
  "0367879441171442321595523770161460867445811131031767834507836801",
  "9869604401089358618834490999876151135313699407240790626413349376",
  "2828427124746190097603377448416915473745089618015217072925183664",
  "3162277660168379331998893544432718533719555139325216826775752442",
  "1098612288668109693952452369222535704902273844692057763105707480",
  // B75-A: digits of sqrt(11..15)/ln(5)/ln(7)/
  // log10(3)/e^2/(pi/2) likewise.
  // B75-B: digits of sqrt(11)/ln(5)/log10(3)
  // likewise (64-hex artifact and 40-hex pin).
  "3316624790355399849114932736670686683927088545589353597058682146",
  "3464101615137754587054892683011744733885610507620761256111613958",
  "3605551275463989293119221267470495946251296573845246212710453056",
  "3741657386773941385583748732316549301756019807778726946303745467",
  "3872983346207416885179265399782399610832921705291590826587573766",
  "1609437912434100374600759333226187639525601354268517721912647891",
  "1945910149055313305105352743443179729637084729581861188459390149",
  "0477121254719662437295027903255115309200128864190695864829865640",
  "7389056098930650227230427460575007813180315570551847324087127822",
  "1570796326794896619231321691639751442098584699687552910487472296",
  "3316624790355399849114932736670686683927",
  "1609437912434100374600759333226187639525",
  "0477121254719662437295027903255115309200",
]);
const sentinelHex = (v) => {
  if (KNOWN_TEMPLATE_HEX.has(v) || TEMPLATE_HASHES.has(v)) return true;
  // B68-B: a hash built from only a few hex symbols
  // (<= 5 of 16; a genuine commit/artifact hash uses
  // ~15) is a filled placeholder, however non-periodic.
  // B69-B: six symbols, one symbol dominating >40%
  // (genuine max count ~9/64), or a fully sorted hash
  // is the same filled shape.
  // B72-B: seven hex symbols is the same filled
  // shape (a genuine hash uses ~15 of 16).
  // B73-B: eight symbols likewise.
  // B74-B: nine symbols likewise (a genuine hash
  // uses ~15 of 16).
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
  // B72-B: an artifact derived from TWO other
  // kinds' hashes (xor, half-splice, hash of the
  // pair) or xor with the commit was eligible 56;
  // pairwise copiedFrom cannot see it, and entry
  // order must not matter, so pair forms are
  // precomputed from the distinct (kind, hash)
  // pairs present. Genuine distinct artifacts
  // never equal a pair form of two others.
  const pairForms = new Set();
  {
    const distinct = new Map();
    for (const raw of evidenceEntries) {
      const got = snap(() => ({
        kind: raw?.kind,
        hash: raw?.artifactSha256 }));
      if (got.ok &&
          PROMOTION_EVIDENCE_KINDS.includes(
            got.value.kind) &&
          shaOk(got.value.hash))
        distinct.set(
          `${got.value.kind}:${got.value.hash}`,
          got.value);
    }
    const pairs = [...distinct.values()];
    const commitPad = commit + commit.slice(0, 24);
    const xorHex = (a, b) => Buffer.from(a, "hex")
      .map((x, i) => x ^ Buffer.from(b, "hex")[i])
      .toString("hex");
    // A form equal to one of its own sources is a
    // trivial self-derivation (an artifact sharing a
    // half with another kind splices to itself), not
    // a pair copy.
    const addPair = (form, a, b) => {
      if (form !== a.hash && form !== b?.hash)
        pairForms.add(form);
    };
    for (const a of pairs) {
      addPair(xorHex(a.hash, commitPad), a, null);
      // B75-B: byte add/sub against the padded
      // commit is the same derived copy as xor.
      {
        const ab0 = Buffer.from(a.hash, "hex");
        const cb0 = Buffer.from(commitPad, "hex");
        addPair(ab0.map((x, i) => (x + cb0[i]) % 256)
          .toString("hex"), a, null);
        addPair(ab0.map((x, i) =>
          (x - cb0[i] + 256) % 256).toString("hex"),
          a, null);
      }
      for (const b of pairs) {
        if (a.kind === b.kind || a.hash === b.hash)
          continue;
        addPair(xorHex(a.hash, b.hash), a, b);
        addPair(a.hash.slice(0, 32) + b.hash.slice(32),
          a, b);
        addPair(createHash("sha256")
          .update(a.hash + b.hash).digest("hex"), a, b);
        addPair(createHash("sha256")
          .update(`${a.hash}:${b.hash}`)
          .digest("hex"), a, b);
        // B73-A: comma-joined, sha512-truncated and
        // md5 pair hashes, and quarter splices.
        addPair(createHash("sha256")
          .update(`${a.hash},${b.hash}`)
          .digest("hex"), a, b);
        addPair(createHash("sha512")
          .update(a.hash + b.hash).digest("hex")
          .slice(0, 64), a, b);
        addPair(createHash("md5")
          .update(a.hash + b.hash).digest("hex") +
          createHash("md5")
            .update(b.hash + a.hash).digest("hex"),
          a, b);
        addPair(a.hash.slice(0, 16) +
          b.hash.slice(16, 32) + a.hash.slice(32, 48) +
          b.hash.slice(48), a, b);
        // B74-A: pipe/underscore/semicolon pair
        // hashes, sha3/blake pair hashes, HMAC pair,
        // byte avg/min/max, eighth and nibble
        // splices, xor-with-reversed pair forms.
        // B75-A: more pair-hash separators.
        for (const sep of ["|", "_", ";", "~", "+",
            "=", "&", "?", "#", "@", "::", "--", "__",
            "\n", "\t"])
          addPair(createHash("sha256")
            .update(a.hash + sep + b.hash).digest("hex"),
            a, b);
        addPair(createHash("sha3-256")
          .update(a.hash + b.hash).digest("hex"), a, b);
        addPair(createHash("blake2s256")
          .update(a.hash + b.hash).digest("hex"), a, b);
        addPair(createHmac("sha256", a.hash)
          .update(b.hash).digest("hex"), a, b);
        {
          const ab2 = Buffer.from(a.hash, "hex");
          const bb2 = Buffer.from(b.hash, "hex");
          addPair(ab2.map((x, i) => (x + bb2[i]) >> 1)
            .toString("hex"), a, b);
          addPair(ab2.map((x, i) => Math.min(x, bb2[i]))
            .toString("hex"), a, b);
          addPair(ab2.map((x, i) => Math.max(x, bb2[i]))
            .toString("hex"), a, b);
          addPair(ab2.map((x, i) => x ^ bb2[31 - i])
            .toString("hex"), a, b);
        }
        addPair([0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
          (k % 2 ? b.hash : a.hash)
            .slice(k * 8, k * 8 + 8)).join(""), a, b);
        addPair(a.hash.slice(0, 32).split("")
          .map((c, i) => c + b.hash[i]).join(""), a, b);
        // B75-A: other-algorithm/HMAC pair hashes,
        // reversed and/or, ceil-average, weighted
        // pair arithmetic, nibble add/sub and 4-hex
        // chunk splices were eligible copies.
        addPair(createHash("sha512-256")
          .update(a.hash + b.hash).digest("hex"), a, b);
        addPair(createHash("shake128",
          { outputLength: 32 }).update(a.hash + b.hash)
          .digest("hex"), a, b);
        addPair(createHash("shake256",
          { outputLength: 32 }).update(a.hash + b.hash)
          .digest("hex"), a, b);
        addPair(createHash("blake2b512")
          .update(a.hash + b.hash).digest("hex")
          .slice(0, 64), a, b);
        addPair(createHash("sha3-384")
          .update(a.hash + b.hash).digest("hex")
          .slice(0, 64), a, b);
        addPair(createHash("sha3-512")
          .update(a.hash + b.hash).digest("hex")
          .slice(0, 64), a, b);
        addPair(createHmac("sha512", a.hash)
          .update(b.hash).digest("hex").slice(0, 64),
          a, b);
        addPair(createHmac("sha384", a.hash)
          .update(b.hash).digest("hex").slice(0, 64),
          a, b);
        {
          const ab75 = Buffer.from(a.hash, "hex");
          const bb75 = Buffer.from(b.hash, "hex");
          addPair(ab75.map((x, i) => x & bb75[31 - i])
            .toString("hex"), a, b);
          addPair(ab75.map((x, i) => x | bb75[31 - i])
            .toString("hex"), a, b);
          addPair(ab75.map((x, i) =>
            Math.ceil((x + bb75[i]) / 2))
            .toString("hex"), a, b);
          addPair(ab75.map((x, i) =>
            (2 * x + bb75[i]) % 256).toString("hex"),
            a, b);
          addPair(ab75.map((x, i) =>
            (x + 2 * bb75[i]) % 256).toString("hex"),
            a, b);
        }
        addPair(a.hash.split("").map((c, i) =>
          ((parseInt(c, 16) +
            parseInt(b.hash[i], 16)) % 16)
            .toString(16)).join(""), a, b);
        addPair(a.hash.split("").map((c, i) =>
          ((parseInt(c, 16) -
            parseInt(b.hash[i], 16) + 16) % 16)
            .toString(16)).join(""), a, b);
        addPair(Array.from({ length: 16 }, (_, k) =>
          (k % 2 ? b.hash : a.hash)
            .slice(k * 4, k * 4 + 4)).join(""), a, b);
        // B73-B: pair arithmetic (and/or/add/sub),
        // byte interleave and hash-of-pair in other
        // separators/encodings were eligible copies.
        const ab = Buffer.from(a.hash, "hex");
        const bb = Buffer.from(b.hash, "hex");
        addPair(ab.map((x, i) => x & bb[i])
          .toString("hex"), a, b);
        addPair(ab.map((x, i) => x | bb[i])
          .toString("hex"), a, b);
        addPair(ab.map((x, i) => (x + bb[i]) % 256)
          .toString("hex"), a, b);
        addPair(ab.map((x, i) =>
          (x - bb[i] + 256) % 256).toString("hex"),
          a, b);
        addPair([...ab].map((x, i) =>
            i % 2 ? bb[i] : x)
          .map((x) => x.toString(16).padStart(2, "0"))
          .join(""), a, b);
        addPair(createHash("sha256")
          .update(`${a.hash}/${b.hash}`)
          .digest("hex"), a, b);
        addPair(createHash("sha256")
          .update(`${a.hash}-${b.hash}`)
          .digest("hex"), a, b);
        addPair(createHash("sha256")
          .update(Buffer.concat([ab, bb]))
          .digest("hex"), a, b);
        addPair(createHash("md5")
            .update(a.hash + b.hash).digest("hex") +
          createHash("md5")
            .update(b.hash + a.hash).digest("hex"),
          a, b);
        addPair(createHash("sha512")
          .update(a.hash + b.hash).digest("hex")
          .slice(0, 64), a, b);
        // B74-B: nibble/chunk-8 alternating splices,
        // xor/add against the reversed other hash,
        // byte min/max/average, hash-of-pair in
        // other separators/algorithms and HMAC
        // keyed by one kind over the other were
        // eligible cross-kind copies.
        addPair(a.hash.split("")
          .map((c, i) => i % 2 ? b.hash[i] : c)
          .join(""), a, b);
        addPair([0, 8, 16, 24, 32, 40, 48, 56]
          .map((o, i) => (i % 2 ? b.hash : a.hash)
            .slice(o, o + 8)).join(""), a, b);
        addPair(ab.map((x, i) => x ^ bb[31 - i])
          .toString("hex"), a, b);
        addPair(ab.map((x, i) =>
          (x + bb[31 - i]) % 256).toString("hex"),
          a, b);
        addPair(ab.map((x, i) => Math.min(x, bb[i]))
          .toString("hex"), a, b);
        addPair(ab.map((x, i) => Math.max(x, bb[i]))
          .toString("hex"), a, b);
        addPair(ab.map((x, i) =>
          Math.floor((x + bb[i]) / 2))
          .toString("hex"), a, b);
        for (const sep of [";", "|", "_", "."])
          addPair(createHash("sha256")
            .update(a.hash + sep + b.hash)
            .digest("hex"), a, b);
        addPair(createHash("sha3-256")
          .update(a.hash + b.hash).digest("hex"),
          a, b);
        addPair(createHash("blake2s256")
          .update(a.hash + b.hash).digest("hex"),
          a, b);
        addPair(createHmac("sha256", a.hash)
          .update(b.hash).digest("hex"), a, b);
        // B75-B: chunk-4 splice, byte abs-diff/
        // multiply/ceil-average, reversed and/or/
        // min/max, @/#/+//=/tab/newline/JSON-array
        // pair hashes and sha384/sha512-second-half/
        // HMAC-384/512 pair hashes were eligible.
        addPair(Array.from({ length: 16 }, (_, k) =>
          (k % 2 ? b.hash : a.hash)
            .slice(k * 4, k * 4 + 4)).join(""), a, b);
        addPair(ab.map((x, i) => Math.abs(x - bb[i]))
          .toString("hex"), a, b);
        addPair(ab.map((x, i) => (x * bb[i]) % 256)
          .toString("hex"), a, b);
        addPair(ab.map((x, i) =>
          Math.ceil((x + bb[i]) / 2)).toString("hex"),
          a, b);
        addPair(ab.map((x, i) => x & bb[31 - i])
          .toString("hex"), a, b);
        addPair(ab.map((x, i) => x | bb[31 - i])
          .toString("hex"), a, b);
        addPair(ab.map((x, i) =>
          Math.min(x, bb[31 - i])).toString("hex"),
          a, b);
        addPair(ab.map((x, i) =>
          Math.max(x, bb[31 - i])).toString("hex"),
          a, b);
        for (const sep of ["@", "#", "+", "=", "\t",
            "\n", "&", "!", "~"])
          addPair(createHash("sha256")
            .update(a.hash + sep + b.hash)
            .digest("hex"), a, b);
        addPair(createHash("sha256")
          .update(JSON.stringify([a.hash, b.hash]))
          .digest("hex"), a, b);
        addPair(createHash("sha384")
          .update(a.hash + b.hash).digest("hex")
          .slice(0, 64), a, b);
        addPair(createHash("sha512")
          .update(a.hash + b.hash).digest("hex")
          .slice(64), a, b);
        addPair(createHmac("sha384", a.hash)
          .update(b.hash).digest("hex").slice(0, 64),
          a, b);
        addPair(createHmac("sha512", a.hash)
          .update(b.hash).digest("hex").slice(0, 64),
          a, b);
      }
    }
    // B74-B: byte-add of three other kinds' hashes
    // (bounded like the B73-A triple-xor arm).
    if (pairs.length <= 24)
      for (const a of pairs)
        for (const b of pairs)
          for (const c of pairs) {
            if (a.kind === b.kind || a.kind === c.kind ||
                b.kind === c.kind) continue;
            const ab = Buffer.from(a.hash, "hex");
            const bb = Buffer.from(b.hash, "hex");
            const cb = Buffer.from(c.hash, "hex");
            const form = ab.map((x, i) =>
              (x + bb[i] + cb[i]) % 256)
              .toString("hex");
            if (form !== c.hash) addPair(form, a, b);
          }
    // B73-A: xor of three distinct kinds' hashes.
    // Bounded: a clean manifest has 6 distinct pairs;
    // beyond 24 the pair forms above still apply.
    if (pairs.length <= 24)
      for (const a of pairs)
        for (const b of pairs)
          for (const c of pairs) {
            if (a.kind === b.kind || a.kind === c.kind ||
                b.kind === c.kind) continue;
            const form = xorHex(xorHex(a.hash, b.hash),
              c.hash);
            if (form !== a.hash && form !== b.hash &&
                form !== c.hash)
              pairForms.add(form);
            // B74-A: triple byte-add and third-splice
            // forms of three other kinds.
            const ab3 = Buffer.from(a.hash, "hex");
            const bb3 = Buffer.from(b.hash, "hex");
            const cb3 = Buffer.from(c.hash, "hex");
            const addForm = ab3.map((x, i) =>
              (x + bb3[i] + cb3[i]) % 256).toString("hex");
            if (addForm !== a.hash && addForm !== b.hash &&
                addForm !== c.hash)
              pairForms.add(addForm);
            const spliceForm = a.hash.slice(0, 22) +
              b.hash.slice(22, 43) + c.hash.slice(43);
            if (spliceForm !== a.hash &&
                spliceForm !== b.hash &&
                spliceForm !== c.hash)
              pairForms.add(spliceForm);
            // B75-A: triple min/max/average, equal-
            // third splice and triple-hash forms.
            const tripleForms = [
              ab3.map((x, i) =>
                Math.min(x, bb3[i], cb3[i]))
                .toString("hex"),
              ab3.map((x, i) =>
                Math.max(x, bb3[i], cb3[i]))
                .toString("hex"),
              ab3.map((x, i) => Math.floor(
                (x + bb3[i] + cb3[i]) / 3))
                .toString("hex"),
              a.hash.slice(0, 21) + b.hash.slice(21, 42) +
                c.hash.slice(42),
              createHash("sha256")
                .update(a.hash + b.hash + c.hash)
                .digest("hex"),
              createHash("sha256").update(
                `${a.hash}:${b.hash}:${c.hash}`)
                .digest("hex"),
            ];
            // B75-B: triple min/max/median/average
            // and triple-concat hashes of three
            // other kinds were eligible copies.
            const tripleFormsB = [
                ab3.map((x, i) =>
                  Math.min(x, bb3[i], cb3[i]))
                  .toString("hex"),
                ab3.map((x, i) =>
                  Math.max(x, bb3[i], cb3[i]))
                  .toString("hex"),
                ab3.map((x, i) => [x, bb3[i], cb3[i]]
                  .sort((p, q) => p - q)[1])
                  .toString("hex"),
                ab3.map((x, i) => Math.floor(
                  (x + bb3[i] + cb3[i]) / 3))
                  .toString("hex"),
                createHash("sha256")
                  .update(a.hash + b.hash + c.hash)
                  .digest("hex"),
                createHash("sha256")
                  .update(`${a.hash}:${b.hash}:${c.hash}`)
                  .digest("hex"),];
            for (const form of [...tripleForms, ...tripleFormsB])
              if (form !== a.hash && form !== b.hash &&
                  form !== c.hash)
                pairForms.add(form);
          }
    // B73-B: xor of three other kinds' hashes was
    // an eligible copy pair forms cannot see.
    for (const a of pairs)
      for (const b of pairs)
        for (const c of pairs) {
          if (a.kind === b.kind || b.kind === c.kind ||
              a.kind === c.kind) continue;
          const form = xorHex(xorHex(a.hash, b.hash),
            c.hash);
          // A form equal to a source is a trivial
          // self-derivation (same hash under two
          // kinds xors back to the third), not a copy.
          if (form !== c.hash) addPair(form, a, b);
        }
  }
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
    // B69-B: JSON forms, raw-commit-bytes and
    // sha512-truncated hashes, more separators/case
    // variants and timestamp combinations were still
    // eligible; all are anyone-can-derive from the
    // manifest alone.
    const derivedKey =
      `${commit}:${e.feature}:${e.kind}:${generatedAt}:` +
      `${e.capturedAt}`;
    if (!DERIVED_CACHE.has(derivedKey)) {
      if (DERIVED_CACHE.size > 8192) DERIVED_CACHE.clear();
      const parts = [commit, e.feature, e.kind,
        ENVIRONMENTS[e.kind], "pass", generatedAt,
        e.capturedAt].filter((x) => typeof x === "string");
      const strings = [commit, e.feature, e.kind,
        e.feature.toLowerCase(), e.kind.toUpperCase(),
        commit.toUpperCase(), commit + "\n",
        JSON.stringify({ feature: e.feature,
          kind: e.kind, commit }),
        JSON.stringify({ commit, feature: e.feature,
          kind: e.kind, result: "pass" }),
        JSON.stringify([e.feature, e.kind, commit]),
        // Bare manifest timestamps (B68-A derived set).
        generatedAt, e.capturedAt,
        // B72-B: commit transforms (reversed,
        // byte-reversed, doubled, 0x/base64 forms)
        // and bare date/epoch timestamps hashed to
        // an eligible artifact.
        [...commit].reverse().join(""),
        commit.match(/../g).reverse().join(""),
        `${commit}:${commit}`, commit + commit,
        "0x" + commit,
        Buffer.from(commit).toString("base64"),
        Buffer.from(commit).toString("base64url"),
        Buffer.from(commit).toString("hex"),
        typeof generatedAt === "string"
          ? generatedAt.slice(0, 10) : generatedAt,
        typeof e.capturedAt === "string"
          ? e.capturedAt.slice(0, 10) : e.capturedAt,
        String(Date.parse(generatedAt)),
        String(Date.parse(e.capturedAt)),
        // B73-A: epoch-seconds, slash date, ISO
        // without Z, version-bound commit and
        // lowercase-feature/commit derivations.
        String(Math.floor(Date.parse(generatedAt) / 1000)),
        String(Math.floor(Date.parse(e.capturedAt) / 1000)),
        typeof generatedAt === "string"
          ? generatedAt.slice(0, 10).replaceAll("-", "/")
          : generatedAt,
        typeof generatedAt === "string"
          ? generatedAt.slice(0, -1) : generatedAt,
        typeof e.capturedAt === "string"
          ? e.capturedAt.slice(0, -1) : e.capturedAt,
        "1:" + commit, "v1:" + commit,
        // B74-A: version/evidence/@-bound and
        // epoch/kind-result derived combos.
        "version:1:" + commit,
        "evidence:" + e.kind,
        e.kind + "@" + commit, commit + "@" + e.kind,
        String(Date.parse(generatedAt)) + ":" + e.kind,
        String(Date.parse(e.capturedAt)) + ":" + e.kind,
        JSON.stringify({ kind: e.kind,
          result: "pass" }),
        e.feature.toLowerCase() + ":" + commit,
        commit + ":" + e.feature.toLowerCase(),
        // B73-B: epoch-seconds, slash/compact dates
        // and a bracketed commit hashed likewise.
        String(Math.floor(Date.parse(generatedAt)
          / 1000)),
        String(Math.floor(Date.parse(e.capturedAt)
          / 1000)),
        typeof generatedAt === "string"
          ? generatedAt.slice(0, 10)
              .replaceAll("-", "/") : generatedAt,
        typeof e.capturedAt === "string"
          ? e.capturedAt.slice(0, 10)
              .replaceAll("-", "/") : e.capturedAt,
        typeof generatedAt === "string"
          ? generatedAt.slice(0, 10)
              .replaceAll("-", "") : generatedAt,
        typeof e.capturedAt === "string"
          ? e.capturedAt.slice(0, 10)
              .replaceAll("-", "") : e.capturedAt,
        "[" + commit + "]",
        // B74-B: @/#-bound, labelled and short-commit
        // derivations were eligible.
        commit + "@" + e.kind, commit + "#" + e.kind,
        e.kind + "@" + commit, "evidence:" + commit,
        commit + "|pass", e.kind + "@" + e.feature,
        e.feature + "#" + e.kind, "commit:" + commit,
        commit.slice(0, 7), commit.slice(0, 12),
        // B75-A: #-bound, version=, v1-kind, pass-
        // bound, timestamp#kind, epoch-seconds:kind,
        // JSON and =-bound derived combos.
        e.kind + "#" + commit, "version=1:" + commit,
        "v1:" + e.kind + ":" + commit,
        e.kind + ":" + commit + ":pass",
        "pass:" + e.kind + ":" + commit,
        commit + ":" + e.kind + ":pass",
        generatedAt + "#" + e.kind,
        e.kind + "#" + generatedAt,
        e.capturedAt + "#" + e.kind,
        e.kind + "#" + e.capturedAt,
        String(Math.floor(Date.parse(generatedAt)
          / 1000)) + ":" + e.kind,
        String(Math.floor(Date.parse(e.capturedAt)
          / 1000)) + ":" + e.kind,
        JSON.stringify({ commit, kind: e.kind }),
        e.kind + "=" + commit,
        e.feature + "@" + e.kind,
        "evidence:" + e.feature + ":" + e.kind,
        JSON.stringify({ feature: e.feature,
          kind: e.kind, result: "pass" }),
        // B75-B: @/#/+ feature/commit/evidence and
        // version/JSON kind derivations likewise.
        commit + "@evidence", e.kind + "#" + commit,
        "evidence@" + e.kind, e.kind + "@evidence",
        commit + "+" + e.kind, e.kind + "+" + commit,
        "version:1:" + e.kind, "v1:" + e.kind,
        JSON.stringify({ kind: e.kind, commit }),
        JSON.stringify({ feature: e.feature,
          kind: e.kind }),
        commit + "@" + e.feature,
        e.feature + "@" + commit,
        commit + "#" + e.feature,
        ...Object.values(ENVIRONMENTS).flatMap(
          (env) => [env + ":" + commit,
            commit + ":" + env]),
        createHash("sha256").update(commit).digest("hex")]
        .filter((x) => typeof x === "string");
      // B74-B: other date orders, ISO-with-offset
      // and RFC-1123 timestamp derivations.
      for (const ts of [generatedAt, e.capturedAt])
        if (typeof ts === "string" &&
            /^\d{4}-\d{2}-\d{2}T/.test(ts)) {
          const [y, mo, dd] = ts.slice(0, 10)
            .split("-");
          strings.push(`${dd}/${mo}/${y}`,
            `${mo}/${dd}/${y}`, `${dd}-${mo}-${y}`,
            ts.replace(/Z$/, "+00:00"),
            new Date(ts).toUTCString(),
            // B75-B: dotted/reversed-dash dates,
            // no-seconds/space timestamps, date:kind
            // and epoch-hex derivations likewise.
            `${dd}.${mo}.${y}`, `${mo}-${dd}-${y}`,
            ts.slice(0, 16) + "Z",
            ts.slice(0, 10) + " " + ts.slice(11, 19),
            `${ts.slice(0, 10)}:${e.kind}`,
            `${e.kind}:${ts.slice(0, 10)}`,
            Date.parse(ts).toString(16));
        }
      const joinAll = (seps, combos) => {
        for (const sep of seps)
          for (const combo of combos)
            if (combo.every((x) => typeof x === "string"))
              strings.push(combo.join(sep));
      };
      joinAll([":", "-", "_", "/", "|", " ", "=", "::", ""],
        [[e.feature, e.kind], [e.kind, e.feature],
          [commit, e.kind], [commit, e.feature, e.kind],
          [e.feature, e.kind, "pass"]]);
      joinAll([":", "-", ""],
        [[e.kind, commit], [commit, e.feature],
          [e.feature, commit], [e.feature, e.kind, commit],
          [e.kind, "pass"], [e.feature, "pass"],
          // B70-A: pass-first combos (sha256("pass" +
          // kind/feature)) were eligible.
          ["pass", e.kind], ["pass", e.feature],
          [e.kind, ENVIRONMENTS[e.kind]]]);
      // B70-B: uppercase-kind, pass-first, kind:kind
      // and environment:pass derivations were eligible.
      joinAll([":", "-", "_"],
        [[e.feature, e.kind.toUpperCase()],
          [e.kind.toUpperCase(), e.feature],
          ["pass", e.kind], [e.kind, e.kind],
          [ENVIRONMENTS[e.kind], "pass"],
          ["pass", ENVIRONMENTS[e.kind]],
          [e.kind, e.feature, "pass"]]);
      // Another kind's environment label + pass
      // (sha256("owner:pass") as provider).
      joinAll([":"],
        Object.values(ENVIRONMENTS).flatMap(
          (env) => [[env, "pass"], ["pass", env]]));
      joinAll(["/"], [[e.kind, e.kind],
        ["pass", e.kind],
        [e.feature, e.kind.toUpperCase()]]);
      // B71-A: pass-first triples, kind/feature/pass
      // orderings, environment:feature (incl. another
      // kind's environment), commit:pass and
      // timestamp:kind derivations were eligible.
      joinAll([":", "-", "_", "/", ""],
        [["pass", e.feature, e.kind],
          ["pass", e.kind, e.feature],
          [e.kind, e.feature, "pass"]]);
      joinAll([":", "-", "_"],
        [[ENVIRONMENTS[e.kind], e.feature],
          [e.feature, ENVIRONMENTS[e.kind]],
          [commit, "pass"], ["pass", commit],
          [generatedAt, e.kind], [e.kind, generatedAt],
          [e.capturedAt, e.kind]]);
      joinAll([":"],
        Object.values(ENVIRONMENTS).flatMap(
          (env) => [[env, e.feature], [e.feature, env]]));
      // B71-B: kind/feature/commit and pass/feature/
      // kind join orders were eligible derivations.
      joinAll([":", "-", "_"],
        [[e.kind, e.feature, commit],
          [commit, e.kind, e.feature],
          ["pass", e.feature, e.kind],
          [e.feature, "pass", e.kind]]);
      // B72-A: feature/timestamp, generated:captured,
      // commit:timestamp and kind:env:pass combos.
      joinAll([":", "-", "_"],
        [[e.feature, generatedAt],
          [e.feature, e.capturedAt],
          [commit, generatedAt], [commit, e.capturedAt],
          [generatedAt, e.capturedAt],
          [e.kind, ENVIRONMENTS[e.kind], "pass"]]);
      // B72-B: kind/environment/commit and
      // timestamp/feature derivations were
      // eligible (feature-bound ones poison only
      // that feature).
      joinAll([":", "-", "_"],
        [[e.kind, ENVIRONMENTS[e.kind], commit],
          [commit, e.kind, ENVIRONMENTS[e.kind]],
          [ENVIRONMENTS[e.kind], e.kind, commit],
          [generatedAt, e.feature],
          [e.feature, generatedAt],
          [e.capturedAt, e.feature],
          [e.feature, e.capturedAt],
          [generatedAt, e.capturedAt]]);

      // B73-A: lowercase-feature, kind:env:feature,
      // upper-result, synthetic-flag and
      // kind:feature:env:pass derivations.
      joinAll([":", "-", "_"],
        [[e.feature.toLowerCase(), e.kind],
          [e.kind, e.feature.toLowerCase()],
          [e.kind, ENVIRONMENTS[e.kind], e.feature],
          ["PASS", e.kind], [e.kind, "PASS"],
          [e.kind, "false"], ["false", e.kind],
          [e.kind, e.feature, ENVIRONMENTS[e.kind],
            "pass"]]);
      // B73-B: commit:feature:pass, pass:commit:kind
      // and timestamp:kind:pass derivations.
      // B74-A: kind:timestamp:commit derivations.
      joinAll([":", "-", "_"],
        [[e.kind, generatedAt, commit],
          [e.kind, e.capturedAt, commit]]);
      joinAll([":", "-", "_"],
        [[commit, e.feature, "pass"],
          ["pass", commit, e.kind],
          [generatedAt, e.kind, "pass"],
          [e.capturedAt, e.kind, "pass"]]);
      joinAll([":", "-", "_", "|"],
        [[e.feature, e.kind, commit, generatedAt],
          [commit, e.feature, e.kind, e.capturedAt],
          [e.feature, e.kind, generatedAt],
          [e.feature, e.kind, e.capturedAt]]);
      const list = [
        ...strings.map((x) =>
          createHash("sha256").update(x).digest("hex")),
        createHash("sha256")
          .update(Buffer.from(commit, "hex")).digest("hex"),
        ...parts.flatMap((x) => [
          createHash("sha512").update(x).digest("hex")
            .slice(0, 64),
          // B70-B: sha384-truncated and the sha512
          // second half of a manifest part were
          // eligible derivations.
          createHash("sha512").update(x).digest("hex")
            .slice(64),
          createHash("sha384").update(x).digest("hex")
            .slice(0, 64),
          createHash("sha1").update(x).digest("hex") +
            createHash("sha1").update(x + ":2")
              .digest("hex").slice(0, 24),
          // B71-B: md5-pair of a manifest part
          // (md5(commit) + md5(commit + "x")) was an
          // eligible derivation.
          createHash("md5").update(x).digest("hex") +
            createHash("md5").update(x + "x")
              .digest("hex"),
          createHash("md5").update(x).digest("hex") +
            createHash("md5").update(x + ":2")
              .digest("hex"),
          // B72-A: other-algorithm part derivations.
          createHash("sha512-256").update(x)
            .digest("hex"),
          createHash("shake128", { outputLength: 32 })
            .update(x).digest("hex"),
          createHash("blake2s256").update(x)
            .digest("hex"),
          // B73-A: remaining other-algorithm parts.
          createHash("sha3-512").update(x)
            .digest("hex").slice(0, 64),
          createHash("sha3-384").update(x)
            .digest("hex").slice(0, 64),
          createHash("shake256", { outputLength: 32 })
            .update(x).digest("hex"),
          createHash("blake2b512").update(x)
            .digest("hex").slice(0, 64),
          // B73-B: sha1-pair, blake2b-truncated and
          // shake256 part derivations.
          createHash("sha1").update(x).digest("hex") +
            createHash("sha1").update(x + "x")
              .digest("hex").slice(0, 24),
          createHash("blake2b512").update(x)
            .digest("hex").slice(0, 64),
          createHash("shake256", { outputLength: 32 })
            .update(x).digest("hex"),
        ]),
        // B73-B: HMAC keyed by the commit over the
        // kind/environment/feature/pass labels.
        ...[e.kind, ENVIRONMENTS[e.kind], e.feature,
            "pass"].map((x) =>
          createHmac("sha256", commit).update(x)
            .digest("hex")),
      ];
      // B70-B: a derived hash reversed / byte-reversed
      // / nibble-swapped was eligible; judge those
      // transforms (and rotations, via set lookup of
      // the artifact's rotations) as derived too.
      // Transforms are involutions, so judging the
      // artifact's transforms against the plain set
      // is equivalent without expanding the set.
      DERIVED_CACHE.set(derivedKey,
        { list, set: new Set(list) });
    }
    const derived = DERIVED_CACHE.get(derivedKey);
    const nearDerived = shaOk(e.artifactSha256) &&
      (derived.list.some((d) => {
        let diff = 0;
        for (let i = 0; i < 64; i++)
          if (d[i] !== e.artifactSha256[i] && ++diff > 8)
            return false;
        return true;
      }) || [e.artifactSha256,
          [...e.artifactSha256].reverse().join(""),
          e.artifactSha256.match(/../g).reverse().join(""),
          e.artifactSha256.replace(/(.)(.)/g, "$2$1")]
          .some((form) => derived.set.has(form)) ||
        [e.artifactSha256,
          [...e.artifactSha256].reverse().join("")]
          .some((form) => {
            for (let r = 1; r < 64; r++)
              if (derived.set.has(
                  form.slice(r) + form.slice(0, r)))
                return true;
            return false;
          }));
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
      // B69-B: hash-of-the-other-hash (hex/upper/raw/
      // sha512-truncated/double), a nibble substitution
      // (complement/shift/xor, tweaked <= 16), and a
      // rotated transform tweaked <= 16 were eligible
      // 56; each is derivable from the other kind's
      // hash alone, not independent evidence. Rotated
      // near-duplicates are found by segment pigeonhole
      // (17 segments, diff <= 16 leaves one untouched),
      // so clean manifests stay cheap.
      const derivedFromHash = (hash) => new Set([
        createHash("sha256").update(hash).digest("hex"),
        createHash("sha256").update(hash.toUpperCase())
          .digest("hex"),
        createHash("sha256")
          .update(Buffer.from(hash, "hex")).digest("hex"),
        createHash("sha512").update(hash).digest("hex")
          .slice(0, 64),
        createHash("sha256").update(
          createHash("sha256").update(hash).digest("hex"))
          .digest("hex"),
        // B70-A: md5/sha1/base64/separator hash-of-hash
        // forms were eligible cross-kind copies.
        createHash("md5").update(hash).digest("hex")
          .repeat(2),
        createHash("md5")
          .update(Buffer.from(hash, "hex")).digest("hex")
          .repeat(2),
        createHash("md5").update(hash).digest("hex") +
          createHash("md5").update(hash + "x")
            .digest("hex"),
        createHash("sha1").update(hash).digest("hex") +
          createHash("sha1").update(hash + "1")
            .digest("hex").slice(0, 24),
        createHash("sha256")
          .update(Buffer.from(hash, "hex")
            .toString("base64")).digest("hex"),
        createHash("sha256")
          .update(Buffer.from(hash).toString("base64"))
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join(":"))
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join("-"))
          .digest("hex"),
        // B70-B: kind/commit-prefixed or -suffixed,
        // newline, reversed-hash and base64 forms,
        // sha384, the sha512 second half and the
        // sha1 pair of the other hash were eligible.
        ...PROMOTION_EVIDENCE_KINDS.flatMap((kind) => [
          createHash("sha256").update(`${kind}:${hash}`)
            .digest("hex"),
          createHash("sha256").update(`${hash}:${kind}`)
            .digest("hex"),
        ]),
        createHash("sha256").update(hash + commit)
          .digest("hex"),
        createHash("sha256").update(commit + hash)
          .digest("hex"),
        createHash("sha256").update(`${commit}:${hash}`)
          .digest("hex"),
        createHash("sha256").update(hash + "\n")
          .digest("hex"),
        createHash("sha256")
          .update([...hash].reverse().join(""))
          .digest("hex"),
        createHash("sha384").update(hash).digest("hex")
          .slice(0, 64),
        createHash("sha512").update(hash).digest("hex")
          .slice(64),
        createHash("sha1").update(hash).digest("hex") +
          createHash("sha1").update(hash + ":2")
            .digest("hex").slice(0, 24),
        // B71-A: sha3-256/sha224 hash-of-hash, pass- and
        // algorithm-prefixed, doubled, space/underscore
        // separator and base64url forms were eligible.
        createHash("sha3-256").update(hash).digest("hex"),
        createHash("sha3-256")
          .update(Buffer.from(hash, "hex")).digest("hex"),
        createHash("sha224").update(hash).digest("hex") +
          createHash("sha224").update(hash).digest("hex")
            .slice(0, 8),
        createHash("sha256").update("pass:" + hash)
          .digest("hex"),
        createHash("sha256").update(hash + "pass")
          .digest("hex"),
        createHash("sha256").update("sha256:" + hash)
          .digest("hex"),
        createHash("sha256").update(hash + hash)
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join(" "))
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join("_"))
          .digest("hex"),
        createHash("sha256")
          .update(Buffer.from(hash, "hex")
            .toString("base64url")).digest("hex"),
        // B71-B: feature-bound, 0x-prefixed, doubled,
        // rotated-input, byte-reversed-input and
        // base64url-input hash-of-hash forms, and
        // md5 pairs with other suffixes, were
        // eligible cross-kind copies.
        ...FEATURES.flatMap((feature) => [
          createHash("sha256")
            .update(`${hash}:${feature}`)
            .digest("hex"),
          createHash("sha256")
            .update(`${feature}:${hash}`)
            .digest("hex"),
          createHash("sha256").update(hash + feature)
            .digest("hex"),
          createHash("sha256").update(feature + hash)
            .digest("hex"),
          ...PROMOTION_EVIDENCE_KINDS.map((kind) =>
            createHash("sha256")
              .update(`${kind}:${hash}:${feature}`)
              .digest("hex")),
        ]),
        createHash("sha256").update("0x" + hash)
          .digest("hex"),
        createHash("sha256").update(`${hash}:${hash}`)
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).reverse().join(""))
          .digest("hex"),
        ...Array.from({ length: 63 }, (_, i) =>
          createHash("sha256")
            .update(hash.slice(i + 1) +
              hash.slice(0, i + 1)).digest("hex")),
        createHash("md5").update(hash).digest("hex") +
          createHash("md5").update(hash + "2")
            .digest("hex"),
        createHash("md5").update(hash).digest("hex") +
          createHash("md5").update(hash + ":2")
            .digest("hex"),
        // B72-A: sha512/256, sha3-512/384, shake,
        // blake2 and HMAC hash-of-hash forms, and
        // feature:kind-bound copies, were eligible.
        createHash("sha512-256").update(hash)
          .digest("hex"),
        createHash("sha512-224").update(hash)
          .digest("hex") +
          createHash("sha512-224").update(hash)
            .digest("hex").slice(0, 8),
        createHash("sha3-512").update(hash)
          .digest("hex").slice(0, 64),
        createHash("sha3-384").update(hash)
          .digest("hex").slice(0, 64),
        createHash("sha3-224").update(hash)
          .digest("hex") +
          createHash("sha3-224").update(hash)
            .digest("hex").slice(0, 8),
        createHash("shake128", { outputLength: 32 })
          .update(hash).digest("hex"),
        createHash("shake256", { outputLength: 32 })
          .update(hash).digest("hex"),
        createHash("blake2b512").update(hash)
          .digest("hex").slice(0, 64),
        createHash("blake2s256").update(hash)
          .digest("hex"),
        ...PROMOTION_EVIDENCE_KINDS.flatMap((kind) => [
          createHmac("sha256", hash).update(kind)
            .digest("hex"),
          createHmac("sha256", kind).update(hash)
            .digest("hex"),
          createHmac("sha256", hash)
            .update(ENVIRONMENTS[kind]).digest("hex"),
          ...FEATURES.map((feature) =>
            createHash("sha256")
              .update(`${feature}:${kind}:${hash}`)
              .digest("hex")),
        ]),
        // B72-B: remaining feature/kind/hash orders,
        // hex-encoded, dot/slash-separated,
        // x-padded, JSON-quoted and whitespace-
        // padded hash-of-hash forms, and md5 pairs
        // with other suffixes, were eligible.
        ...FEATURES.flatMap((feature) =>
          PROMOTION_EVIDENCE_KINDS.flatMap((kind) => [
            createHash("sha256")
              .update(`${feature}:${kind}:${hash}`)
              .digest("hex"),
            createHash("sha256")
              .update(`${hash}:${feature}:${kind}`)
              .digest("hex"),
            createHash("sha256")
              .update(`${kind}:${feature}:${hash}`)
              .digest("hex"),
          ])),
        createHash("sha256")
          .update(Buffer.from(hash).toString("hex"))
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join("."))
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join("/"))
          .digest("hex"),
        createHash("sha256").update(hash + "x")
          .digest("hex"),
        createHash("sha256").update("x" + hash)
          .digest("hex"),
        createHash("sha256")
          .update(JSON.stringify(hash)).digest("hex"),
        createHash("sha256").update(hash + "\r\n")
          .digest("hex"),
        createHash("sha256").update(" " + hash)
          .digest("hex"),
        createHash("sha256").update(hash + " ")
          .digest("hex"),
        // B73-B: HMAC (commit/feature keyed),
        // sha1 pair, bracket/tab/comma separators
        // and pass:kind-bound hash-of-hash forms.
        createHmac("sha256", commit).update(hash)
          .digest("hex"),
        ...FEATURES.map((feature) =>
          createHmac("sha256", feature).update(hash)
            .digest("hex")),
        createHash("sha1").update(hash).digest("hex") +
          createHash("sha1").update(hash + "3")
            .digest("hex").slice(0, 24),
        createHash("sha256").update("[" + hash + "]")
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join("\t"))
          .digest("hex"),
        createHash("sha256")
          .update(hash.match(/../g).join(","))
          .digest("hex"),
        ...PROMOTION_EVIDENCE_KINDS.flatMap((kind) => [
          createHash("sha256")
            .update(`pass:${kind}:${hash}`)
            .digest("hex"),
          createHash("sha256")
            .update(`${kind}:pass:${hash}`)
            .digest("hex"),
        ]),
        // B74-B: semicolon/paren/angle/labelled
        // hash-of-hash forms.
        createHash("sha256").update(hash + ";")
          .digest("hex"),
        createHash("sha256").update("(" + hash + ")")
          .digest("hex"),
        createHash("sha256").update("<" + hash + ">")
          .digest("hex"),
        createHash("sha256")
          .update("artifact:" + hash).digest("hex"),
        createHash("sha256")
          .update("evidence:" + hash).digest("hex"),
        createHash("sha256")
          .update(hash + "-evidence").digest("hex"),
        createHash("ripemd160").update(hash)
          .digest("hex") +
          createHash("ripemd160").update(hash + "2")
            .digest("hex").slice(0, 24),
        ...["a", "b", "c", "d", "e", "f", "0", "1", "2", "3", ":1", "-1",
            "-2", ":a"]
          .map((suffix) => createHash("md5")
            .update(hash).digest("hex") +
            createHash("md5")
              .update(hash + suffix).digest("hex")),
        // B73-A: raw-byte other-algorithm, second
        // halves, HMAC variants, env/lowercase-
        // feature/separator-bound and ripemd160
        // hash-of-hash forms.
        createHash("sha512-256")
          .update(Buffer.from(hash, "hex")).digest("hex"),
        createHash("shake128", { outputLength: 32 })
          .update(Buffer.from(hash, "hex")).digest("hex"),
        createHash("shake256", { outputLength: 32 })
          .update(Buffer.from(hash, "hex")).digest("hex"),
        createHash("blake2s256")
          .update(Buffer.from(hash, "hex")).digest("hex"),
        createHash("sha3-512").update(hash)
          .digest("hex").slice(64),
        createHash("blake2b512").update(hash)
          .digest("hex").slice(64),
        createHmac("sha512", hash).update("provider")
          .digest("hex").slice(0, 64),
        ...PROMOTION_EVIDENCE_KINDS.flatMap((kind) => [
          createHmac("sha512", hash).update(kind)
            .digest("hex").slice(0, 64),
          createHmac("sha512", kind).update(hash)
            .digest("hex").slice(0, 64),
          createHmac("sha1", hash).update(kind)
            .digest("hex") +
            createHmac("sha1", hash).update(kind + "2")
              .digest("hex").slice(0, 24),
          createHmac("sha256", hash)
            .update(`${kind}:${ENVIRONMENTS[kind]}`)
            .digest("hex"),
          createHash("sha256")
            .update(`${ENVIRONMENTS[kind]}:${kind}:${hash}`)
            .digest("hex"),
          createHash("sha256")
            .update(`${kind}:${ENVIRONMENTS[kind]}:${hash}`)
            .digest("hex"),
          createHash("sha256").update(`${hash};${kind}`)
            .digest("hex"),
          createHash("sha256").update(`${kind};${hash}`)
            .digest("hex"),
          createHash("sha256").update(`${hash}\t${kind}`)
            .digest("hex"),
          createHash("sha256").update(`${kind}\t${hash}`)
            .digest("hex"),
        ]),
        createHmac("sha256", commit).update(hash)
          .digest("hex"),
        ...FEATURES.flatMap((feature) => [
          createHash("sha256")
            .update(`${feature.toLowerCase()}:${hash}`)
            .digest("hex"),
          createHash("sha256")
            .update(`${hash}:${feature.toLowerCase()}`)
            .digest("hex"),
        ]),
        createHash("ripemd160").update(hash)
          .digest("hex") +
          createHash("ripemd160").update(hash + "x")
            .digest("hex").slice(0, 24),
        // B74-A: HMAC-SHA384, sha256=/pipe/underscore
        // kind-bound, md5/sha1/ripemd pair suffixes.
        ...PROMOTION_EVIDENCE_KINDS.flatMap((kind) => [
          createHmac("sha384", hash).update(kind)
            .digest("hex").slice(0, 64),
          createHmac("sha384", kind).update(hash)
            .digest("hex").slice(0, 64),
          createHash("sha256")
            .update(`${kind}|${hash}`).digest("hex"),
          createHash("sha256")
            .update(`${hash}|${kind}`).digest("hex"),
          createHash("sha256")
            .update(`${kind}_${hash}`).digest("hex"),
          createHash("sha256")
            .update(`${hash}_${kind}`).digest("hex"),
        ]),
        createHash("sha256").update("sha256=" + hash)
          .digest("hex"),
        createHash("md5").update(hash).digest("hex") +
          createHash("md5").update(hash + "4")
            .digest("hex"),
        createHash("sha1").update(hash).digest("hex") +
          createHash("sha1").update(hash + "x2")
            .digest("hex").slice(0, 24),
        createHash("ripemd160").update(hash)
          .digest("hex") +
          createHash("ripemd160").update(hash + "1")
            .digest("hex").slice(0, 24),
        // B75-A: braced/bang/artifact=/query
        // hash-of-hash and md5/sha1/ripemd pair
        // suffix forms.
        createHash("sha256").update("{" + hash + "}")
          .digest("hex"),
        createHash("sha256").update(hash + "!")
          .digest("hex"),
        createHash("sha256")
          .update("artifact=" + hash).digest("hex"),
        ...PROMOTION_EVIDENCE_KINDS.map((kind) =>
          createHash("sha256")
            .update(hash + "?kind=" + kind)
            .digest("hex")),
        createHash("md5").update(hash).digest("hex") +
          createHash("md5").update(hash + "5")
            .digest("hex"),
        createHash("md5").update(hash).digest("hex") +
          createHash("md5").update(hash + "x3")
            .digest("hex"),
        createHash("sha1").update(hash).digest("hex") +
          createHash("sha1").update(hash + "2")
            .digest("hex").slice(0, 24),
        createHash("ripemd160").update(hash)
          .digest("hex") +
          createHash("ripemd160").update(hash + "3")
            .digest("hex").slice(0, 24),
        // B75-B: @/#/+ kind-bound and =-labelled
        // hash-of-hash forms were eligible copies.
        ...PROMOTION_EVIDENCE_KINDS.flatMap((kind) => [
          createHash("sha256")
            .update(`${kind}@${hash}`).digest("hex"),
          createHash("sha256")
            .update(`${hash}@${kind}`).digest("hex"),
          createHash("sha256")
            .update(`${kind}#${hash}`).digest("hex"),
          createHash("sha256")
            .update(`${hash}#${kind}`).digest("hex"),
          createHash("sha256")
            .update(`${hash}+${kind}`).digest("hex"),
          createHash("sha256")
            .update(`${kind}+${hash}`).digest("hex"),
        ]),
        createHash("sha256").update("artifact=" + hash)
          .digest("hex"),
        createHash("sha256").update("evidence=" + hash)
          .digest("hex"),
      ]);
      let selfDerived = null;
      const getSelfDerived = () =>
        (selfDerived ??= derivedFromHash(e.artifactSha256));
      const nearRotated = (form) => {
        if (nearDup(form)) return true;
        const doubled = form + form;
        let start = 0;
        for (let seg = 0; seg < 17; seg++) {
          const len = seg < 13 ? 4 : 3;
          const piece = e.artifactSha256
            .slice(start, start + len);
          for (let pos = doubled.indexOf(piece);
              pos !== -1 && pos < start + 64;
              pos = doubled.indexOf(piece, pos + 1)) {
            const off = pos - start;
            if (off <= 0) continue;
            let diff = 0;
            for (let i = 0; i < 64; i++)
              if (form[(i + off) % 64] !==
                  e.artifactSha256[i] && ++diff > 16)
                break;
            if (diff <= 16) return true;
          }
          start += len;
        }
        return false;
      };
      const copiedFrom = (other, use) => {
        if (use?.derivedFrom?.has(e.artifactSha256) ||
            getSelfDerived().has(other))
          return true;
        // B70-B: a derived-from-other hash tweaked in
        // a few positions is the same copy.
        const nearOf = (set, target) => set &&
          [...set].some((d) => {
            let diff = 0;
            for (let i = 0; i < 64; i++)
              if (d[i] !== target[i] && ++diff > 8)
                return false;
            return true;
          });
        if (nearOf(use?.derivedFrom, e.artifactSha256) ||
            nearOf(getSelfDerived(), other))
          return true;
        // B70-B: a pure permutation of the other hash
        // (identical symbol counts, e.g. transpose or
        // even/odd split), constant byte arithmetic
        // (every byte +k) and xor-with-neighbour are
        // derivable transforms, not independent
        // evidence. Genuine distinct hashes share
        // neither counts nor a constant byte delta.
        const counts = (h) => {
          const c = new Array(16).fill(0);
          for (const ch of h) c[parseInt(ch, 16)]++;
          return c.join(",");
        };
        if (counts(other) === counts(e.artifactSha256))
          return true;
        const ob = Buffer.from(other, "hex");
        const mb = Buffer.from(e.artifactSha256, "hex");
        const delta = (mb[0] - ob[0] + 256) % 256;
        if (delta !== 0 && mb.every(
            (b, i) => (b - ob[i] + 256) % 256 === delta))
          return true;
        // B72-A: constant byte xor is the same
        // derivable transform as constant byte add.
        const xorDelta = mb[0] ^ ob[0];
        if (xorDelta !== 0 && mb.every(
            (b, i) => (b ^ ob[i]) === xorDelta))
          return true;
        if (mb.every((b, i) =>
            b === (ob[i] ^ ob[(i + 1) % 32])) ||
            mb.every((b, i) =>
              b === (ob[i] ^ ob[(i + 31) % 32])))
          return true;
        // Substitution coverage: positions explained by
        // one consistent other->mine nibble mapping.
        const mapping = new Map();
        for (let i = 0; i < 64; i++) {
          const counts = mapping.get(other[i]) ?? new Map();
          counts.set(e.artifactSha256[i],
            (counts.get(e.artifactSha256[i]) ?? 0) + 1);
          mapping.set(other[i], counts);
        }
        let coverage = 0;
        for (const counts of mapping.values())
          coverage += Math.max(...counts.values());
        if (coverage >= 48) return true;
        const complement = other.split("").map((c) =>
          (15 - parseInt(c, 16)).toString(16)).join("");
        // B70-A: even/odd interleave, nibble bit-reverse
        // and byte +/-1 transforms, and kind-prefixed/
        // suffixed hashes of the other hash, were
        // eligible cross-kind copies.
        const ev = other.split("")
          .filter((_, i) => i % 2 === 0).join("");
        const od = other.split("")
          .filter((_, i) => i % 2 === 1).join("");
        const bitRevNibble = other.split("").map((c) =>
          parseInt(parseInt(c, 16).toString(2)
            .padStart(4, "0").split("").reverse()
            .join(""), 2).toString(16)).join("");
        const byteShift = (d) =>
          Buffer.from(other, "hex")
            .map((b) => (b + d) % 256).toString("hex");
        const kindHash = (s) => createHash("sha256")
          .update(s).digest("hex");
        if ([kindHash(e.kind + other),
            kindHash(other + e.kind),
            kindHash(use.kind + other),
            kindHash(other + use.kind)]
            .includes(e.artifactSha256))
          return true;
        // B70-B: bit-reversed bytes join the rotated
        // transform forms.
        const bitRevByte = Buffer.from(other, "hex")
          .map((b) => parseInt(b.toString(2)
            .padStart(8, "0").split("").reverse()
            .join(""), 2)).toString("hex");
        // B71-A: position arithmetic on the other hash
        // (byte/nibble +/- index, byte xor index) was
        // an eligible cross-kind copy.
        const byteIndex = (f) => Buffer.from(other, "hex")
          .map((b, i) => f(b, i) % 256).toString("hex");
        const nibbleIndex = other.split("").map((c, i) =>
          ((parseInt(c, 16) + i) % 16).toString(16))
          .join("");
        // B72-A: byte rotate/multiply, nibble xor
        // index and byte +/-2*index transforms.
        const rol = (n) => Buffer.from(other, "hex")
          .map((b) => ((b << n) | (b >> (8 - n))) & 255)
          .toString("hex");
        const nibbleXorIndex = other.split("")
          .map((c, i) =>
            (parseInt(c, 16) ^ (i % 16)).toString(16))
          .join("");
        // B72-B: per-byte rotate and full 256-bit
        // reversal of the other hash were eligible
        // cross-kind copies.
        const rolByte = (r) =>
          Buffer.from(other, "hex")
            .map((b) => ((b << r) | (b >> (8 - r)))
              & 255).toString("hex");
        const revBits = Buffer.from(
          [...Buffer.from(other, "hex")]
            .map((b) => b.toString(2).padStart(8, "0"))
            .join("").split("").reverse().join("")
            .match(/.{8}/g)
            .map((x) => parseInt(x, 2)))
          .toString("hex");
        return [other, [...other].reverse().join(""),
          other.match(/../g).reverse().join(""),
          other.replace(/(.)(.)/g, "$2$1"), complement,
          ev + od, od + ev, bitRevNibble, bitRevByte,
          byteShift(1), byteShift(255),
          byteIndex((b, i) => b + i),
          byteIndex((b, i) => b - i + 256),
          byteIndex((b, i) => b ^ i), nibbleIndex,
          rol(1), rol(2), rol(3), rol(5), rol(6), rol(7),
          byteIndex((b) => (b * 2) % 256),
          byteIndex((b, i) => b + 2 * i),
          byteIndex((b, i) => b - 2 * i + 512),
          nibbleXorIndex,
          ...[1, 2, 3, 4, 5, 6, 7].map(rolByte),
          // B73-A: byte multiply/negate/gray,
          // +/-3*index, xor-3*index, nibble-index
          // variants and rotate-by-index transforms.
          byteIndex((b) => (b * 3) % 256),
          byteIndex((b) => (b * 5) % 256),
          byteIndex((b) => (b * 7) % 256),
          byteIndex((b) => (256 - b) % 256),
          byteIndex((b) => b ^ (b >> 1)),
          byteIndex((b, i) => b + 3 * i),
          byteIndex((b, i) => b - 3 * i + 768),
          byteIndex((b, i) => b ^ ((3 * i) & 255)),
          other.split("").map((c, i) =>
            ((((parseInt(c, 16) - i) % 16) + 16) % 16)
              .toString(16)).join(""),
          other.split("").map((c, i) =>
            (parseInt(c, 16) ^ ((i + 1) % 16))
              .toString(16)).join(""),
          Buffer.from(other, "hex").map((b, i) => {
            const n = (i % 7) + 1;
            return ((b << n) | (b >> (8 - n))) & 255;
          }).toString("hex"),
          // B73-B: byte multiply, index+1 arithmetic
          // and add-with-neighbour transforms.
          byteIndex((b) => (b * 3) % 256),
          byteIndex((b) => (b * 5) % 256),
          byteIndex((b, i) => b ^ (i + 1)),
          // B74-A: byte multiply 9/11, square-index,
          // nibble+2i, neighbour sub/and/or and
          // rotate-right-by-index transforms.
          byteIndex((b) => (b * 9) % 256),
          byteIndex((b) => (b * 11) % 256),
          byteIndex((b, i) => b + i * i),
          byteIndex((b, i) => b ^ ((i * i) & 255)),
          other.split("").map((c, i) =>
            ((parseInt(c, 16) + 2 * i) % 16)
              .toString(16)).join(""),
          Buffer.from(other, "hex").map((b, i, arr) =>
            (b - arr[(i + 1) % 32] + 256) % 256)
            .toString("hex"),
          Buffer.from(other, "hex").map((b, i, arr) =>
            b & arr[(i + 1) % 32]).toString("hex"),
          Buffer.from(other, "hex").map((b, i, arr) =>
            b | arr[(i + 1) % 32]).toString("hex"),
          Buffer.from(other, "hex").map((b, i) => {
            const n = (i % 7) + 1;
            return ((b >> n) | (b << (8 - n))) & 255;
          }).toString("hex"),
          byteIndex((b, i) => b + i + 1),
          Buffer.from(other, "hex")
            .map((b, i, arr) =>
              (b + arr[(i + 1) % 32]) % 256)
            .toString("hex"),
          // B74-B: byte x9/x11 and square-index
          // transforms.
          byteIndex((b) => (b * 9) % 256),
          byteIndex((b) => (b * 11) % 256),
          byteIndex((b, i) => b + i * i),
          byteIndex((b, i) => b ^ ((i * i) & 255)),
          // B75-A: byte x13/x15/x17, xor-7i, +/-4i,
          // nibble+3i and neighbour-sub-prev forms.
          byteIndex((b) => (b * 13) % 256),
          byteIndex((b) => (b * 15) % 256),
          byteIndex((b) => (b * 17) % 256),
          byteIndex((b, i) => b ^ ((7 * i) & 255)),
          byteIndex((b, i) => b + 4 * i),
          byteIndex((b, i) => b - 4 * i + 1024),
          other.split("").map((c, i) =>
            ((parseInt(c, 16) + 3 * i) % 16)
              .toString(16)).join(""),
          Buffer.from(other, "hex").map((b, i, arr) =>
            (b - arr[(i + 31) % 32] + 256) % 256)
            .toString("hex"),
          // B75-B: byte x13/x15/x17, +4i/cube-index,
          // nibble-2i/xor-2i and neighbour avg/min/
          // max/mul transforms were eligible copies.
          byteIndex((b) => (b * 13) % 256),
          byteIndex((b) => (b * 15) % 256),
          byteIndex((b) => (b * 17) % 256),
          byteIndex((b, i) => b + 4 * i),
          byteIndex((b, i) => b + i * i * i),
          byteIndex((b, i) => b ^ ((i * i * i) & 255)),
          other.split("").map((c, i) =>
            ((((parseInt(c, 16) - 2 * i) % 16) + 16)
              % 16).toString(16)).join(""),
          other.split("").map((c, i) =>
            (parseInt(c, 16) ^ ((2 * i) % 16))
              .toString(16)).join(""),
          Buffer.from(other, "hex").map((b, i, arr) =>
            Math.floor((b + arr[(i + 1) % 32]) / 2))
            .toString("hex"),
          Buffer.from(other, "hex").map((b, i, arr) =>
            Math.min(b, arr[(i + 1) % 32]))
            .toString("hex"),
          Buffer.from(other, "hex").map((b, i, arr) =>
            Math.max(b, arr[(i + 1) % 32]))
            .toString("hex"),
          Buffer.from(other, "hex").map((b, i, arr) =>
            (b * arr[(i + 1) % 32]) % 256)
            .toString("hex"),
          revBits]
          .some(nearRotated);
      };
      const self = artifactUse.get(e.artifactSha256);
      const cacheKey = `${e.artifactSha256}:${e.kind}`;
      const conflicts = [];
      if (reuseCache.get(cacheKey) ||
          pairForms.has(e.artifactSha256)) {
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
              copiedFrom(otherHash, use)) {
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
            derivedFrom: getSelfDerived(),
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
