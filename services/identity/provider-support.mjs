// B76 reconciliation shim. Foundation (REV14-17) extracted
// secret/digest/Rejected/check from store.mjs into this module so
// provider discovery/verification need not import the legacy
// SQLite/browser delivery store; backend B75-B independently
// extracted the same helpers into errors.mjs, with a hardened
// digest() that rejects non-string/non-Uint8Array input instead
// of throwing a raw createHash TypeError. Two definitions would
// mean two Rejected classes and broken instanceof across the
// boundary, so errors.mjs is the single canonical implementation
// and this foundation import path re-exports it verbatim.
export { secret, digest, Rejected, check } from "./errors.mjs";
