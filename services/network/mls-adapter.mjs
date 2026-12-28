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
const FORBIDDEN_KEYS = ["plaintext", "plainText", "privateKey",
  "secretKey", "groupSecret", "exporterSecret", "keyMaterial"];
const noForbidden = (obj) => obj && typeof obj === "object" &&
  !Array.isArray(obj) &&
  FORBIDDEN_KEYS.every((k) => !(k in obj));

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
    const enabled = options?.enabled, library = options?.library;
    if (enabled === true && library &&
        typeof library === "object") {
      const name = library.name, version = library.version,
        ciphersuite = library.ciphersuite;
      const methods = Object.fromEntries(
        LIBRARY_METHODS.map((m) => [m, library[m]]));
      if (typeof name === "string" && name.length >= 1 &&
          name.length <= 64 &&
          typeof version === "string" && version.length >= 1 &&
          version.length <= 64 &&
          ciphersuite === MLS_CIPHERSUITE_MTI &&
          LIBRARY_METHODS.every(
            (m) => typeof methods[m] === "function")) {
        lib = Object.fromEntries(LIBRARY_METHODS.map(
          (m) => [m, methods[m].bind(library)]));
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
    queues.set(roomId, run.catch(() => {}));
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
    try { out = { ...out }; } catch { check(false, "unavailable"); }
    check(FORBIDDEN_KEYS.every((k) =>
      (allowPlaintext && k === "plaintext") || !(k in out)),
      "unavailable");
    return out;
  };
  // B46-C: op args were read up to three times (uuid check,
  // spread, enqueue key), so a flipping roomId getter queued
  // under one room and acted on another, defeating per-room
  // serialization. Snapshot first, validate/enqueue the snapshot;
  // a throwing getter/Proxy is invalid_request.
  const snapArgs = (args, extra = () => ({})) => {
    let snap;
    try {
      check(args && typeof args === "object" && !Array.isArray(args));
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
      Array.isArray(a.memberDeviceIds) ? [...a.memberDeviceIds]
        : a.memberDeviceIds }));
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
    check(out.epoch === 0 && blobOk(out.commit), "unavailable");
    const welcomes = validateWelcomes(out.welcomes, members);
    const g = { epoch: 0, suspended: false,
      roster: new Set([creatorDeviceId, ...members]) };
    groups.set(roomId, g);
    return { ...view(roomId, g), commit: out.commit, welcomes };
  }

  function validateWelcomes(welcomes, expectedDevices) {
    check(Array.isArray(welcomes) &&
      welcomes.length === expectedDevices.length, "unavailable");
    const seen = new Set(), out = [];
    for (const w of welcomes) {
      // B46-C: snapshot each entry once (validate-then-map
      // re-read deviceId/welcome).
      let entry;
      try { entry = w && typeof w === "object" ? { ...w } : null; }
      catch { check(false, "unavailable"); }
      check(noForbidden(entry) && uuidOk(entry.deviceId) &&
        blobOk(entry.welcome) &&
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
    const out = await call(method,
      { roomId, epoch: g.epoch, ...arg });
    check(out.epoch === g.epoch + 1 && blobOk(out.commit), "unavailable");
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
      deviceIds: Array.isArray(a.deviceIds) ? [...a.deviceIds]
        : a.deviceIds,
      keyPackages: Array.isArray(a.keyPackages)
        ? a.keyPackages.map((k) => k && { ...k }) : a.keyPackages }));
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
        blobOk(k.package) && add.includes(k.deviceId)) &&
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
      Array.isArray(a.deviceIds) ? [...a.deviceIds] : a.deviceIds }));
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
    check(uuidOk(roomId) && uuidOk(deviceId) && blobOk(welcome));
    check(!groups.has(roomId), "id_conflict");
    const out = await call("processWelcome", { roomId, deviceId, welcome });
    // B38-C adversarial: duplicate roster entries were silently
    // deduplicated by the Set and roster size was unbounded
    // (createGroup caps at creator + 256); a malformed library
    // result must fail closed, not shrink the roster.
    check(Number.isSafeInteger(out.epoch) && out.epoch >= 0 &&
      Array.isArray(out.roster) && out.roster.length >= 1 &&
      out.roster.length <= 257 && out.roster.every(uuidOk) &&
      new Set(out.roster).size === out.roster.length &&
      out.roster.includes(deviceId), "unavailable");
    const g = { epoch: out.epoch, suspended: false,
      roster: new Set(out.roster) };
    groups.set(roomId, g);
    return view(roomId, g);
  }

  // Message seal/open delegate to the library only. Input to encrypt
  // is the caller's plaintext blob for the CLIENT-side library; this
  // adapter never returns it, logs it, or falls back to it. Output
  // must be a ciphertext blob distinct from the input.
  async function encrypt(args = {}) {
    requireReady();
    const snap = snapArgs(args);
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
