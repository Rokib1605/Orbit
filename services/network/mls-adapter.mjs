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
  "seed"];
const FORBIDDEN_COMPOUNDS = new Set(["epochkey",
  "encryptionkey", "decryptionkey", "masterkey",
  "apikey", "senderdatakey", "derivedkey"]);
const isForbiddenName = (k) => {
  const n = normalizeKey(k);
  return FORBIDDEN_NORMALIZED.has(n) ||
    FORBIDDEN_COMPOUNDS.has(n) ||
    FORBIDDEN_STEMS.some((stem) => n.includes(stem));
};
const hasForbiddenKey = (obj, allowPlaintext = false) => {
  // B68-A: only top-level names were judged, so key
  // material nested in a meta object/list
  // ({meta:{privateKey}}, [{privateKey}]) crossed the
  // boundary silently on args, entries and results.
  // Recurse bounded (depth 6, cycle = forbidden) over
  // own data properties; an accessor-valued field is
  // shapeless wiring (its value cannot be judged
  // without invoking it), and the exact-plaintext
  // allowance applies only at the top level.
  const seen = new Set();
  const walk = (value, depth, top) => {
    if (!value || typeof value !== "object") return false;
    if (depth > 6 || seen.has(value)) return true;
    seen.add(value);
    for (let o = value; o && o !== Object.prototype;
        o = Object.getPrototypeOf(o)) {
      for (const k of Reflect.ownKeys(o)) {
        if (top && allowPlaintext && k === "plaintext")
          continue;
        if (isForbiddenName(k)) return true;
      }
      if (Array.isArray(o)) break;
    }
    for (const k of Reflect.ownKeys(value)) {
      if (k === "length" && Array.isArray(value)) continue;
      const desc = Object.getOwnPropertyDescriptor(value, k);
      if (!desc) return true;
      if (!("value" in desc)) return true;
      if (walk(desc.value, depth + 1, false)) return true;
    }
    return false;
  };
  try { return walk(obj, 0, true); }
  catch { return true; }
};
const noForbidden = (obj, allowPlaintext = false) =>
  Boolean(obj) && typeof obj === "object" &&
  !Array.isArray(obj) && !hasForbiddenKey(obj, allowPlaintext);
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
    const out = [];
    for (let i = 0; i < len; i++) out.push(v[i]);
    return out;
  } catch { return null; }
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
    const enabled = options.enabled, library = options.library;
    if (enabled === true && library &&
        typeof library === "object" && !Array.isArray(library)) {
      const name = library.name, version = library.version,
        ciphersuite = library.ciphersuite;
      const methods = Object.fromEntries(
        LIBRARY_METHODS.map((m) => [m, library[m]]));
      // B66-C: control-char/newline/edge-space identity
      // strings minted a spoofable status() identity.
      if (typeof name === "string" && name.length >= 1 &&
          name.length <= 64 &&
          /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(name) &&
          typeof version === "string" && version.length >= 1 &&
          version.length <= 64 &&
          /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(version) &&
          ciphersuite === MLS_CIPHERSUITE_MTI &&
          LIBRARY_METHODS.every(
            (m) => typeof methods[m] === "function")) {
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
  // B38-C adversarial: mutating ops checked state, awaited the
  // library, then applied -- concurrent creates both passed the
  // existence check (second overwrote the first roster) and
  // concurrent commits both committed in the library at the
  // same epoch (adapter rejected the second, forking library
  // vs adapter state). Serialize every op per room.
  const queues = new Map(); // roomId -> tail promise
  const enqueue = (roomId, fn) => {
    const tail = queues.get(roomId) ?? Promise.resolve();
    const run = tail.then(fn, fn);
    const settled = run.catch(() => {});
    queues.set(roomId, settled);
    // B49-C: settled queue tails were retained per room
    // forever (unbounded map growth across rooms). Reclaim
    // only if no newer op has replaced this tail.
    settled.then(() => {
      if (queues.get(roomId) === settled) queues.delete(roomId);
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
    try {
      check(forbidden(out), "unavailable");
      out = { ...out };
      check(forbidden(out), "unavailable");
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
  const snapArgs = (args, extra = () => ({}),
      allowPlaintext = false) => {
    let snap;
    try {
      check(args && typeof args === "object" && !Array.isArray(args));
      // B65-C: plaintext/key-material fields on op args were
      // spread-copied and silently ignored (enumerable) or
      // dropped (non-enumerable) instead of refused at the
      // boundary as documented. Only encrypt's plaintext
      // input is intended plaintext.
      check(!hasForbiddenKey(args, allowPlaintext));
      snap = { ...args };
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
    const snap = snapArgs(args, (a) => ({ memberDeviceIds:
      boundedList(a.memberDeviceIds, 256) }));
    return enqueue(snap.roomId, () => createGroupLocked(snap));
  }
  async function createGroupLocked({ roomId, creatorDeviceId,
    memberDeviceIds = [] } = {}) {
    check(uuidOk(roomId) && uuidOk(creatorDeviceId));
    const members = deviceList(memberDeviceIds, { min: 0 });
    check(!members.includes(creatorDeviceId));
    check(!groups.has(roomId), "id_conflict");
    const out = await call("createGroup",
      { roomId, creatorDeviceId, memberDeviceIds: members,
        ciphersuite: MLS_CIPHERSUITE_MTI });
    check(out.epoch === 0 && coordinatedBlobOk(out.commit), "unavailable");
    const welcomes = validateWelcomes(out.welcomes, members);
    const g = { epoch: 0, suspended: false,
      roster: new Set([creatorDeviceId, ...members]) };
    groups.set(roomId, g);
    return { ...view(roomId, g), commit: out.commit, welcomes };
  }

  function validateWelcomes(welcomes, expectedDevices) {
    // B49-C: snapshot the live library array once; length and
    // entries were re-read during iteration, so a flipping
    // element validated for one device and minted a Welcome
    // for another.
    // B65-C: bounded index snapshot (see boundedList); the
    // welcome list's iterator is never invoked.
    const list = boundedList(welcomes, 257);
    check(Array.isArray(list), "unavailable");
    check(list.length === expectedDevices.length, "unavailable");
    const seen = new Set(), out = [];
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
      check(noForbidden(w) && noForbidden(entry) &&
        uuidOk(entry.deviceId) &&
        coordinatedBlobOk(entry.welcome) &&
        expectedDevices.includes(entry.deviceId) &&
        !seen.has(entry.deviceId), "unavailable");
      seen.add(entry.deviceId);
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
  async function commit(roomId, method, arg, { add = [], remove = [] }) {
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
    check(out.epoch === g.epoch + 1 && coordinatedBlobOk(out.commit), "unavailable");
    const welcomes = validateWelcomes(out.welcomes ?? [], add);
    for (const d of add) g.roster.add(d);
    for (const d of remove) g.roster.delete(d);
    g.epoch = out.epoch;
    if (method === "removeMembers") g.suspended = false;
    return { ...view(roomId, g), commit: out.commit, welcomes };
  }

  async function addMembers(args = {}) {
    requireReady();
    const snap = snapArgs(args, (a) => ({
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
          ? list.map((k) => k && typeof k === "object" &&
              !Array.isArray(k) && noForbidden(k)
              ? { ...k } : null)
          : list;
      })() }));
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
      keyPackages.every((k) => noForbidden(k) && uuidOk(k.deviceId) &&
        coordinatedBlobOk(k.package) && add.includes(k.deviceId)) &&
      new Set(keyPackages.map((k) => k.deviceId)).size === add.length);
    return commit(roomId, "addMembers",
      { deviceIds: add,
        keyPackages: keyPackages.map((k) =>
          ({ deviceId: k.deviceId, package: k.package })) },
      { add });
  }

  async function removeMembers(args = {}) {
    requireReady();
    const snap = snapArgs(args, (a) => ({ deviceIds:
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
    const snap = snapArgs(args);
    return enqueue(snap.roomId, () => updateLocked(snap));
  }
  async function updateLocked({ roomId, deviceId } = {}) {
    const g = groupOf(roomId);
    check(uuidOk(deviceId) && g.roster.has(deviceId));
    return commit(roomId, "update", { deviceId }, {});
  }

  async function processWelcome(args = {}) {
    requireReady();
    const snap = snapArgs(args);
    return enqueue(snap.roomId, () => processWelcomeLocked(snap));
  }
  async function processWelcomeLocked({ roomId, deviceId, welcome } = {}) {
    check(uuidOk(roomId) && uuidOk(deviceId) && coordinatedBlobOk(welcome));
    check(!groups.has(roomId), "id_conflict");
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
      roster: new Set(roster) };
    groups.set(roomId, g);
    return view(roomId, g);
  }

  // Message seal/open delegate to the library only. Input to encrypt
  // is the caller's plaintext blob for the CLIENT-side library; this
  // adapter never returns it, logs it, or falls back to it. Output
  // must be a ciphertext blob distinct from the input.
  async function encrypt(args = {}) {
    requireReady();
    const snap = snapArgs(args, () => ({}), true);
    return enqueue(snap.roomId, () => encryptLocked(snap));
  }
  async function encryptLocked({ roomId, deviceId, plaintext } = {}) {
    const g = groupOf(roomId);
    check(!g.suspended, "unavailable");
    check(uuidOk(deviceId) && g.roster.has(deviceId) &&
      typeof plaintext === "string" && plaintext.length >= 1 &&
      plaintext.length <= 65536);
    const out = await call("encrypt",
      { roomId, epoch: g.epoch, deviceId, plaintext });
    check(blobOk(out.ciphertext) && out.ciphertext !== plaintext &&
      out.epoch === g.epoch, "unavailable");
    return { room: roomId, epoch: g.epoch, ciphertext: out.ciphertext };
  }

  async function decrypt(args = {}) {
    requireReady();
    const snap = snapArgs(args);
    return enqueue(snap.roomId, () => decryptLocked(snap));
  }
  async function decryptLocked({ roomId, deviceId, epoch, ciphertext } = {}) {
    const g = groupOf(roomId);
    check(uuidOk(deviceId) && g.roster.has(deviceId) &&
      Number.isSafeInteger(epoch) && epoch >= 0 && epoch <= g.epoch &&
      blobOk(ciphertext));
    const out = await call("decrypt",
      { roomId, epoch, deviceId, ciphertext }, { allowPlaintext: true });
    check(typeof out.plaintext === "string" &&
      out.plaintext.length >= 1 &&
      out.plaintext.length <= 65536, "unavailable");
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
