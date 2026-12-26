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
      // REV-05R merge of fix-batch + REV-05 retention: expired
      // never-ended families are counted separately first, then the
      // fix-batch clause reaps long-ended sessions (keeping its
      // expired-family arm as batch-overflow cover). counts.sessions
      // is the total reaped, counts.sessionsExpired the expired
      // subset; refresh rows cascade via ON DELETE CASCADE.
      counts.sessionsExpired = await del(
        `DELETE FROM orbit_sessions WHERE id IN (
           SELECT id FROM orbit_sessions
           WHERE ended_at IS NULL AND expires_at < $1 LIMIT $2)`,
        [cut(30), batch]);
      counts.sessions = counts.sessionsExpired + await del(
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
      // REV-05 retention completion. Migration 029 prepared these
      // columns and delivery already serves NULL-envelope events as
      // hidden stubs, but cleanup never performed the minimization:
      // deleted content, poll plaintext and meetup plaintext were
      // retained forever. All statements are bounded + idempotent.
      // B-F9: compact original + edit envelopes 30 days after the
      // delete tombstone. Row/seq/kind stay; cursors keep no holes.
      counts.eventsCompacted = await del(
        `UPDATE orbit_events e SET envelope=NULL, compacted_at=$1
         WHERE e.id IN (
           SELECT e2.id FROM orbit_events e2
           JOIN orbit_events d ON d.room_id=e2.room_id
             AND d.kind='delete' AND d.created_at < $2
             AND (d.target=e2.id OR d.target=e2.target)
           WHERE e2.kind IN ('message','edit')
             AND e2.envelope IS NOT NULL LIMIT $3)`,
        [new Date(now), cut(30), batch]);
      // B-F5: closed polls past 180 days lose question/options
      // plaintext; votes/counts shape stays (options served as []).
      counts.pollsMinimized = await del(
        `UPDATE orbit_polls SET question=NULL, options=NULL
         WHERE id IN (SELECT id FROM orbit_polls
           WHERE question IS NOT NULL
             AND COALESCE(closed_at, closes_at) < $1 LIMIT $2)`,
        [cut(180), batch]);
      // B-F4: past/cancelled meetups past 180 days lose title/
      // location plaintext. List only serves upcoming meetups, so
      // no client shape changes; idempotent-create replay after
      // minimization reports id_conflict instead of resurrecting it.
      counts.meetupsMinimized = await del(
        `UPDATE orbit_meetups SET title=NULL, location=NULL
         WHERE id IN (SELECT id FROM orbit_meetups
           WHERE (title IS NOT NULL OR location IS NOT NULL)
             AND COALESCE(cancelled_at, starts_at) < $1 LIMIT $2)`,
        [cut(180), batch]);
      // (sessionsExpired reaped above with counts.sessions.)
      // Used refresh hashes older than 30 days (family life is
      // 24 h; reuse detection only needs the live window).
      counts.refreshUsed = await del(
        `DELETE FROM orbit_refresh WHERE hash IN (
           SELECT hash FROM orbit_refresh
           WHERE used_at IS NOT NULL AND used_at < $1 LIMIT $2)`,
        [cut(30), batch]);
      // Settled reminder jobs 30 days after their fire time.
      counts.reminderJobs = await del(
        `DELETE FROM orbit_reminder_jobs WHERE job_id IN (
           SELECT job_id FROM orbit_reminder_jobs
           WHERE status IN ('sent','skipped') AND at < $1 LIMIT $2)`,
        [cut(30), batch]);
      // Completed MLS rekey queue rows 90 days after creation;
      // the commit ledger remains the forensic record.
      counts.rekeyDone = await del(
        `DELETE FROM orbit_mls_rekey_queue WHERE id IN (
           SELECT id FROM orbit_mls_rekey_queue
           WHERE status='done' AND created_at < $1 LIMIT $2)`,
        [cut(90), batch]);
      // Expired/deleted attachment metadata rows 90 days after
      // expiry, once no grant rows reference them (grants are
      // pruned above on their own shorter schedule).
      counts.attachmentRows = await del(
        `DELETE FROM orbit_attachments WHERE id IN (
           SELECT a.id FROM orbit_attachments a
           WHERE a.status IN ('expired','deleted')
             AND a.expires_at < $1
             AND NOT EXISTS (SELECT 1 FROM orbit_attachment_grants g
               WHERE g.attachment_id=a.id)
           LIMIT $2)`,
        [cut(90), batch]);
      return counts;
    });
  }
  return { runOnce };
}
