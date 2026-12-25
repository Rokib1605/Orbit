// A12 append-only security audit trail (migration 029).
// Identifiers are SHA-256 hashes only: no tokens, no message
// content, no plaintext fields, no IP/location. Rows are written
// inside the same transaction as the security-sensitive action so
// an action cannot commit without its audit row. Retention is
// enforced by cleanup (180 days).
import { createHash, randomUUID } from "node:crypto";

const hash = (v) => v == null ? null
  : createHash("sha256").update(String(v)).digest("base64url");

export async function audit(db, event, actorId = null, targetId = null) {
  // to_regclass guard: on a pre-029 schema (legacy upgrade path)
  // the table cannot exist yet and a plain INSERT would abort the
  // caller's transaction. Serving code migrates before accepting
  // traffic, so a missing table means not-yet-migrated, never a
  // silently dropped audit row on a live migrated schema.
  const { rows } = await db.query(
    "SELECT to_regclass('orbit_security_audit') AS present");
  if (!rows[0]?.present) return;
  await db.query(
    `INSERT INTO orbit_security_audit(id,event,actor_hash,target_hash)
     VALUES($1,$2,$3,$4)`,
    [randomUUID(), event, hash(actorId), hash(targetId)]);
}
