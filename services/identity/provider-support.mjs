// Small shared OIDC/identity utilities. Provider discovery and verification
// must not import the legacy SQLite/browser delivery store into the network
// process. Preserve the shared Rejected class and public store exports.
import { createHash, randomBytes } from "node:crypto";
export const secret = () => randomBytes(32).toString("base64url");
export const digest = (x) => createHash("sha256").update(x).digest("base64url");
export class Rejected extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
export function check(ok, status = 403, code = "unavailable") {
  if (!ok) throw new Rejected(status, code);
}
