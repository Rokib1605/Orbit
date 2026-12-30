// B75-B shared IdP helpers: the rejection type and small
// crypto helpers shared by provider.mjs (production) and the
// lab-only store/fixture/server. Extracted from store.mjs so
// the production import graph (enrollment -> provider) no
// longer pulls node:sqlite or the alpha lab modules through
// a single `check` import. store.mjs re-exports these names
// unchanged for lab/test callers.
import { createHash, randomBytes } from "node:crypto";

export const secret = () => randomBytes(32).toString("base64url");
// B48-C: digest() of a missing/non-string value (fixture token
// body without code_verifier) threw a raw createHash TypeError.
export const digest = (x) => {
  if (typeof x !== "string" && !(x instanceof Uint8Array))
    throw new Rejected(400, "invalid_request");
  return createHash("sha256").update(x).digest("base64url");
};
export class Rejected extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
export function check(ok, status = 403, code = "unavailable") {
  if (!ok) throw new Rejected(status, code);
}
