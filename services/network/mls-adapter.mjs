// B37-C MLS group lifecycle adapter boundary (fail-closed).
//
// This module implements NO cryptography and invents none. It is the
// seam where a reviewed MLS library (OpenMLS primary candidate, see
// docs/ADDA_MLS_CONTRACT.md) is injected by the integrator/client.
// Until such a library is supplied AND the b37_mls_adapter gate is
// explicitly enabled, every operation fails closed `unavailable`.
// There is deliberately NO plaintext/base64 fallback path: a library
// error, a malformed library result, or a missing library can never
// degrade into sending unencrypted content.
//
// The adapter pins the lifecycle contract around the library:
// - ciphersuite is the RFC 9420 MTI suite 0x0001 only (matches
//   mls.mjs key-package pinning);
// - epochs advance by exactly one per commit; a library result that
//   skips/repeats an epoch is rejected and local state is unchanged;
// - add commits must return exactly one Welcome per added device and
//   no Welcomes for anyone else; remove/update commits return none;
// - roster is tracked as a device-id set and hashed with the same
//   rosterHash() the coordination service uses, so divergence between
//   adapter and server coordination state is detectable;
// - inputs/outputs are opaque base64url blobs only. Any field that
//   looks like plaintext/key material (plaintext, privateKey, ...)
//   is refused at the boundary in either direction;
// - a failed remove leaves the group suspended (sends refused) until
//   a remove commit succeeds, mirroring mls.mjs rekey suspension.
import { NetworkFailure } from "./delivery.mjs";
import { rosterHash } from "./mls.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const blobOk = (v) => typeof v === "string" && v.length >= 1 &&
  v.length <= 262144 && /^[A-Za-z0-9_-]+$/.test(v);
// B68-C: coordinated blobs (commit/welcome/key package)
// cap at 65536 in mls.mjs blobOk; the adapter's 262144
// cap let it advance library state on a commit/welcome
// coordination can never store, forking the two. Those
// blobs use the coordination cap here; ciphertext keeps
// the larger cap (65536 plaintext + library overhead is
// not a coordinated blob).
// B73-C: base32 echo form for the encrypt/decrypt
// merely-encoded checks below.
const base32Of = (x) => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0, out = "";
  for (const b of Buffer.from(x)) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) {
      out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
    }
  }
  if (bits) out += A[(val << (5 - bits)) & 31];
  return out;
};
// B74-C: rot13/atbash echo forms for the
// encrypt/decrypt merely-encoded checks below.
const rot13Of = (x) => x.replace(/[a-z]/gi, (c) => {
  const b = c <= "Z" ? 65 : 97;
  return String.fromCharCode(
    b + (c.charCodeAt(0) - b + 13) % 26);
});
const atbashOf = (x) => x.replace(/[a-z]/gi, (c) =>
  String.fromCharCode(
    (c <= "Z" ? 155 : 219) - c.charCodeAt(0)));
// B75-C: base32hex / any-Caesar / double-encoding /
// UTF-16LE / quoted / spaced / labelled echo forms for
// the encrypt/decrypt merely-encoded checks below.
const base32HexOf = (x) => {
  const A = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
  let bits = 0, val = 0, out = "";
  for (const b of Buffer.from(x)) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) {
      out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
    }
  }
  if (bits) out += A[(val << (5 - bits)) & 31];
  return out;
};
const caesarOf = (x, n) => x.replace(/[a-z]/gi, (c) => {
  const b = c <= "Z" ? 65 : 97;
  return String.fromCharCode(
    b + (c.charCodeAt(0) - b + n) % 26);
});
const encodedEchoForms = (x) => {
  const bytes = Buffer.from(x);
  return [base32HexOf(x), base32HexOf(x).toLowerCase(),
    ...Array.from({ length: 25 }, (_, i) =>
      caesarOf(x, i + 1)),
    Buffer.from(bytes.toString("base64url"))
      .toString("hex"),
    Buffer.from(bytes.toString("hex"))
      .toString("base64url"),
    Buffer.from(x, "utf16le").toString("hex"),
    Buffer.from(x, "utf16le").toString("base64url"),
    JSON.stringify(x), [...x].join(" "),
    "plaintext:" + x, "ciphertext:" + x];
};
// B75-C: a single-byte-XOR encoding (base64url or hex)
// of the source is merely encoded, not ciphertext /
// plaintext. Judged by decoding, so no key is assumed.
const isXorEcho = (value, source) => {
  try {
    const plain = Buffer.from(source);
    const decoded = /^[A-Za-z0-9_-]+={0,2}$/.test(value)
      ? Buffer.from(value, "base64url")
      : /^[0-9a-fA-F]+$/.test(value) &&
          value.length % 2 === 0
        ? Buffer.from(value, "hex") : null;
    if (!decoded || decoded.length !== plain.length ||
        plain.length === 0) return false;
    const key = decoded[0] ^ plain[0];
    return key !== 0 && decoded.every(
      (b, i) => (b ^ plain[i]) === key);
  } catch { return false; }
};
// B75-C: a commit/Welcome that is merely an encoding
// of the room/device id is not a fresh commit/Welcome.
const idEchoForms = (id) => new Set([id,
  [...id].reverse().join(""),
  Buffer.from(id).toString("base64"),
  Buffer.from(id).toString("base64").replace(/=+$/, ""),
  Buffer.from(id).toString("base64url"),
  Buffer.from(id).toString("hex"),
  Buffer.from(id).toString("hex").toUpperCase(),
  base32Of(id), base32Of(id).toLowerCase(),
  base32HexOf(id), base32HexOf(id).toLowerCase(),
  rot13Of(id), atbashOf(id),
  ...encodedEchoForms(id)]);
const coordinatedBlobOk = (v) => typeof v === "string" &&
  v.length >= 1 && v.length <= 65536 &&
  /^[A-Za-z0-9_-]+$/.test(v);
const FORBIDDEN_KEYS = ["plaintext", "plainText", "privateKey",
  "secretKey", "groupSecret", "exporterSecret", "keyMaterial"];
// B66-A: B65-C refused the exact names above, but case,
// separator and suffix variants of the same fields
// (PrivateKey, private_key, PLAIN_TEXT, exporter_secret,
// keyMaterial2, secret, sharedSecret) were accepted and
// silently ignored. Judge every own/inherited key name
// normalized (lowercase, non-alphanumerics and trailing
// digits stripped) against the forbidden set. Only the
// exact "plaintext" key may be allowed (encrypt input /
// decrypt output); an alias of it stays forbidden.
// Unreadable key enumeration is forbidden (fail closed),
// never a raw throw out of the boundary.
const FORBIDDEN_NORMALIZED = new Set([
  "plaintext", "privatekey", "secretkey", "groupsecret",
  "exportersecret", "keymaterial", "secret",
  "sharedsecret", "signingkey", "password", "token",
  "accesstoken", "refreshtoken", "identitykey",
  "sessionkey", "chainkey", "rootkey", "epochsecret",
  "senderkey",
  // B67-C: plural and sibling variants of the same fields
  // (privateKeys, apiKey, encryptionKey, keyPair,
  // credentials, seedPhrase, ...) crossed the boundary.
  "plaintexts", "privatekeys", "secretkeys", "groupsecrets",
  "exportersecrets", "keymaterials", "secrets",
  "sharedsecrets", "signingkeys", "passwords", "tokens",
  "accesstokens", "refreshtokens", "identitykeys",
  "sessionkeys", "chainkeys", "rootkeys", "epochsecrets",
  "senderkeys", "apikey", "apikeys", "encryptionkey",
  "encryptionkeys", "decryptionkey", "decryptionkeys",
  "masterkey", "masterkeys", "keypair", "keypairs",
  "credential", "credentials", "seedphrase", "mnemonic",
  // B71-C: bare key/salt/HPKE schedule names.
  "key", "keys", "keybytes", "keyhex", "salt", "prk",
  "ikm", "okm", "shared", "derived", "membershiptag",
  "confirmationtag",
  // B72-C: remaining whole-name key fields.
  "iv", "nonce", "entropy", "pkey",
  // B73-C: key-encryption/data-encryption/
  // content-encryption key abbreviations.
  "kek", "dek", "cek",
]);
const normalizeKey = (k) => typeof k === "string"
  ? k.toLowerCase().replace(/[^a-z0-9]/g, "")
      .replace(/[0-9]+$/, "")
  : typeof k === "symbol"
    ? normalizeKey(k.description ?? "") : "";
// B67-A: compound names embedding a plaintext/key-
// material stem (myPrivateKey, plainTextBytes,
// initSecret, authToken, seedPhrase) and symbol keys
// describing one were accepted and silently ignored;
// the whole-name set above missed them. No legitimate
// adapter arg/result/entry field embeds these stems.
const FORBIDDEN_STEMS = ["plaintext", "privatekey",
  "secret", "keymaterial", "password", "accesstoken",
  "refreshtoken", "authtoken", "bearertoken",
  "credential", "seedphrase", "exporter",
  // B68-A/C: compounds embedding the remaining key
  // stems (mySigningKey, apiKeyValue, mnemonicPhrase,
  // sessionKeyBytes, keyPairHex) and bare
  // seed/private/passphrase crossed; the whole-name
  // set only judged exact names. No legitimate field
  // embeds these (keyPackages embeds none).
  "signingkey", "sessionkey", "chainkey", "rootkey",
  "identitykey", "senderkey", "encryptionkey",
  "decryptionkey", "masterkey", "apikey", "keypair",
  "mnemonic", "passphrase", "epochkey", "derivedkey",
  "senderdatakey", "accesskey", "authkey", "private",
  "seed",
  // B69-C: compounds embedding the remaining MLS key
  // stems (mySenderDataKey, signatureKeyBytes,
  // messageKeyHex, preSharedKey, pskValue, groupKey)
  // crossed in library results; senderdatakey was an
  // exact-compound only. No legitimate field embeds
  // these (keyPackages embeds none).
  "signaturekey", "messagekey", "ratchetkey",
  "membershipkey", "confirmationkey", "presharedkey",
  "psk", "groupkey", "sharedkey", "initkey", "leafkey",
  "nodekey",
  // B70-C: remaining key compounds (kem/dh/aead/mac/
  // cipher/symmetric/commit/welcome/application/
  // handshake/traffic/wrapping/transport/hpke key).
  "kemkey", "dhkey", "aeadkey", "mackey", "cipherkey",
  "symmetrickey", "commitkey", "welcomekey",
  "applicationkey", "handshakekey", "traffickey",
  "wrappingkey", "transportkey", "hpke",
  // B71-C: remaining key compounds / schedule stems
  // (bare "key" is whole-name only: keyPackages is a
  // legitimate field and must not embed-match).
  "rawkey", "noncekey", "ivkey", "x25519", "ed25519",
  "hkdf", "keyschedule", "salt", "membershiptag",
  "confirmationtag",
  // B72-C: remaining key-material stems (privkey,
  // keying material, entropy/nonce, binder/finished/
  // decrypt/encrypt/sign/sealing/wrap/kdf keys).
  "privkey", "keyingmaterial", "keying", "entropy",
  "nonce", "binderkey", "finishedkey", "decryptkey",
  "encryptkey", "signkey", "sealingkey", "sealkey",
  "wrapkey", "unwrapkey", "kdfkey", "prfkey", "ecdsa",
  "ed448", "x448",
  // B73-C: key-share/pre-shared/IV/binder/finished/
  // randomness/TreeKEM/tag/key-exchange stems.
  "keyshare", "sharekey", "preshared",
  "initializationvector", "binder", "finished",
  "randomness", "drbg", "csprng", "treekem",
  "ratchettree", "authtag", "mactag", "keyexchange",
  "dhshare", "kemshare"];
const FORBIDDEN_COMPOUNDS = new Set(["epochkey",
  "encryptionkey", "decryptionkey", "masterkey",
  "apikey", "senderdatakey", "derivedkey"]);
const isForbiddenName = (k) => {
  const n = normalizeKey(k);
  return FORBIDDEN_NORMALIZED.has(n) ||
    FORBIDDEN_COMPOUNDS.has(n) ||
    FORBIDDEN_STEMS.some((stem) => n.includes(stem));
};
const hasForbiddenKey = (obj, allowPlaintext = false,
    allowKeys = []) => {
  // B68-A: only top-level names were judged, so key
  // material nested in a meta object/list
  // ({meta:{privateKey}}, [{privateKey}]) crossed the
  // boundary silently on args, entries and results.
  // Recurse bounded (depth 6, cycle = forbidden) over
  // own data properties; the exact-plaintext allowance
  // applies only at the top level. B69-C: an accessor
  // field was forbidden outright, breaking the B46-C
  // snapshot-once contract (flipping roomId/epoch
  // getters must be read exactly once and the snapshot
  // judged). An accessor is judged by name here; its
  // value crosses only if the caller's spread snapshot
  // materializes it (exactly once), and every spread
  // site re-checks the snapshot, so a getter returning
  // nested key material is still refused. An uninvoked
  // nested getter's value never crosses the boundary.
  const seen = new Set();
  const walk = (value, depth, top) => {
    // B72-C: key material on a function property
    // (library method carrying privkey/entropy) was
    // never judged; functions are walked like objects
    // (their intrinsic length/name/prototype are not
    // recursed, avoiding the constructor cycle).
    if (!value || (typeof value !== "object" &&
        typeof value !== "function")) return false;
    if (depth > 6 || seen.has(value)) return true;
    seen.add(value);
    for (let o = value; o && o !== Object.prototype;
        o = Object.getPrototypeOf(o)) {
      for (const k of Reflect.ownKeys(o)) {
        if (top && allowPlaintext && k === "plaintext")
          continue;
        // B83-C: exact-name exemptions only, and only
        // where the caller passes them (the key-package
        // credentialThumbprint binding field embeds the
        // forbidden "credential" stem; variant names
        // stay forbidden, and exact-shape checks still
        // refuse the field anywhere it is not allowed).
        if (allowKeys.includes(k)) continue;
        if (isForbiddenName(k)) return true;
      }
      if (Array.isArray(o)) break;
    }
    for (const k of Reflect.ownKeys(value)) {
      if (k === "length" && Array.isArray(value)) continue;
      if (typeof value === "function" &&
          ["length", "name", "prototype"].includes(k))
        continue;
      const desc = Object.getOwnPropertyDescriptor(value, k);
      if (!desc) return true;
      if (!("value" in desc)) continue; // accessor: see above
      if (walk(desc.value, depth + 1, false)) return true;
    }
    return false;
  };
  try { return walk(obj, 0, true); }
  catch { return true; }
};
const noForbidden = (obj, allowPlaintext = false,
    allowKeys = []) =>
  Boolean(obj) && typeof obj === "object" &&
  !Array.isArray(obj) &&
  !hasForbiddenKey(obj, allowPlaintext, allowKeys);
// B69-C: op args and key-package/welcome entries
// silently ignored extra fields (enumerable,
// non-enumerable, symbol or inherited: epoch/ciphersuite
// overrides a caller believed applied, entry admin
// flags), unlike the exact-shape mls.mjs ops. Every key
// in the prototype chain (short of Object.prototype)
// must be an allowed key; key enumeration never invokes
// a getter, and the spread copy is re-checked so a
// Proxy cannot flip its key set between check and copy.
const exactShape = (obj, allowed) => {
  try {
    if (!obj || typeof obj !== "object" || Array.isArray(obj))
      return false;
    for (let o = obj; o && o !== Object.prototype;
        o = Object.getPrototypeOf(o))
      if (!Reflect.ownKeys(o).every(
          (k) => allowed.includes(k)))
        return false;
    return true;
  } catch { return false; }
};
// B65-C: caller/library lists were spread-copied, so a custom
// Symbol.iterator was invoked and judged instead of the
// elements (a length-0 list yielded members/Welcomes/roster
// that were never elements; an endless iterator hung the op),
// mirroring B64-C promotion evidence. Bounded snapshot:
// length read exactly once and capped, entries captured by
// index reads only, the iterator is never invoked. Returns
// null for a shapeless/over-cap/unreadable array; a non-array
// passes through so the existing pinned refusal decides.
const boundedList = (v, max) => {
  try {
    if (!Array.isArray(v)) return v;
    const len = v.length;
    if (!Number.isSafeInteger(len) || len < 0 || len > max)
      return null;
    // B73-C: benign extra properties on a caller/
    // library list (welcomes.admin, roster.admin)
    // were silently ignored; a list is indices +
    // length only, on the list and any custom
    // prototype (exact-shape parity). A custom
    // Symbol.iterator stays allowed-and-ignored
    // (B65-C pinned: elements rule, iterator never
    // invoked by the index snapshot below).
    for (let o = v; o && o !== Array.prototype &&
        o !== Object.prototype; o = Object.getPrototypeOf(o))
      if (!Reflect.ownKeys(o).every((k) => k === "length" ||
          k === Symbol.iterator ||
          (typeof k === "string" &&
            /^(0|[1-9]\d*)$/.test(k) && Number(k) < len)))
        return null;
    const out = [];
    for (let i = 0; i < len; i++) out.push(v[i]);
    return out;
  } catch { return null; }
};

// B72-C: Object.prototype pollution must not supply
// wiring values the caller never set (exact-shape
// checks stop at Object.prototype, plain reads
// inherited the polluted fields). Values inherited
// from a caller's own prototype still count (REV-13);
// only the polluted root prototype is ignored. The
// value is read exactly once.
// B74-C: a library method carrying properties on its
// prototype (benign or key-material) minted a ready
// adapter: intrinsic-keys checked only the function
// itself and the forbidden-key walk skips the
// prototype. Only an empty (constructor-only)
// prototype is exact shape.
const exactMethod = (fn) => {
  try {
    if (typeof fn !== "function" ||
        !Reflect.ownKeys(fn).every((k) =>
          ["length", "name", "prototype"].includes(k)))
      return false;
    const pd = Object.getOwnPropertyDescriptor(fn,
      "prototype");
    // B75-C: a constructor-less replacement prototype
    // is not the constructor-only shape either.
    return !pd || ("value" in pd && pd.value &&
      typeof pd.value === "object" &&
      Reflect.ownKeys(pd.value).length === 1 &&
      pd.value.constructor === fn);
  } catch { return false; }
};
const ownValue = (obj, key) => {
  for (let o = obj; o && o !== Object.prototype;
      o = Object.getPrototypeOf(o))
    if (Object.prototype.hasOwnProperty.call(o, key))
      return obj[key];
  return undefined;
};
export const MLS_CIPHERSUITE_MTI = 1;
const LIBRARY_METHODS = ["createGroup", "addMembers", "removeMembers",
  "update", "processWelcome", "encrypt", "decrypt"];

// library: injected reviewed MLS implementation exposing
//   { name, version, ciphersuite: 1, createGroup, addMembers,
//     removeMembers, update, processWelcome, encrypt, decrypt }
// All methods may be async. Blobs in/out are base64url strings.
// enabled: must be exactly true (integrator passes
//   featureFlags().enabled("b37_mls_adapter")); anything else keeps
//   the adapter closed even if a library object is present.
export function mlsGroupLifecycle(options = {}) {
  // B46-C: validate-then-bind re-read every library field, so a
  // getter could validate the reviewed method and bind a swapped
  // one, status() re-read name/version (spoofable reviewed
  // identity), and a throwing options/library getter crashed
  // construction (mediaGrants B44-A parity). Snapshot each field
  // exactly once; unreadable wiring is a disabled adapter. Flag
  // off never touches the library getters.
  let lib = null, libraryIdentity = null;
  try {
    // B59-C: array options/library carrying enabled+methods
    // minted a ready adapter (media-grants B58-C parity);
    // arrays are shapeless wiring, adapter stays disabled.
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    // B70-C: extra/inherited wiring fields were silently
    // ignored, and a library carrying key-material
    // fields minted a ready adapter with a caller-
    // asserted identity. Exact options shape; a library
    // with any forbidden field name stays disabled
    // (accessors judged by name, never invoked here).
    if (!exactShape(options, ["enabled", "library"]))
      throw new Error("options");
    const enabled = ownValue(options, "enabled"),
      library = ownValue(options, "library");
    if (enabled === true && library &&
        typeof library === "object" && !Array.isArray(library)) {
      if (hasForbiddenKey(library))
        throw new Error("library");
      // B71-C: benign/inherited/symbol extra library
      // fields minted a ready adapter (B70-C residual).
      // Exact library shape: identity + the 7 methods.
      if (!exactShape(library, ["name", "version",
          "ciphersuite", ...LIBRARY_METHODS]))
        throw new Error("library");
      const name = ownValue(library, "name"),
        version = ownValue(library, "version"),
        ciphersuite = ownValue(library, "ciphersuite");
      const methods = Object.fromEntries(
        LIBRARY_METHODS.map((m) => [m, ownValue(library, m)]));
      // B66-C: control-char/newline/edge-space identity
      // strings minted a spoofable status() identity.
      if (typeof name === "string" && name.length >= 1 &&
          name.length <= 64 &&
          /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(name) &&
          typeof version === "string" && version.length >= 1 &&
          version.length <= 64 &&
          /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(version) &&
          ciphersuite === MLS_CIPHERSUITE_MTI &&
          // B74-C: an identity name/version that is
          // itself a key-material field name is not a
          // reviewed-library identity for status().
          !isForbiddenName(name) &&
          !isForbiddenName(version) &&
          // B83-C: no reviewed MLS library is integrated
          // yet (a05 OFF), so an identity claiming to be
          // OpenMLS/mls-rs or audited/reviewed/certified
          // is necessarily a caller-asserted spoof in
          // status(). The integrator allowlists the real
          // library identity when one is reviewed in.
          ![name, version].some((v) =>
            ["openmls", "mlsrs", "audited", "reviewed",
              "certified"].some((stem) => v.toLowerCase()
              .replace(/[^a-z0-9]/g, "").includes(stem))) &&
          LIBRARY_METHODS.every(
            (m) => exactMethod(methods[m]))) {
        // B51-C: intrinsic bind (b37-integrator parity): the
        // library method's own bind must not substitute a
        // different function than the validated one.
        lib = Object.fromEntries(LIBRARY_METHODS.map(
          (m) => [m, Function.prototype.bind.call(
            methods[m], library)]));
        libraryIdentity = { name, version,
          ciphersuite: MLS_CIPHERSUITE_MTI };
      }
    }
  } catch { lib = null; libraryIdentity = null; }
  const ready = lib !== null;
  const groups = new Map(); // roomId -> {epoch, roster:Set, suspended}
  // B70-C: groups were count-unbounded across rooms
  // (in-memory state grew without limit). Cap 1024;
  // in-flight creates reserve a slot so concurrent
  // creates in different rooms cannot overshoot while
  // awaiting the library. Existing groups unaffected.
  const MAX_GROUPS = 1024;
  let reservedGroups = 0;
  const reserveGroup = () => {
    check(groups.size + reservedGroups < MAX_GROUPS,
      "unavailable");
    reservedGroups++;
    return () => { reservedGroups--; };
  };
  // B38-C adversarial: mutating ops checked state, awaited the
  // library, then applied -- concurrent creates both passed the
  // existence check (second overwrote the first roster) and
  // concurrent commits both committed in the library at the
  // same epoch (adapter rejected the second, forking library
  // vs adapter state). Serialize every op per room.
  const queues = new Map(); // roomId -> tail promise
  // B71-C: pending ops were count-unbounded per room
  // and across rooms (a hung library plus a concurrent
  // flood grew pending promises without limit, unlike
  // the B70-C group cap). Cap pending per room and in
  // total; excess refuses unavailable before queueing.
  // Policy bounds for the integrator to confirm/raise.
  const MAX_PENDING_PER_ROOM = 64;
  const MAX_PENDING_TOTAL = 1024;
  const pendingByRoom = new Map();
  let pendingTotal = 0;
  const enqueue = (roomId, fn) => {
    check((pendingByRoom.get(roomId) ?? 0) <
      MAX_PENDING_PER_ROOM &&
      pendingTotal < MAX_PENDING_TOTAL, "unavailable");
    pendingByRoom.set(roomId,
      (pendingByRoom.get(roomId) ?? 0) + 1);
    pendingTotal++;
    const tail = queues.get(roomId) ?? Promise.resolve();
    const run = tail.then(fn, fn);
    const settled = run.catch(() => {});
    queues.set(roomId, settled);
    // B49-C: settled queue tails were retained per room
    // forever (unbounded map growth across rooms). Reclaim
    // only if no newer op has replaced this tail.
    settled.then(() => {
      if (queues.get(roomId) === settled) queues.delete(roomId);
      const left = (pendingByRoom.get(roomId) ?? 1) - 1;
      if (left <= 0) pendingByRoom.delete(roomId);
      else pendingByRoom.set(roomId, left);
      pendingTotal--;
    });
    return run;
  };

  const requireReady = () => check(ready, "unavailable");
  const groupOf = (roomId) => {
    check(uuidOk(roomId));
    const g = groups.get(roomId);
    check(g, "unavailable");
    return g;
  };
  // A library throw is `unavailable`, never a fallback. The original
  // error is not echoed (it may embed blob/key material).
  const call = async (method, arg, { allowPlaintext = false } = {}) => {
    let out;
    try { out = await lib[method](arg); }
    catch { check(false, "unavailable"); }
    check(out && typeof out === "object" && !Array.isArray(out),
      "unavailable");
    // B46-C: snapshot the library result exactly once; fields
    // were re-read after validation, so a getter flipping epoch
    // between the check and `g.epoch = out.epoch` applied an
    // unvalidated epoch. Welcome entries are snapshotted in
    // validateWelcomes. Throwing result getter = unavailable.
    // B65-C: the forbidden check ran only on the spread, so
    // non-enumerable plaintext/key material was dropped by
    // the spread and laundered. Check the original (via `in`,
    // catching non-enumerable/inherited) before snapshotting,
    // and the snapshot after.
    const forbidden = (o) =>
      !hasForbiddenKey(o, allowPlaintext);
    // B70-C: top-level results were extra-field tolerant
    // (B69-C residual) -- an admin/ciphersuite/room field
    // a caller believed applied was silently ignored,
    // unlike exact-shape args/entries. Per-method exact
    // keys on the original and the snapshot (welcomes
    // stays optional on commit results, as before).
    const allowed = {
      createGroup: ["epoch", "commit", "welcomes"],
      addMembers: ["epoch", "commit", "welcomes"],
      removeMembers: ["epoch", "commit", "welcomes"],
      update: ["epoch", "commit", "welcomes"],
      processWelcome: ["epoch", "roster"],
      encrypt: ["epoch", "ciphertext"],
      decrypt: ["plaintext"],
    }[method];
    try {
      check(forbidden(out) && exactShape(out, allowed),
        "unavailable");
      out = { ...out };
      check(forbidden(out) && exactShape(out, allowed),
        "unavailable");
    } catch (e) {
      if (e instanceof NetworkFailure) throw e;
      check(false, "unavailable");
    }
    return out;
  };
  // B46-C: op args were read up to three times (uuid check,
  // spread, enqueue key), so a flipping roomId getter queued
  // under one room and acted on another, defeating per-room
  // serialization. Snapshot first, validate/enqueue the snapshot;
  // a throwing getter/Proxy is invalid_request.
  const snapArgs = (args, allowed, extra = () => ({}),
      allowPlaintext = false, allowKeys = []) => {
    let snap;
    try {
      check(exactShape(args, allowed));
      // B65-C: plaintext/key-material fields on op args were
      // spread-copied and silently ignored (enumerable) or
      // dropped (non-enumerable) instead of refused at the
      // boundary as documented. Only encrypt's plaintext
      // input is intended plaintext.
      check(!hasForbiddenKey(args, allowPlaintext, allowKeys));
      snap = { ...args };
      check(exactShape(snap, allowed));
      check(!hasForbiddenKey(snap, allowPlaintext, allowKeys));
      Object.assign(snap, extra(snap));
    } catch (e) {
      if (e instanceof NetworkFailure) throw e;
      check(false);
    }
    check(uuidOk(snap.roomId));
    return snap;
  };
  const deviceList = (v, { min = 1, max = 256 } = {}) => {
    check(Array.isArray(v) && v.length >= min && v.length <= max &&
      v.every(uuidOk) && new Set(v).size === v.length);
    return [...v];
  };
  const view = (roomId, g) => ({
    room: roomId, epoch: g.epoch, suspended: g.suspended,
    roster: [...g.roster].sort(),
    rosterHash: rosterHash([...g.roster]),
    ciphersuite: MLS_CIPHERSUITE_MTI,
  });

  async function createGroup(args = {}) {
    requireReady();
    const snap = snapArgs(args,
      ["roomId", "creatorDeviceId", "memberDeviceIds"],
      (a) => ({ memberDeviceIds:
        boundedList(a.memberDeviceIds, 256) }));
    return enqueue(snap.roomId, () => createGroupLocked(snap));
  }
  async function createGroupLocked({ roomId, creatorDeviceId,
    memberDeviceIds = [] } = {}) {
    check(uuidOk(roomId) && uuidOk(creatorDeviceId));
    const members = deviceList(memberDeviceIds, { min: 0 });
    check(!members.includes(creatorDeviceId));
    check(!groups.has(roomId), "id_conflict");
    const release = reserveGroup();
    let out;
    try {
      out = await call("createGroup",
        { roomId, creatorDeviceId, memberDeviceIds: members,
          ciphersuite: MLS_CIPHERSUITE_MTI });
      check(out.epoch === 0 && coordinatedBlobOk(out.commit) &&
        // B75-C: a commit merely encoding the room /
        // creator id is not a fresh commit.
        !idEchoForms(roomId).has(out.commit) &&
        !idEchoForms(creatorDeviceId).has(out.commit),
        "unavailable");
      const welcomes = validateWelcomes(out.welcomes,
        members, out.commit, [], roomId);
      const g = { epoch: 0, suspended: false,
        roster: new Set([creatorDeviceId, ...members]),
        // B83-C: admission epoch per device, so decrypt
        // before a device joined can fail closed.
        admitted: new Map([creatorDeviceId, ...members]
          .map((d) => [d, 0])) };
      groups.set(roomId, g);
      return { ...view(roomId, g), commit: out.commit, welcomes };
    } finally { release(); }
  }

  function validateWelcomes(welcomes, expectedDevices,
      commitBlob, packageBlobs = [], roomId = null) {
    // B49-C: snapshot the live library array once; length and
    // entries were re-read during iteration, so a flipping
    // element validated for one device and minted a Welcome
    // for another.
    // B65-C: bounded index snapshot (see boundedList); the
    // welcome list's iterator is never invoked.
    const list = boundedList(welcomes, 257);
    check(Array.isArray(list), "unavailable");
    check(list.length === expectedDevices.length, "unavailable");
    const seen = new Set(), seenWelcomes = new Set(), out = [];
    for (const w of list) {
      // B46-C: snapshot each entry once (validate-then-map
      // re-read deviceId/welcome).
      let entry;
      // B59-C: spread laundered an array entry carrying
      // deviceId/welcome into a plain object, defeating
      // noForbidden's array refusal (verified).
      try { entry = w && typeof w === "object" &&
        !Array.isArray(w) ? { ...w } : null; }
      catch { check(false, "unavailable"); }
      // B65-C: non-enumerable forbidden fields on the entry
      // were spread-dropped before noForbidden saw them.
      check(exactShape(w, ["deviceId", "welcome"]) &&
        exactShape(entry, ["deviceId", "welcome"]) &&
        noForbidden(w) && noForbidden(entry) &&
        uuidOk(entry.deviceId) &&
        coordinatedBlobOk(entry.welcome) &&
        expectedDevices.includes(entry.deviceId) &&
        !seen.has(entry.deviceId) &&
        // B72-C: the same Welcome blob for two devices
        // (or the commit blob reused as a Welcome) is
        // not one Welcome per device.
        !seenWelcomes.has(entry.welcome) &&
        entry.welcome !== commitBlob &&
        // B73-C: a Welcome equal to an added device's
        // key package is not a fresh Welcome.
        !packageBlobs.includes(entry.welcome) &&
        // B75-C: a Welcome merely encoding its device
        // id (or the room id) is not a fresh Welcome.
        !idEchoForms(entry.deviceId).has(entry.welcome) &&
        !(roomId &&
          idEchoForms(roomId).has(entry.welcome)),
        "unavailable");
      seen.add(entry.deviceId);
      seenWelcomes.add(entry.welcome);
      out.push({ deviceId: entry.deviceId, welcome: entry.welcome });
    }
    return out;
  }

  // Shared commit path: epoch must advance by exactly one and the
  // roster transition must match the requested operation, or local
  // state is left untouched (no fork, no silent membership drift).
  // B38-C adversarial: commit() cleared `suspended` for every
  // method, so after a failed remove (revoked device still in
  // the roster) a plain update/add commit re-enabled sends.
  // Only a successful remove clears suspension; add/update
  // while suspended are refused before the library is called.
  async function commit(roomId, method, arg,
      { add = [], remove = [], packages = [] }) {
    const g = groupOf(roomId);
    if (method !== "removeMembers")
      check(!g.suspended, "unavailable");
    // B67-C: a group AT the mls.mjs integer bound
    // (processWelcome epoch 2147483647, B66-C) committed to
    // 2147483648 here -- an epoch no coordination commit
    // can name or advance. Refuse before the library call
    // so library and adapter state cannot fork; a failed
    // remove still leaves the group suspended (fail-closed
    // sends, removeMembersLocked sets it before commit).
    check(g.epoch < 2147483647, "unavailable");
    const out = await call(method,
      { roomId, epoch: g.epoch, ...arg });
    // B73-C: a commit equal to an added device's key
    // package is not a fresh commit.
    check(out.epoch === g.epoch + 1 && coordinatedBlobOk(out.commit) &&
      !packages.includes(out.commit) &&
      // B75-C: a commit merely encoding the room /
      // acting device id is not a fresh commit.
      ![roomId, arg.deviceId, ...(arg.deviceIds ?? [])]
        .filter((id) => typeof id === "string")
        .some((id) => idEchoForms(id).has(out.commit)),
      "unavailable");
    const welcomes = validateWelcomes(out.welcomes ?? [], add,
      out.commit, packages, roomId);
    for (const d of add) {
      g.roster.add(d); g.admitted.set(d, out.epoch);
    }
    for (const d of remove) {
      g.roster.delete(d); g.admitted.delete(d);
    }
    g.epoch = out.epoch;
    if (method === "removeMembers") g.suspended = false;
    return { ...view(roomId, g), commit: out.commit, welcomes };
  }

  async function addMembers(args = {}) {
    requireReady();
    const snap = snapArgs(args,
      ["roomId", "deviceIds", "keyPackages"], (a) => ({
      deviceIds: boundedList(a.deviceIds, 256),
      // B59-C: array key-package entries spread-laundered
      // like welcome entries above; keep them shapeless.
      // B62-C: function entries spread-laundered likewise.
      // B65-C: bounded index snapshot of the list itself, and
      // non-enumerable forbidden fields on an entry refuse
      // instead of spread-dropping.
      keyPackages: (() => {
        const list = boundedList(a.keyPackages, 256);
        return Array.isArray(list)
          ? list.map((k) => {
              const shape = ["deviceId", "package",
                "credentialThumbprint", "ciphersuite"];
              if (!exactShape(k, shape) ||
                  !noForbidden(k, false,
                    ["credentialThumbprint"])) return null;
              const copy = { ...k };
              return exactShape(copy, shape) &&
                noForbidden(copy, false,
                  ["credentialThumbprint"]) ? copy : null;
            })
          : list;
      })() }), false, ["credentialThumbprint"]);
    return enqueue(snap.roomId, () => addMembersLocked(snap));
  }
  async function addMembersLocked({ roomId, deviceIds, keyPackages } = {}) {
    const g = groupOf(roomId);
    const add = deviceList(deviceIds);
    check(add.every((d) => !g.roster.has(d)));
    // B39-A adversarial: createGroup/processWelcome cap the
    // roster at 257 but addMembers had no cap, so the roster
    // grew without bound across successive adds.
    check(g.roster.size + add.length <= 257);
    // One opaque key package per added device, bound by device id;
    // packages are client/library blobs, never inspected here.
    check(Array.isArray(keyPackages) && keyPackages.length === add.length &&
      keyPackages.every((k) =>
        exactShape(k, ["deviceId", "package",
          "credentialThumbprint", "ciphersuite"]) &&
        noForbidden(k, false, ["credentialThumbprint"]) &&
        uuidOk(k.deviceId) &&
        coordinatedBlobOk(k.package) && add.includes(k.deviceId) &&
        // B83-C: the credential/ciphersuite binding
        // mls.mjs claim returns may ride the entry to
        // the library, but only as a complete, pinned
        // pair (MTI suite 1, 43-char thumbprint, the
        // registerKeyPackage shape). Absent stays
        // allowed for existing callers; half-binding
        // or a foreign suite refuses.
        ((k.credentialThumbprint === undefined &&
            k.ciphersuite === undefined) ||
          (/^[A-Za-z0-9_-]{43}$/
              .test(k.credentialThumbprint ?? "") &&
            k.ciphersuite === MLS_CIPHERSUITE_MTI))) &&
      new Set(keyPackages.map((k) => k.deviceId)).size === add.length &&
      // B72-C: the same key package for two devices is
      // not one package per device.
      new Set(keyPackages.map((k) => k.package)).size ===
        add.length &&
      // B83-C: one credential thumbprint bound to two
      // added devices is not per-device binding.
      new Set(keyPackages
        .map((k) => k.credentialThumbprint)
        .filter((v) => v !== undefined)).size ===
        keyPackages.filter((k) =>
          k.credentialThumbprint !== undefined).length);
    return commit(roomId, "addMembers",
      { deviceIds: add,
        keyPackages: keyPackages.map((k) => ({
          deviceId: k.deviceId, package: k.package,
          ...(k.credentialThumbprint !== undefined
            ? { credentialThumbprint:
                  k.credentialThumbprint,
                ciphersuite: k.ciphersuite } : {}) })) },
      { add, packages: keyPackages.map((k) => k.package) });
  }

  async function removeMembers(args = {}) {
    requireReady();
    const snap = snapArgs(args, ["roomId", "deviceIds"],
      (a) => ({ deviceIds:
        boundedList(a.deviceIds, 256) }));
    return enqueue(snap.roomId, () => removeMembersLocked(snap));
  }
  async function removeMembersLocked({ roomId, deviceIds } = {}) {
    const g = groupOf(roomId);
    const remove = deviceList(deviceIds);
    check(remove.every((d) => g.roster.has(d)) &&
      remove.length < g.roster.size);
    // Suspend BEFORE the library call: if the remove commit fails,
    // the group stays suspended and sends fail closed until a
    // remove succeeds (revoked-device rekey semantics, mls.mjs).
    g.suspended = true;
    return commit(roomId, "removeMembers", { deviceIds: remove },
      { remove });
  }

  async function update(args = {}) {
    requireReady();
    const snap = snapArgs(args, ["roomId", "deviceId"]);
    return enqueue(snap.roomId, () => updateLocked(snap));
  }
  async function updateLocked({ roomId, deviceId } = {}) {
    const g = groupOf(roomId);
    check(uuidOk(deviceId) && g.roster.has(deviceId));
    return commit(roomId, "update", { deviceId }, {});
  }

  async function processWelcome(args = {}) {
    requireReady();
    const snap = snapArgs(args,
      ["roomId", "deviceId", "welcome"]);
    return enqueue(snap.roomId, () => processWelcomeLocked(snap));
  }
  async function processWelcomeLocked({ roomId, deviceId, welcome } = {}) {
    check(uuidOk(roomId) && uuidOk(deviceId) && coordinatedBlobOk(welcome));
    // B83-C: a consumed Welcome merely encoding the
    // room/device id is not a Welcome (produced
    // Welcomes/commits were echo-checked in B75-C; the
    // processWelcome input was not). Refuse before the
    // library call so its state cannot advance on it.
    check(!idEchoForms(roomId).has(welcome) &&
      !idEchoForms(deviceId).has(welcome));
    check(!groups.has(roomId), "id_conflict");
    const release = reserveGroup();
    try {
    const out = await call("processWelcome", { roomId, deviceId, welcome });
    // B38-C adversarial: duplicate roster entries were silently
    // deduplicated by the Set and roster size was unbounded
    // (createGroup caps at creator + 256); a malformed library
    // result must fail closed, not shrink the roster.
    // B49-C: snapshot the roster array once (see
    // validateWelcomes): every/Set/includes/Set re-read the
    // live array, so a flipping element validated as the
    // joining device and stored a roster without it.
    // B65-C: bounded index snapshot (see boundedList); the
    // roster list's iterator is never invoked.
    const roster = boundedList(out.roster, 257);
    check(Array.isArray(roster), "unavailable");
    // B66-C: epoch beyond the mls.mjs integer bound
    // (2147483647) minted a group no commit could advance.
    check(Number.isSafeInteger(out.epoch) && out.epoch >= 0 &&
      out.epoch <= 2147483647 &&
      roster.length >= 1 && roster.length <= 257 &&
      roster.every(uuidOk) &&
      new Set(roster).size === roster.length &&
      roster.includes(deviceId), "unavailable");
    const g = { epoch: out.epoch, suspended: false,
      roster: new Set(roster),
      // B83-C: the joiner is admitted at the welcome
      // epoch; other roster devices predate it.
      admitted: new Map(roster.map((d) =>
        [d, d === deviceId ? out.epoch : 0])) };
    groups.set(roomId, g);
    return view(roomId, g);
    } finally { release(); }
  }

  // Message seal/open delegate to the library only. Input to encrypt
  // is the caller's plaintext blob for the CLIENT-side library; this
  // adapter never returns it, logs it, or falls back to it. Output
  // must be a ciphertext blob distinct from the input.
  async function encrypt(args = {}) {
    requireReady();
    const snap = snapArgs(args,
      ["roomId", "deviceId", "plaintext"], () => ({}), true);
    return enqueue(snap.roomId, () => encryptLocked(snap));
  }
  async function encryptLocked({ roomId, deviceId, plaintext } = {}) {
    const g = groupOf(roomId);
    check(!g.suspended, "unavailable");
    // B72-C: the plaintext bound is bytes, not UTF-16
    // code units (65536 astral chars = 256 KiB passed
    // a 64 KiB bound).
    check(uuidOk(deviceId) && g.roster.has(deviceId) &&
      typeof plaintext === "string" && plaintext.length >= 1 &&
      plaintext.length <= 65536 &&
      new TextEncoder().encode(plaintext).length <= 65536);
    const out = await call("encrypt",
      { roomId, epoch: g.epoch, deviceId, plaintext });
    // B72-C: merely-encoded plaintext (base64/base64url
    // /hex/reversed echo) is not ciphertext; the
    // no-plaintext-fallback rule judged only verbatim
    // equality before.
    const plainBytes = Buffer.from(plaintext);
    const echoes = new Set([plaintext,
      [...plaintext].reverse().join(""),
      plainBytes.toString("base64"),
      plainBytes.toString("base64").replace(/=+$/, ""),
      plainBytes.toString("base64url"),
      plainBytes.toString("hex"),
      // B73-C: base32, base64-of-reversed, reversed-
      // hex and uppercase-hex echoes likewise.
      base32Of(plaintext),
      Buffer.from([...plaintext].reverse().join(""))
        .toString("base64url"),
      [...plainBytes.toString("hex")].reverse().join(""),
      plainBytes.toString("hex").toUpperCase(),
      // B74-C: lowercase-base32/rot13/atbash/
      // hex-of-reversed/double-encoded echoes.
      base32Of(plaintext).toLowerCase(),
      rot13Of(plaintext), atbashOf(plaintext),
      Buffer.from([...plaintext].reverse().join(""))
        .toString("hex"),
      Buffer.from(plainBytes.toString("base64url"))
        .toString("base64url"),
      base32Of(base32Of(plaintext)),
      Buffer.from(rot13Of(plaintext))
        .toString("base64url"),
      // B75-C: base32hex/Caesar/double/UTF-16 echoes.
      ...encodedEchoForms(plaintext)]);
    check(blobOk(out.ciphertext) &&
      !echoes.has(out.ciphertext) &&
      !isXorEcho(out.ciphertext, plaintext) &&
      out.epoch === g.epoch, "unavailable");
    return { room: roomId, epoch: g.epoch, ciphertext: out.ciphertext };
  }

  async function decrypt(args = {}) {
    requireReady();
    const snap = snapArgs(args,
      ["roomId", "deviceId", "epoch", "ciphertext"]);
    return enqueue(snap.roomId, () => decryptLocked(snap));
  }
  async function decryptLocked({ roomId, deviceId, epoch, ciphertext } = {}) {
    const g = groupOf(roomId);
    check(uuidOk(deviceId) && g.roster.has(deviceId) &&
      Number.isSafeInteger(epoch) && epoch >= 0 && epoch <= g.epoch &&
      // B83-C: no decrypt before this device's admission
      // epoch (pre-join / absence epochs after re-add).
      epoch >= (g.admitted.get(deviceId) ?? 0) &&
      blobOk(ciphertext));
    const out = await call("decrypt",
      { roomId, epoch, deviceId, ciphertext }, { allowPlaintext: true });
    // B73-C: merely-encoded ciphertext is not
    // plaintext (the B72-C encrypt echo, reverse
    // direction: verbatim/base64/hex/reversed/base32).
    const cipherBytes = Buffer.from(ciphertext);
    const echoes = new Set([ciphertext,
      [...ciphertext].reverse().join(""),
      cipherBytes.toString("base64"),
      cipherBytes.toString("base64").replace(/=+$/, ""),
      cipherBytes.toString("base64url"),
      cipherBytes.toString("hex"),
      base32Of(ciphertext),
      // B74-C: lowercase-base32/rot13/atbash,
      // reversed/uppercase-hex, hex-of-reversed
      // and double-encoded echoes likewise.
      base32Of(ciphertext).toLowerCase(),
      rot13Of(ciphertext), atbashOf(ciphertext),
      Buffer.from([...ciphertext].reverse().join(""))
        .toString("base64url"),
      [...cipherBytes.toString("hex")].reverse()
        .join(""),
      cipherBytes.toString("hex").toUpperCase(),
      Buffer.from([...ciphertext].reverse().join(""))
        .toString("hex"),
      Buffer.from(cipherBytes.toString("base64url"))
        .toString("base64url"),
      base32Of(base32Of(ciphertext)),
      Buffer.from(rot13Of(ciphertext))
        .toString("base64url"),
      // B75-C: base32hex/Caesar/double/UTF-16/quoted/
      // spaced/labelled echoes likewise.
      ...encodedEchoForms(ciphertext)]);
    check(typeof out.plaintext === "string" &&
      out.plaintext.length >= 1 &&
      out.plaintext.length <= 65536 &&
      new TextEncoder().encode(out.plaintext).length <= 65536 &&
      !echoes.has(out.plaintext) &&
      !isXorEcho(out.plaintext, ciphertext),
      "unavailable");
    return { room: roomId, epoch, plaintext: out.plaintext };
  }

  return {
    // Honest status: adapter presence is not MLS availability.
    status: () => ({
      enabled: ready,
      library: libraryIdentity ? { ...libraryIdentity } : null,
      plaintextFallback: false,
    }),
    createGroup, addMembers, removeMembers, update,
    processWelcome, encrypt, decrypt,
    state: (roomId) => { requireReady(); return view(roomId, groupOf(roomId)); },
    assertSendAllowed: (roomId) => {
      requireReady();
      check(!groupOf(roomId).suspended, "unavailable");
      return true;
    },
  };
}
