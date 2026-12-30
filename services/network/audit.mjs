// A12 append-only security audit trail (migration 029).
// Identifiers are SHA-256 hashes only: no tokens, no message
// content, no plaintext fields, no IP/location. Rows are written
// inside the same transaction as the security-sensitive action so
// an action cannot commit without its audit row. Retention is
// enforced by cleanup (180 days).
import { createHash, randomUUID } from "node:crypto";

const hash = (v) => v == null ? null
  : createHash("sha256").update(v).digest("base64url");
// B23-B AS1: mirror the migration-030 CHECK in code. An unknown
// event previously reached the INSERT and aborted the caller's
// whole transaction with an opaque constraint error (the action
// the audit row was protecting could not commit), and a
// non-string id String()-coerced ("[object Object]", 123 vs
// "123") so distinct actors collided on one hash. Refuse both
// before any query; callers pass fixed events and uuid ids.
const EVENTS = new Set(["device_revoked", "logout_all",
  "refresh_reuse", "session_issued", "device_added",
  "device_approval_requested", "device_approval_decided",
  "refresh_grace", "session_evicted"]);
const idOk = (v) => v == null ||
  (typeof v === "string" && v.length >= 1 && v.length <= 128);

export async function audit(db, event, actorId = null, targetId = null) {
  if (!EVENTS.has(event) || !idOk(actorId) || !idOk(targetId))
    throw new Error("invalid_audit_event_or_id");
  // to_regclass guard: on a pre-029 schema (legacy upgrade path)
  // the table cannot exist yet and a plain INSERT would abort the
  // caller's transaction. Serving code migrates before accepting
  // traffic, so a missing table means not-yet-migrated, never a
  // silently dropped audit row on a live migrated schema.
  const { rows } = await db.query(
    "SELECT to_regclass('orbit_security_audit') AS present");
  // B27-B AW1: an empty/malformed guard result read as "table
  // absent" and the audit row was silently dropped while the
  // protected action committed. Only present === null is the
  // pre-029 absent table; a name/oid is present; anything else
  // is a broken adapter and fails the transaction closed.
  const present = Array.isArray(rows) && rows.length === 1 &&
    rows[0] && typeof rows[0] === "object" ? rows[0].present : undefined;
  if (present === null) return;
  if (!((typeof present === "string" && present.length > 0) ||
      (Number.isSafeInteger(present) && present > 0)))
    throw new Error("audit_table_check_failed");
  await db.query(
    `INSERT INTO orbit_security_audit(id,event,actor_hash,target_hash)
     VALUES($1,$2,$3,$4)`,
    [randomUUID(), event, hash(actorId), hash(targetId)]);
}
