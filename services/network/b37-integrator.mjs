// B39-C integrator seam for the B37-C adapter slices (OpenMLS
// lifecycle boundary, encrypted media grants, push token vault,
// WebRTC signaling hardening). Until now the four modules were
// unwired by design: flags.mjs said "the integrator constructs
// each module ONLY when enabled(\"b37_*\") === true" but no single
// construction point enforced that, so a future wiring could
// construct one directly with enabled:true hardcoded, in
// production, or with a truthy non-boolean flag probe. This seam
// is that one construction point.
//
// Fail-closed contract:
// - The seam supplies NO provider, credential, key, secret or
//   crypto of its own. Providers are injected by the integrator
//   (reviewed MLS library, object store + authorizer, KMS-held
//   vault key); absent/invalid provider = `unavailable`, never a
//   synthetic/mock fallback. Push dispatch (FCM/APNs) is
//   deliberately NOT exposed here (owner-provisioned credentials
//   absent, unwired). TURN credential minting is also not
//   exposed here: B43-C wires it in calls.mjs behind call-party
//   authorization with integrator-injected coturn config
//   (server.mjs passes nulls until the owner gate passes).
// - Every access AND every facade call re-probes the gate:
//   mode must be lab, or staging with syntheticAck === true
//   (production/unknown always refuse, even if a caller hands in
//   a flags object that claims the flag is on), and
//   flags.enabled(name) must return exactly true (truthy,
//   missing or throwing probes refuse). A flag flip off therefore
//   stops new calls on an already-handed-out facade; in-flight
//   async ops settle under the module's own fencing. Re-access
//   after a refusal constructs fresh (flag flip = restart
//   semantics for the in-memory lab slices; durable state is an
//   owner/provider gate, not claimed here).
// - Modules are lazy-imported only on first gated access, so
//   flag-off (the default everywhere) loads none of them and
//   behaviour is byte-identical to before this seam existed.
// - status() reports gate/provider presence booleans only; it
//   never returns provider objects, keys or secrets, and handing
//   out a facade promotes nothing (0/56; gates stay off until
//   OpenMLS/object-store/FCM+KMS/TURN + owner promotion).
import { NetworkFailure } from "./delivery.mjs";

const unavailable = () => { throw new NetworkFailure("unavailable"); };

export const B37_SEAM_FLAGS = Object.freeze({
  mls: "b37_mls_adapter",
  media: "b37_media_grants",
  push: "b37_push_vault",
  calling: "b37_webrtc_hardening",
});

// B45-C provider injection validation + snapshot-once. The seam
// previously stored provider OBJECTS by reference and reported
// providerPresent for mere presence: mutating the injected MLS
// library's methods/name/ciphersuite (or the media store's
// put/get, or the vault key bytes) after wiring but before first
// gated access retargeted what the seam would construct, an
// invalid provider (wrong ciphersuite, missing methods, short
// key) still reported present, and a throwing provider getter
// crashed construction. Each provider is now validated against
// the shape its module requires and snapshotted (bound methods /
// copied key bytes) exactly once at construction; unreadable or
// invalid wiring is absent (fail closed), never a crash and
// never a fallback. Shapes mirror mls-adapter.mjs (MTI suite 1,
// lifecycle methods), media-grants.mjs (put/get + authorize) and
// push-vault.mjs (32-byte key) without importing those modules
// eagerly (flag-off still loads none of them).
const MLS_LIBRARY_METHODS = ["createGroup", "addMembers",
  "removeMembers", "update", "processWelcome", "encrypt",
  "decrypt"];
const snapshotMlsLibrary = (library) => {
  try {
    // B62-C: array library carrying methods reported present
    // and constructed (mls-adapter B59-C parity missed here).
    if (!library || typeof library !== "object" ||
        Array.isArray(library)) return null;
    const name = library.name, version = library.version;
    if (typeof name !== "string" || name.length < 1 ||
        name.length > 64 || typeof version !== "string" ||
        version.length < 1 || version.length > 64 ||
        library.ciphersuite !== 1) return null;
    const snap = { name, version, ciphersuite: 1 };
    for (const m of MLS_LIBRARY_METHODS) {
      const fn = library[m];
      if (typeof fn !== "function") return null;
      // B51-C: intrinsic bind -- a provider function's own
      // bind could return a different function than the one
      // validated here, defeating the snapshot.
      snap[m] = Function.prototype.bind.call(fn, library);
    }
    return Object.freeze(snap);
  } catch { return null; }
};
const snapshotMediaStore = (store) => {
  try {
    // B62-C: array object-store carrying put/get reported
    // present and wired media (media-grants B59-C parity).
    if (!store || typeof store !== "object" ||
        Array.isArray(store)) return null;
    const put = store.put, get = store.get, remove = store.remove;
    if (typeof put !== "function" || typeof get !== "function")
      return null;
    const snap = { put: Function.prototype.bind.call(put, store),
      get: Function.prototype.bind.call(get, store) };
    if (typeof remove === "function")
      snap.remove = Function.prototype.bind.call(remove, store);
    return Object.freeze(snap);
  } catch { return null; }
};
const snapshotVaultKey = (key) => {
  // B46-C: intrinsic byte length/copy -- a lying-length
  // Uint8Array subclass (16 real bytes, length getter 32) passed
  // the length check and Buffer.from copied padding/garbage as
  // key material (push-vault copyPushVaultKey parity; duplicated
  // here so flag-off still imports no provider module).
  try {
    if (!(key instanceof Uint8Array)) return null;
    const typedArray = Object.getPrototypeOf(Uint8Array).prototype;
      // B53-C: intrinsic call -- the accessor's own .call
      // must not substitute the length/buffer read.
      const intrinsic = (name) =>
        Function.prototype.call.call(
          Object.getOwnPropertyDescriptor(typedArray, name).get, key);
    if (intrinsic("byteLength") !== 32) return null;
    const copy = Buffer.from(new Uint8Array(intrinsic("buffer"),
      intrinsic("byteOffset"), 32));
    return copy.length === 32 ? copy : null;
  } catch { return null; }
};

export function createB37Integrator(options = {}) {
  // B46-A BA46-6: options were destructured, so a throwing
  // mode/flags/providers getter crashed wiring (the provider
  // fields themselves were already fail-closed). Read each
  // option exactly once; unreadable = absent, gate closed.
  const opts = (options && typeof options === "object" &&
    !Array.isArray(options)) ? options : {};
  const opt = (field) => {
    try { return opts[field]; } catch { return undefined; }
  };
  const flags = opt("flags"), mode = opt("mode");
  const syntheticAck = opt("syntheticAck") ?? false;
  const providers = opt("providers") ?? {};
  // Read each injected field exactly once; a throwing getter is
  // an absent provider, not a wiring crash.
  const injected = (providers && typeof providers === "object" &&
    !Array.isArray(providers)) ? providers : {};
  const read = (field) => {
    try { return injected[field] ?? null; } catch { return null; }
  };
  const authorize = read("mediaAuthorize");
  const provider = Object.freeze({
    mlsLibrary: snapshotMlsLibrary(read("mlsLibrary")),
    mediaObjectStore: snapshotMediaStore(read("mediaObjectStore")),
    // B46-A BA46-6: authorizer was stored unbound while MLS/
    // media methods are bound; a method-shaped authorizer
    // (this.*) broke at first gated access. Bind to the
    // providers container it was read from.
    mediaAuthorize: typeof authorize === "function"
      ? Function.prototype.bind.call(authorize, injected) : null,
    pushVaultKey: snapshotVaultKey(read("pushVaultKey")),
  });
  // Present means a VALID snapshotted provider, not mere
  // presence of an object the module would refuse at access.
  const providerPresent = Object.freeze({
    mls: provider.mlsLibrary !== null,
    media: provider.mediaObjectStore !== null &&
      provider.mediaAuthorize !== null,
    push: provider.pushVaultKey !== null,
    calling: true, // pure validators; TURN minting is calls.mjs (B43-C)
  });

  const gateOpen = (kind) => {
    if (!(mode === "lab" ||
        (mode === "staging" && syntheticAck === true)))
      return false;
    try {
      // B46-C: read flags.enabled exactly once per probe; the
      // typeof check and the call must see the same function.
      // B62-C: array/function flags container carrying enabled
      // opened the gate; only a plain flags object may.
      const enabled = flags && typeof flags === "object" &&
          !Array.isArray(flags) ? flags.enabled : null;
      // B51-C: intrinsic call -- enabled's own call could
      // return true for a flag that is off.
      return typeof enabled === "function" &&
        Function.prototype.call.call(
          enabled, flags, B37_SEAM_FLAGS[kind]) === true;
    } catch { return false; }
  };
  const requireGate = (kind) => { if (!gateOpen(kind)) unavailable(); };

  // Wrap every function on the constructed module so each call
  // re-probes the gate (kill switch on flag flip); non-function
  // markers (synthetic:true) are copied. Facade is frozen.
  const facade = (kind, instance) => Object.freeze(
    Object.fromEntries(Object.entries(instance).map(([name, value]) =>
      [name, typeof value === "function"
        ? (...args) => { requireGate(kind); return value(...args); }
        : value])));

  const builders = {
    async mls() {
      const { mlsGroupLifecycle } = await import("./mls-adapter.mjs");
      const instance = mlsGroupLifecycle(
        { enabled: true, library: provider.mlsLibrary });
      // Adapter constructs disabled without a valid reviewed
      // library; never hand that out as if MLS were available.
      if (instance.status().enabled !== true) unavailable();
      return instance;
    },
    async media() {
      const { mediaGrants } = await import("./media-grants.mjs");
      return mediaGrants({ enabled: true, mode,
        objectStore: provider.mediaObjectStore,
        authorize: provider.mediaAuthorize });
    },
    async push() {
      const { pushTokenVault } = await import("./push-vault.mjs");
      return pushTokenVault(
        { enabled: true, mode, key: provider.pushVaultKey });
    },
    async calling() {
      const { validateIceCandidate, validateSdp,
        validateSignalPayload, validateIceServers } =
        await import("./webrtc-signaling.mjs");
      return { synthetic: true, validateIceCandidate, validateSdp,
        validateSignalPayload, validateIceServers };
    },
  };

  const cache = new Map(); // kind -> Promise<frozen facade>
  const access = async (kind) => {
    if (!gateOpen(kind)) {
      cache.delete(kind); // flip off = restart semantics
      unavailable();
    }
    if (!cache.has(kind)) {
      const pending = builders[kind]()
        .then((instance) => facade(kind, instance));
      cache.set(kind, pending);
      // A failed construction (provider absent/invalid) must not
      // poison the cache; a later gated access retries cleanly.
      pending.catch(() => {
        if (cache.get(kind) === pending) cache.delete(kind);
      });
    }
    return cache.get(kind);
  };

  return Object.freeze({
    synthetic: true,
    status: () => Object.freeze({
      synthetic: true,
      production: false,
      kinds: Object.freeze(Object.fromEntries(
        Object.keys(B37_SEAM_FLAGS).map((kind) => [kind,
          Object.freeze({
            flag: B37_SEAM_FLAGS[kind],
            gateOpen: gateOpen(kind),
            providerPresent: providerPresent[kind],
            constructed: cache.has(kind),
          })]))),
    }),
    mls: () => access("mls"),
    media: () => access("media"),
    push: () => access("push"),
    calling: () => access("calling"),
  });
}
