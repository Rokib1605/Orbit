// MB15 retention cleanup. Deletes only expired or long-ended
// operational rows in bounded batches. Message events, membership,
// accounts and devices are never deleted here. Each statement is
// idempotent and safe to run from multiple workers.
const DAY = 86400_000;
export function databaseCleanup(database, clock = Date.now) {
  async function runOnce({ batch = 500 } = {}) {
    if (!Number.isInteger(batch) || batch < 1 || batch > 5000)
      throw new Error("invalid batch");
    const now = clock();
    const cut = (days) => new Date(now - days * DAY);
    return database.transaction(async (db) => {
      const del = async (sql, params) =>
        (await db.query(sql, params)).rowCount ?? 0;
      const counts = {};
      counts.refresh = await del(
        `DELETE FROM orbit_refresh WHERE hash IN (
           SELECT r.hash FROM orbit_refresh r
           JOIN orbit_sessions s ON s.id=r.session_id
           WHERE s.ended_at IS NOT NULL AND s.ended_at < $1 LIMIT $2)`,
        [cut(30), batch]);
      // Sessions are reaped when long-ended OR past their family
      // expiry (an expired-but-never-ended session is dead state;
      // its orbit_refresh rows cascade via ON DELETE CASCADE, so
      // the refresh clause above only needs the ended case).
      counts.sessions = await del(
        `DELETE FROM orbit_sessions WHERE id IN (
           SELECT id FROM orbit_sessions
           WHERE (ended_at IS NOT NULL AND ended_at < $1)
              OR expires_at < $1 LIMIT $2)`,
        [cut(30), batch]);
      counts.invites = await del(
        `DELETE FROM orbit_invites WHERE hash IN (
           SELECT hash FROM orbit_invites WHERE expires_at < $1 LIMIT $2)`,
        [new Date(now), batch]);
      counts.keyPackages = await del(
        `DELETE FROM orbit_mls_key_packages WHERE id IN (
           SELECT id FROM orbit_mls_key_packages
           WHERE expires_at < $1 OR (consumed_at IS NOT NULL AND consumed_at < $2)
           LIMIT $3)`,
        [new Date(now), cut(7), batch]);
      // REV-03: claimed welcomes survive the 10-minute redelivery
      // grace (REV-02); deleting on first claim defeated crash
      // recovery if the worker ticked inside the grace window.
      counts.welcomes = await del(
        `DELETE FROM orbit_mls_welcomes WHERE id IN (
           SELECT id FROM orbit_mls_welcomes
           WHERE expires_at < $1
              OR (claimed_at IS NOT NULL
                  AND claimed_at < $1 - interval '10 minutes')
           LIMIT $2)`,
        [new Date(now), batch]);
      counts.grants = await del(
        `DELETE FROM orbit_attachment_grants WHERE grant_hash IN (
           SELECT grant_hash FROM orbit_attachment_grants
           WHERE expires_at <= $1
              OR (redeemed_at IS NOT NULL AND redeemed_at < $2)
           LIMIT $3)`,
        [new Date(now), cut(1), batch]);
      counts.claimAudit = await del(
        `DELETE FROM orbit_mls_claim_audit WHERE id IN (
           SELECT id FROM orbit_mls_claim_audit
           WHERE claimed_at < $1 LIMIT $2)`,
        [cut(30), batch]);
      counts.pushTokens = await del(
        `DELETE FROM orbit_push_tokens WHERE (device_id,provider) IN (
           SELECT device_id,provider FROM orbit_push_tokens
           WHERE updated_at < $1 LIMIT $2)`,
        [cut(90), batch]);
      // REV-04 A12/B-F6 retention: security audit hashes 180 days;
      // settled scheduled jobs (envelope already nulled) 30 days.
      counts.audit = await del(
        `DELETE FROM orbit_security_audit WHERE id IN (
           SELECT id FROM orbit_security_audit WHERE at < $1 LIMIT $2)`,
        [cut(180), batch]);
      counts.scheduledSettled = await del(
        `DELETE FROM orbit_scheduled WHERE id IN (
           SELECT id FROM orbit_scheduled
           WHERE settled_at IS NOT NULL AND settled_at < $1 LIMIT $2)`,
        [cut(30), batch]);
      counts.attachments = await del(
        `UPDATE orbit_attachments SET status='expired'
         WHERE id IN (SELECT id FROM orbit_attachments
           WHERE status IN ('pending','ready') AND expires_at < $1 LIMIT $2)`,
        [new Date(now), batch]);
      return counts;
    });
  }
  return { runOnce };
}
