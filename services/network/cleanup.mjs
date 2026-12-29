// MB15 retention cleanup. Deletes only expired or long-ended
// operational rows in bounded batches. Message events, membership,
// accounts and devices are never deleted here. Each statement is
// idempotent and safe to run from multiple workers.
//
// REV-07A: the old single all-or-nothing transaction held row
// locks for every section until the end (and one slow/failing
// section rolled back all retention). Now each section runs in
// its own bounded transaction, in the original statement order,
// with the original count keys. Sections that depend on each
// other (poll minimization -> vote drop, meetup minimization ->
// RSVP drop, refresh/session reaping) stay in one section.
// Multi-worker collision: each section transaction first takes
// pg_try_advisory_xact_lock(246187110) (new namespace; 101-109
// are migrate/graph/account-device/identity/thumbprint/activity/
// scheduled/poll-room/session-issue). A worker that loses the
// try-lock skips that section (its count keys stay 0 and the
// section name is listed in the additive counts.skipped), so two
// cleanups never contend on the same rows; sections may be split
// across workers and a skipped section is simply done by the
// winner or the next tick. A session-level lock held across
// sections was rejected: database.transaction() may use a
// different pooled connection per section, so an unlock could
// land on the wrong connection and leak the lock.
// A failing section rolls back only itself; remaining sections
// still run, then the first error is rethrown with
// error.cleanupCounts / error.cleanupFailed attached so the
// worker tick still fails visibly and the next tick retries the
// failed section idempotently.
import { pruneMlsRetention } from "./mls.mjs";
const DAY = 86400_000;

// REV-08A: mlsRetention = { enabled, retentionDays, dryRun }
// wires pruneMlsRetention in as the last cleanup section.
// Default (null / enabled !== true): section absent, nothing
// pruned, counts.mlsRetention reports the disabled shape.
// Enabled requires an owner-set retentionDays (integer
// 30..3650, never defaulted — construction throws without
// it, config.mjs enforces the same for the env path) and
// defaults to dry-run; only dryRun === false deletes.
export function databaseCleanup(database, clock = Date.now,
  options = {}) {
  // B54-C: options were destructured in the signature, so a
  // throwing mlsRetention getter crashed construction raw;
  // database.transaction was re-read per section (swapping it
  // after wiring retargeted every deletion section, verified)
  // and a non-function/throwing clock crashed runOnce raw
  // instead of the pinned invalid-clock refusal. Snapshot +
  // pin exactly once (intrinsic bind); unreadable wiring
  // refuses construction / the tick, deleting nothing.
  let mlsRetention = null;
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options))
      throw new Error("cleanup options must be an object");
    mlsRetention = options.mlsRetention ?? null;
  } catch (e) {
    if (e?.message === "cleanup options must be an object") throw e;
    throw new Error("cleanup options must be readable");
  }
  let transact = null;
  try {
    // B63-C: array/function database pinned its transaction.
    const fn = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof fn === "function")
      transact = Function.prototype.bind.call(fn, database);
  } catch { transact = null; }
  const clockFn = typeof clock === "function" ? clock : null;
  clock = () => {
    if (!clockFn) return NaN;
    try { const v = clockFn(); return typeof v === "number" ? v : NaN; }
    catch { return NaN; }
  };
  // REV-15 adversarial: snapshot the policy once. The object
  // was retained and retentionDays/dryRun re-read on every
  // tick, so a getter/mutation after construction could arm
  // real pruning (dryRun true -> false) or shrink the
  // validated retention window without re-validation here.
  let mls = null;
  try {
    // B63-C: array/function policy armed MLS pruning.
    mls = mlsRetention && typeof mlsRetention === "object" &&
        !Array.isArray(mlsRetention) ? {
      enabled: mlsRetention.enabled === true,
      retentionDays: mlsRetention.retentionDays,
      dryRun: mlsRetention.dryRun,
    } : null;
  } catch { throw new Error("mlsRetention wiring must be readable"); }
  const mlsEnabled = mls?.enabled === true;
  if (mlsEnabled && !(Number.isInteger(mls.retentionDays) &&
      mls.retentionDays >= 30 &&
      mls.retentionDays <= 3650))
    throw new Error("mlsRetention.retentionDays must be an integer " +
      "30..3650 (owner-set, never defaulted)");
  async function runOnce(runOptions = {}) {
    let batch;
    try {
      batch = runOptions?.batch;
      if (batch === undefined) batch = 500;
    } catch { batch = NaN; }
    if (!Number.isInteger(batch) || batch < 1 || batch > 5000)
      throw new Error("invalid batch");
    if (!transact) throw new Error("cleanup database unavailable");
    const now = clock();
    // B2-B W6: non-finite clock made every cutoff Invalid Date
    // and each section failed opaquely; refuse up front.
    if (!Number.isFinite(now)) throw new Error("invalid clock");
    // B7-B AC1: a JS clock stepped FORWARD (then corrected, or
    // simply ahead of the database) made every cutoff future-
    // dated, so one tick irreversibly deleted live invites,
    // grants, key packages and welcomes and minimized live
    // poll/meetup plaintext (verified: a +10y clock deleted an
    // invite with 10 minutes of life left). The database clock
    // stamps the rows being reaped, so it is the reference: a
    // JS clock more than 5 minutes ahead of it refuses the
    // whole tick (retention is delayed, never destructive).
    // A JS clock BEHIND the database only deletes less, and
    // synthetic tests drive past clocks deliberately, so only
    // the future direction is guarded. A stub database that
    // returns no db_now cannot prove skew and proceeds (real
    // PostgreSQL/PGlite always return the timestamp).
    const dbNow = await transact(async (db) => {
      const { rows } = await db.query(
        "SELECT clock_timestamp() AS db_now");
      return +rows[0]?.db_now;
    });
    if (Number.isFinite(dbNow) && now - dbNow > 300_000)
      throw new Error("invalid clock: ahead of database clock");
    const cut = (days) => new Date(now - days * DAY);
    // Original count keys, in original order, plus additive
    // skipped (section names another cleanup was running).
    const counts = {
      refresh: 0, sessionsExpired: 0, sessions: 0, invites: 0,
      keyPackages: 0, welcomes: 0, grants: 0, claimAudit: 0,
      pushTokens: 0, audit: 0, scheduledSettled: 0, attachments: 0,
      eventsCompacted: 0, pollsMinimized: 0, pollVotes: 0,
      meetupsMinimized: 0, meetupRsvps: 0, fairMeetsExpired: 0,
      digestChangesExpired: 0, digestCursorsExpired: 0,
      coversExpired: 0, coverAuditExpired: 0,
      circleCheckinsExpired: 0, circleDeclinedExpired: 0,
      focusSessionsExpired: 0, pulsesExpired: 0,
      echoAnswersExpired: 0, thoughtConsentsExpired: 0,
      blindCommitsExpired: 0, blindRoundsReaped: 0,
      teleportExpired: 0, teleportReaped: 0,
      touchesExpired: 0, watchExpired: 0, watchReaped: 0,
      ghostExpired: 0, ghostReaped: 0, wishesExpired: 0,
      doubleLockReaped: 0,
      messageLayersReaped: 0, vaultPoliciesReaped: 0,
      memoryReaped: 0, memorySearchReaped: 0,
      glossaryReaped: 0, draftsExpired: 0,
      draftsReaped: 0,
      switchExpired: 0, switchReaped: 0,
      saidExpired: 0, saidReaped: 0,
      jokeReaped: 0, micExpired: 0, micReaped: 0,
      minuteExpired: 0, minuteFinished: 0,
      minuteReaped: 0, tableExpired: 0, tableReaped: 0,
      refreshUsed: 0,
      reminderJobs: 0, rekeyDone: 0, attachmentRows: 0,
      closedRoomPrefs: 0,
      // Additive REV-08A: pruneMlsRetention result, or the
      // disabled shape when the flag is off (the common case).
      mlsRetention: mlsEnabled ? null
        : { enabled: false, dryRun: true,
            retentionDays: mls?.retentionDays ?? null,
            cutoff: null, candidateGroups: 0,
            excludedPendingRekeyGroups: 0,
            counts: { groups: 0, members: 0, commits: 0, welcomes: 0,
              rekeyQueue: 0, keyPackages: 0, claimAudit: 0 } },
      skipped: [],
    };
    const sections = [
      ["sessions", async (del) => {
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
                OR (ended_at IS NULL AND expires_at < $1) LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["invites", async (del) => {
        // B27-B AW3: AG1 reaped future-dated invites only on the
        // issuer's next invite(); cleanup deleted expired rows
        // only, so a code minted under a stepped-forward clock
        // (and its cancelled-invite rows, cascading only with
        // the invite) was retained for years. Remaining life
        // beyond the 10-minute TTL (+60 s skew, as relationships)
        // is a broken clock, never an acceptable code: reap it.
        counts.invites = await del(
          `DELETE FROM orbit_invites WHERE hash IN (
             SELECT hash FROM orbit_invites
             WHERE expires_at < $1 OR expires_at > $3 LIMIT $2)`,
          [new Date(now), batch, new Date(now + 11 * 60_000)]);
      }],
      ["keyPackages", async (del) => {
        // B30-B AZ6: AW3 reaped future-dated invites; the
        // other short-lived tables kept stepped-clock rows
        // for years (only past expiry deleted) although
        // claim/redeem refuse remaining life beyond the
        // whole TTL (+60 s skew). Reap those too (welcomes
        // and grants below, same bounds as their readers).
        counts.keyPackages = await del(
          `DELETE FROM orbit_mls_key_packages WHERE id IN (
             SELECT id FROM orbit_mls_key_packages
             WHERE expires_at < $1 OR expires_at > $4
                OR (consumed_at IS NOT NULL AND consumed_at < $2)
             LIMIT $3)`,
          [new Date(now), cut(7), batch,
           new Date(now + 30 * DAY + 60_000)]);
      }],
      ["welcomes", async (del) => {
        // REV-03: claimed welcomes survive the 10-minute redelivery
        // grace (REV-02); deleting on first claim defeated crash
        // recovery if the worker ticked inside the grace window.
        counts.welcomes = await del(
          `DELETE FROM orbit_mls_welcomes WHERE id IN (
             SELECT id FROM orbit_mls_welcomes
             WHERE expires_at < $1 OR expires_at > $3
                OR (claimed_at IS NOT NULL
                    AND claimed_at < $1 - interval '10 minutes')
             LIMIT $2)`,
          [new Date(now), batch,
           new Date(now + 7 * DAY + 60_000)]);
      }],
      ["grants", async (del) => {
        counts.grants = await del(
          `DELETE FROM orbit_attachment_grants WHERE grant_hash IN (
             SELECT grant_hash FROM orbit_attachment_grants
             WHERE expires_at <= $1 OR expires_at > $4
                OR (redeemed_at IS NOT NULL AND redeemed_at < $2)
             LIMIT $3)`,
          [new Date(now), cut(1), batch,
           new Date(now + 6 * 60_000)]);
      }],
      ["claimAudit", async (del) => {
        counts.claimAudit = await del(
          `DELETE FROM orbit_mls_claim_audit WHERE id IN (
             SELECT id FROM orbit_mls_claim_audit
             WHERE claimed_at < $1 LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["pushTokens", async (del) => {
        counts.pushTokens = await del(
          `DELETE FROM orbit_push_tokens WHERE (device_id,provider) IN (
             SELECT device_id,provider FROM orbit_push_tokens
             WHERE updated_at < $1 LIMIT $2)`,
          [cut(90), batch]);
      }],
      ["audit", async (del) => {
        // REV-04 A12/B-F6 retention: security audit hashes 180 days;
        // settled scheduled jobs (envelope already nulled) 30 days.
        counts.audit = await del(
          `DELETE FROM orbit_security_audit WHERE id IN (
             SELECT id FROM orbit_security_audit WHERE at < $1 LIMIT $2)`,
          [cut(180), batch]);
      }],
      ["scheduledSettled", async (del) => {
        counts.scheduledSettled = await del(
          `DELETE FROM orbit_scheduled WHERE id IN (
             SELECT id FROM orbit_scheduled
             WHERE settled_at IS NOT NULL AND settled_at < $1 LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["attachments", async (del) => {
        counts.attachments = await del(
          `UPDATE orbit_attachments SET status='expired'
           WHERE id IN (SELECT id FROM orbit_attachments
             WHERE status IN ('pending','ready') AND expires_at < $1 LIMIT $2)`,
          [new Date(now), batch]);
      }],
      ["eventsCompacted", async (del) => {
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
             WHERE e2.kind IN
              ('message','edit','interactive',
               'interactive_result')
               AND e2.envelope IS NOT NULL LIMIT $3)`,
          [new Date(now), cut(30), batch]);
      }],
      ["polls", async (del) => {
        // B-F5: closed polls past 180 days lose question/options
        // plaintext; votes/counts shape stays (options served as []).
        // B19-B AO1: COALESCE fell through to created_at, so an
        // open-ended poll (closes_at/closed_at both NULL -- open
        // and votable forever in polls.mjs) older than 180 days
        // was minimized and its votes dropped while still open.
        // Only a poll that actually closed (explicitly or by
        // deadline) 180+ days ago minimizes; both-NULL never does.
        counts.pollsMinimized = await del(
          `UPDATE orbit_polls SET question=NULL, options=NULL
           WHERE id IN (SELECT id FROM orbit_polls
             WHERE question IS NOT NULL
               AND COALESCE(closed_at, closes_at) < $1 LIMIT $2)`,
          [cut(180), batch]);
        // REV-06 CL-2: minimization must also drop per-account vote /
        // RSVP rows for already-minimized polls/meetups, not keep
        // who-voted-how / who-attended forever behind nulled text.
        counts.pollVotes = await del(
          `DELETE FROM orbit_poll_votes WHERE (poll_id,account_id) IN (
             SELECT v.poll_id,v.account_id FROM orbit_poll_votes v
             JOIN orbit_polls p ON p.id=v.poll_id
             WHERE p.question IS NULL
               AND COALESCE(p.closed_at, p.closes_at) < $1 LIMIT $2)`,
          [cut(180), batch]);
      }],
      ["meetups", async (del) => {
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
        counts.meetupRsvps = await del(
          `DELETE FROM orbit_meetup_rsvps WHERE (meetup_id,account_id) IN (
             SELECT r.meetup_id,r.account_id FROM orbit_meetup_rsvps r
             JOIN orbit_meetups m ON m.id=r.meetup_id
             WHERE m.title IS NULL AND m.location IS NULL
               AND COALESCE(m.cancelled_at, m.starts_at) < $1 LIMIT $2)`,
          [cut(180), batch]);
      }],
      ["fairMeets", async (del) => {
        // B43-A (B42-B blocker): comparisons expire at 180 d
        // in fairmeet.mjs but no cleanup section reaped them,
        // so candidate labels + per-account minutes (plaintext
        // metadata) were retained forever past the promised
        // expiry. Tombstone like cancel: delete reports +
        // candidates, stamp cancelled_at, keep only ids.
        // Future-dated rows are NOT reaped here (a JS clock
        // behind the DB would make live rows look future);
        // fairmeet.mjs refuses them and creator cancel deletes.
        const expired = `SELECT id FROM orbit_fairmeets
             WHERE cancelled_at IS NULL AND created_at < $1
             ORDER BY created_at, id LIMIT $2`;
        await del(`DELETE FROM orbit_fairmeet_reports
           WHERE fairmeet_id IN (${expired})`, [cut(180), batch]);
        await del(`DELETE FROM orbit_fairmeet_candidates
           WHERE fairmeet_id IN (${expired})`, [cut(180), batch]);
        counts.fairMeetsExpired = await del(
          `UPDATE orbit_fairmeets SET cancelled_at=$3
           WHERE id IN (${expired})`,
          [cut(180), batch, new Date(now)]);
      }],
      ["digest", async (del) => {
        // B44-B F30: change log retained <=180 days (meetup/
        // poll minimisation parity); issued cursors expire on
        // the same horizon (an expired cursor is cursor_ahead,
        // client re-baselines). Ack state is kept: it is one
        // row per account and deleting it would re-baseline
        // silently. Future-dated rows are not reaped (a JS
        // clock behind the DB makes live rows look future).
        counts.digestChangesExpired = await del(
          `DELETE FROM orbit_digest_changes WHERE seq IN (
             SELECT seq FROM orbit_digest_changes
             WHERE at < $1 ORDER BY at, seq LIMIT $2)`,
          [cut(180), batch]);
        counts.digestCursorsExpired = await del(
          `DELETE FROM orbit_digest_cursors WHERE id IN (
             SELECT id FROM orbit_digest_cursors
             WHERE created_at < $1 ORDER BY created_at, id
             LIMIT $2)`,
          [cut(180), batch]);
      }],
      ["covers", async (del) => {
        // B45-B F32: covers + append-only audit retained
        // <=180 days from creation (meetup minimisation
        // parity; an active cover lasts <=30 d, so anything
        // this old is terminal). Audit first (FK), then rows.
        // Future-dated rows are not reaped (digest parity).
        counts.coverAuditExpired = await del(
          `DELETE FROM orbit_cover_audit WHERE seq IN (
             SELECT a.seq FROM orbit_cover_audit a
             JOIN orbit_covers c ON c.id=a.cover_id
             WHERE c.created_at < $1 ORDER BY a.seq LIMIT $2)`,
          [cut(180), batch]);
        counts.coversExpired = await del(
          `DELETE FROM orbit_covers WHERE id IN (
             SELECT c.id FROM orbit_covers c
             WHERE c.created_at < $1 AND NOT EXISTS (
               SELECT 1 FROM orbit_cover_audit a
               WHERE a.cover_id=c.id)
             ORDER BY c.created_at, c.id LIMIT $2)`,
          [cut(180), batch]);
      }],
      ["circles", async (del) => {
        // B46-B F36: check-in history retained <=30 days, then
        // deleted; declined invite rows reaped at 180 days.
        // Circles/memberships themselves persist while they
        // exist (privacy-counted). Future-dated rows not reaped.
        counts.circleCheckinsExpired = await del(
          `DELETE FROM orbit_circle_checkins WHERE id IN (
             SELECT id FROM orbit_circle_checkins
             WHERE at < $1 ORDER BY at, id LIMIT $2)`,
          [cut(30), batch]);
        counts.circleDeclinedExpired = await del(
          `DELETE FROM orbit_circle_members
           WHERE (circle_id, account_id) IN (
             SELECT circle_id, account_id FROM orbit_circle_members
             WHERE state='declined' AND updated_at < $1
             ORDER BY updated_at, circle_id, account_id LIMIT $2)`,
          [cut(180), batch]);
      }],
      ["focus", async (del) => {
        // B47-B F47: focus session rows retained <=90 days
        // from start (daily-limit audit), then deleted. Sky
        // prefs are own prefs retained like mood (no expiry).
        // Future-dated rows are not reaped.
        counts.focusSessionsExpired = await del(
          `DELETE FROM orbit_focus_sessions WHERE id IN (
             SELECT id FROM orbit_focus_sessions
             WHERE started_at < $1 ORDER BY started_at, id
             LIMIT $2)`,
          [cut(90), batch]);
      }],
      ["pulse", async (del) => {
        // B48-B F55: pulse rows retained 30 days, then
        // deleted; the opt-in row is own consent state and
        // persists like a pref. Future-dated rows not reaped.
        counts.pulsesExpired = await del(
          `DELETE FROM orbit_pulses WHERE id IN (
             SELECT id FROM orbit_pulses
             WHERE created_at < $1 ORDER BY created_at, id
             LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["echo", async (del) => {
        // B49-B F46: echo answers (content) retained 30 days,
        // then deleted incl. author-delete tombstones. Future-
        // dated rows not reaped. F15 wrapped consent rows are
        // own consent state and persist like a pref (no expiry
        // section; revoke ends consent).
        counts.echoAnswersExpired = await del(
          `DELETE FROM orbit_echo_answers WHERE id IN (
             SELECT id FROM orbit_echo_answers
             WHERE created_at < $1 ORDER BY created_at, id
             LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["thoughts", async (del) => {
        // B50-B F01: consent rows expire 10 minutes after
        // opt-in; expired rows are reaped (draft text was
        // never persisted, nothing else to delete). Live
        // rows are kept; a JS clock >5 min ahead of the DB
        // already refuses the whole tick above.
        counts.thoughtConsentsExpired = await del(
          `DELETE FROM orbit_thought_consents
           WHERE (room_id, account_id) IN (
             SELECT room_id, account_id
             FROM orbit_thought_consents
             WHERE expires_at <= $1
             ORDER BY expires_at, room_id, account_id
             LIMIT $2)`,
          [new Date(now), batch]);
      }],
      ["blind", async (del) => {
        // B51-B F12: expired live rounds are discarded and
        // their escrow deleted (unrevealed drafts never
        // survive the round), then terminal tombstones
        // older than 30 days are reaped. Live unexpired
        // rounds and fresh tombstones are kept.
        counts.blindCommitsExpired = await del(
          `DELETE FROM orbit_blind_commits
           WHERE round_id IN (
             SELECT id FROM orbit_blind_rounds
             WHERE state IN ('pending','composing')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        await del(
          `UPDATE orbit_blind_rounds
           SET state='discarded', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_blind_rounds
             WHERE state IN ('pending','composing')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.blindRoundsReaped = await del(
          `DELETE FROM orbit_blind_rounds WHERE id IN (
             SELECT id FROM orbit_blind_rounds
             WHERE state IN ('revealed','discarded')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["teleport", async (del) => {
        // B52-B F08: pending handovers past their 60 s
        // expiry are marked expired (token hash retained
        // only in the tombstone), terminal rows reaped at
        // 30 days. F02 pref rows persist like sky prefs
        // (no section).
        counts.teleportExpired = await del(
          `UPDATE orbit_teleport_handovers
           SET state='expired', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_teleport_handovers
             WHERE state='pending' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.teleportReaped = await del(
          `DELETE FROM orbit_teleport_handovers WHERE id IN (
             SELECT id FROM orbit_teleport_handovers
             WHERE state IN ('claimed','cancelled','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["touch", async (del) => {
        // B53-B F16: touches are ephemeral; expired rows
        // (acked or not) are deleted. Opt-in rows persist
        // like prefs (no section).
        counts.touchesExpired = await del(
          `DELETE FROM orbit_touches WHERE id IN (
             SELECT id FROM orbit_touches
             WHERE expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
      }],
      ["watch", async (del) => {
        // B53-B F17: live sessions past 4 h are ended,
        // terminal rows (participants cascade) reaped 30 d.
        counts.watchExpired = await del(
          `UPDATE orbit_watch_sessions
           SET state='ended', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_watch_sessions
             WHERE state='live' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.watchReaped = await del(
          `DELETE FROM orbit_watch_sessions WHERE id IN (
             SELECT id FROM orbit_watch_sessions
             WHERE state='ended' AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["ghost", async (del) => {
        // B53-B F06: expired live ghosts lose their
        // envelope at rest (state expired), terminal
        // tombstones reaped at 30 days.
        counts.ghostExpired = await del(
          `UPDATE orbit_ghost_messages
           SET state='expired', envelope=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_ghost_messages
             WHERE state='live' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.ghostReaped = await del(
          `DELETE FROM orbit_ghost_messages WHERE id IN (
             SELECT id FROM orbit_ghost_messages
             WHERE state IN ('revoked','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["wishes", async (del) => {
        // B53-B F18: wishes past 30-day expiry deleted;
        // cleared cooldown tombstones deleted once both
        // cooldown and expiry have passed (same predicate).
        counts.wishesExpired = await del(
          `DELETE FROM orbit_mutual_wishes WHERE id IN (
             SELECT id FROM orbit_mutual_wishes
             WHERE expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
      }],
      ["memory", async (del) => {
        // B54-B F05: deleted-entry tombstones (text
        // already nulled) reaped 30 d. Opt-in rows
        // persist like prefs (no section).
        counts.memoryReaped = await del(
          `DELETE FROM orbit_memory_entries WHERE id IN (
             SELECT id FROM orbit_memory_entries
             WHERE state='deleted' AND deleted_at < $1
             ORDER BY deleted_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["memorySearch", async (del) => {
        // B54-B F23: deleted saved-search tombstones
        // (query nulled) reaped 30 d.
        counts.memorySearchReaped = await del(
          `DELETE FROM orbit_memory_searches WHERE id IN (
             SELECT id FROM orbit_memory_searches
             WHERE state='deleted' AND deleted_at < $1
             ORDER BY deleted_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["glossary", async (del) => {
        // B54-B F25: deleted glossary tombstones
        // (texts nulled) reaped 30 d.
        counts.glossaryReaped = await del(
          `DELETE FROM orbit_translation_glossary
           WHERE id IN (
             SELECT id FROM orbit_translation_glossary
             WHERE state='deleted' AND deleted_at < $1
             ORDER BY deleted_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["drafts", async (del) => {
        // B54-B F22: expired live drafts lose envelope
        // at rest; terminal tombstones reaped 30 d.
        counts.draftsExpired = await del(
          `UPDATE orbit_draft_handovers
           SET state='expired', envelope=NULL,
               terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_draft_handovers
             WHERE state='live' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.draftsReaped = await del(
          `DELETE FROM orbit_draft_handovers WHERE id IN (
             SELECT id FROM orbit_draft_handovers
             WHERE state IN ('claimed','cancelled','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["switch", async (del) => {
        // B55-B F28: expired open proposals lose their
        // private votes; terminal tombstones reaped 30 d.
        await del(
          `DELETE FROM orbit_switch_votes
           WHERE proposal_id IN (
             SELECT id FROM orbit_switch_proposals
             WHERE state='open' AND expires_at <= $1)`,
          [new Date(now)]);
        counts.switchExpired = await del(
          `UPDATE orbit_switch_proposals
           SET state='expired', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_switch_proposals
             WHERE state='open' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.switchReaped = await del(
          `DELETE FROM orbit_switch_proposals WHERE id IN (
             SELECT id FROM orbit_switch_proposals
             WHERE state IN ('switched','cancelled','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["said", async (del) => {
        // B55-B F35: expired live sessions lose quotes +
        // guesses (session-only results); terminal
        // tombstones reaped 30 d (participants cascade).
        await del(
          `DELETE FROM orbit_said_guesses
           WHERE session_id IN (
             SELECT id FROM orbit_said_sessions
             WHERE state IN ('collecting','playing')
               AND expires_at <= $1)`,
          [new Date(now)]);
        await del(
          `DELETE FROM orbit_said_quotes
           WHERE session_id IN (
             SELECT id FROM orbit_said_sessions
             WHERE state IN ('collecting','playing')
               AND expires_at <= $1)`,
          [new Date(now)]);
        counts.saidExpired = await del(
          `UPDATE orbit_said_sessions
           SET state='expired', phase=NULL,
               current_quote_id=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_said_sessions
             WHERE state IN ('collecting','playing')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.saidReaped = await del(
          `DELETE FROM orbit_said_sessions WHERE id IN (
             SELECT id FROM orbit_said_sessions
             WHERE state IN ('finished','ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["joke", async (del) => {
        // B55-B F33: withdrawn tombstones (term/meaning
        // already nulled) reaped 30 d.
        counts.jokeReaped = await del(
          `DELETE FROM orbit_joke_entries WHERE id IN (
             SELECT id FROM orbit_joke_entries
             WHERE state='withdrawn' AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["mic", async (del) => {
        // B55-B F34: expired live sessions lose turn
        // notes; terminal tombstones reaped 30 d.
        await del(
          `UPDATE orbit_mic_turns SET note=NULL
           WHERE session_id IN (
             SELECT id FROM orbit_mic_sessions
             WHERE state IN ('lobby','live')
               AND expires_at <= $1)`,
          [new Date(now)]);
        counts.micExpired = await del(
          `UPDATE orbit_mic_sessions
           SET state='expired', current_account=NULL,
               terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_mic_sessions
             WHERE state IN ('lobby','live')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.micReaped = await del(
          `DELETE FROM orbit_mic_sessions WHERE id IN (
             SELECT id FROM orbit_mic_sessions
             WHERE state IN ('finished','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["minute", async (del) => {
        // B56-B F27: live sessions past the 60 s sync
        // window finish, lobby/live past TTL expire;
        // clip tokens nulled either way; terminal
        // tombstones reaped 30 d.
        await del(
          `UPDATE orbit_minute_clips SET token=NULL
           WHERE session_id IN (
             SELECT id FROM orbit_minute_sessions
             WHERE (state='live' AND sync_ends_at <= $1)
                OR (state IN ('lobby','live')
                    AND expires_at <= $1))`,
          [new Date(now)]);
        counts.minuteFinished = await del(
          `UPDATE orbit_minute_sessions
           SET state='finished', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_minute_sessions
             WHERE state='live' AND sync_ends_at <= $1
               AND expires_at > $1
             ORDER BY sync_ends_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.minuteExpired = await del(
          `UPDATE orbit_minute_sessions
           SET state='expired', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_minute_sessions
             WHERE state IN ('lobby','live')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.minuteReaped = await del(
          `DELETE FROM orbit_minute_sessions WHERE id IN (
             SELECT id FROM orbit_minute_sessions
             WHERE state IN ('finished','ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["table", async (del) => {
        // B56-B F29: expired open tables lose notes;
        // terminal tombstones reaped 30 d.
        await del(
          `DELETE FROM orbit_table_notes
           WHERE table_id IN (
             SELECT id FROM orbit_sound_tables
             WHERE state='open' AND expires_at <= $1)`,
          [new Date(now)]);
        counts.tableExpired = await del(
          `UPDATE orbit_sound_tables
           SET state='expired', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_sound_tables
             WHERE state='open' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.tableReaped = await del(
          `DELETE FROM orbit_sound_tables WHERE id IN (
             SELECT id FROM orbit_sound_tables
             WHERE state IN ('closed','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["bluff", async (del) => {
        // B57-B F56: expired live rounds lose votes +
        // statement/truth; terminal tombstones reaped
        // 30 d.
        await del(
          `DELETE FROM orbit_bluff_votes
           WHERE round_id IN (
             SELECT id FROM orbit_bluff_rounds
             WHERE state IN ('open','revealed')
               AND expires_at <= $1)`,
          [new Date(now)]);
        counts.bluffExpired = await del(
          `UPDATE orbit_bluff_rounds
           SET state='expired', statement=NULL,
               truth=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_bluff_rounds
             WHERE state IN ('open','revealed')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.bluffReaped = await del(
          `DELETE FROM orbit_bluff_rounds WHERE id IN (
             SELECT id FROM orbit_bluff_rounds
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["shield", async (del) => {
        // B57-B F40: retention-expired shields lose the
        // body; terminal tombstones reaped 30 d.
        counts.shieldExpired = await del(
          `UPDATE orbit_shield_posts
           SET state='expired', body=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_shield_posts
             WHERE state IN ('sealed','released')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.shieldReaped = await del(
          `DELETE FROM orbit_shield_posts WHERE id IN (
             SELECT id FROM orbit_shield_posts
             WHERE state IN ('withdrawn','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["verse", async (del) => {
        // B58-B: expired live sessions lose child rows, scene=NULL;
        // terminal tombstones reaped 30 d.
        await del(
          `DELETE FROM orbit_verse_scenes
           WHERE session_id IN (
             SELECT id FROM orbit_verse_sessions
             WHERE state='open' AND expires_at <= $1)`,
          [new Date(now)]);
        counts.verseExpired = await del(
          `UPDATE orbit_verse_sessions
           SET state='expired', scene=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_verse_sessions
             WHERE state='open' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.verseReaped = await del(
          `DELETE FROM orbit_verse_sessions WHERE id IN (
             SELECT id FROM orbit_verse_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["fusion", async (del) => {
        // B58-B: expired live sessions lose child rows;
        // terminal tombstones reaped 30 d.
        await del(
          `DELETE FROM orbit_fusion_samples
           WHERE session_id IN (
             SELECT id FROM orbit_fusion_sessions
             WHERE state='open' AND expires_at <= $1)`,
          [new Date(now)]);
        counts.fusionExpired = await del(
          `UPDATE orbit_fusion_sessions
           SET state='expired', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_fusion_sessions
             WHERE state='open' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.fusionReaped = await del(
          `DELETE FROM orbit_fusion_sessions WHERE id IN (
             SELECT id FROM orbit_fusion_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["shot", async (del) => {
        // B58-B: expired live sessions lose child rows, label=NULL;
        // terminal tombstones reaped 30 d.
        await del(
          `DELETE FROM orbit_shot_photos
           WHERE session_id IN (
             SELECT id FROM orbit_shot_sessions
             WHERE state='open' AND expires_at <= $1)`,
          [new Date(now)]);
        counts.shotExpired = await del(
          `UPDATE orbit_shot_sessions
           SET state='expired', label=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_shot_sessions
             WHERE state='open' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.shotReaped = await del(
          `DELETE FROM orbit_shot_sessions WHERE id IN (
             SELECT id FROM orbit_shot_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["mesh", async (del) => {
        // B58-B F42: expired envelopes lose the payload;
        // terminal tombstones reaped 30 d.
        counts.meshExpired = await del(
          `UPDATE orbit_mesh_envelopes
           SET state='expired', payload=NULL,
               terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_mesh_envelopes
             WHERE state IN ('queued','claimed','delivered')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.meshReaped = await del(
          `DELETE FROM orbit_mesh_envelopes WHERE id IN (
             SELECT id FROM orbit_mesh_envelopes
             WHERE state IN ('acked','withdrawn','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["mystery", async (del) => {
        // B58-B: expired live sessions lose child rows;
        // terminal tombstones reaped 30 d.
        await del(
          `DELETE FROM orbit_mystery_posts
           WHERE session_id IN (
             SELECT id FROM orbit_mystery_sessions
             WHERE state='open' AND expires_at <= $1)`,
          [new Date(now)]);
        counts.mysteryExpired = await del(
          `UPDATE orbit_mystery_sessions
           SET state='expired', terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_mystery_sessions
             WHERE state='open' AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.mysteryReaped = await del(
          `DELETE FROM orbit_mystery_sessions WHERE id IN (
             SELECT id FROM orbit_mystery_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["surprise", async (del) => {
        // B59-B F43: expired lose invites, label NULL; reaped 30 d.
        await del(
          `DELETE FROM orbit_surprise_invites
           WHERE session_id IN (
             SELECT id FROM orbit_surprise_sessions
             WHERE state IN ('open','revealed')
               AND expires_at <= $1)`,
          [new Date(now)]);
        counts.surpriseExpired = await del(
          `UPDATE orbit_surprise_sessions
           SET state='expired', label=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_surprise_sessions
             WHERE state IN ('open','revealed') AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.surpriseReaped = await del(
          `DELETE FROM orbit_surprise_sessions WHERE id IN (
             SELECT id FROM orbit_surprise_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["favour", async (del) => {
        // B59-B F39: expired label NULL; reaped 30 d.
        counts.favourExpired = await del(
          `UPDATE orbit_favour_requests
           SET state='expired', label=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_favour_requests
             WHERE state IN ('open','claimed')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.favourReaped = await del(
          `DELETE FROM orbit_favour_requests WHERE id IN (
             SELECT id FROM orbit_favour_requests
             WHERE state IN ('done','cancelled','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["split", async (del) => {
        // B59-B F45: expired label/reasons NULL; 30 d.
        await del(
          `UPDATE orbit_split_trail SET reason=NULL
           WHERE split_id IN (
             SELECT id FROM orbit_split_ledgers
             WHERE state IN ('open','disputed')
               AND expires_at <= $1)`,
          [new Date(now)]);
        counts.splitExpired = await del(
          `UPDATE orbit_split_ledgers
           SET state='expired', label=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_split_ledgers
             WHERE state IN ('open','disputed')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.splitReaped = await del(
          `DELETE FROM orbit_split_ledgers WHERE id IN (
             SELECT id FROM orbit_split_ledgers
             WHERE state IN ('settled','cancelled','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["pact", async (del) => {
        // B59-B F50: expired lose participants; reaped 30 d.
        await del(
          `DELETE FROM orbit_pact_participants
           WHERE session_id IN (
             SELECT id FROM orbit_pact_sessions
             WHERE state IN ('open')
               AND expires_at <= $1)`,
          [new Date(now)]);
        counts.pactExpired = await del(
          `UPDATE orbit_pact_sessions
           SET state='expired', label=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_pact_sessions
             WHERE state IN ('open') AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.pactReaped = await del(
          `DELETE FROM orbit_pact_sessions WHERE id IN (
             SELECT id FROM orbit_pact_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["draw", async (del) => {
        // B59-B F53: expired lose entries; reaped 30 d.
        await del(
          `DELETE FROM orbit_draw_entries
           WHERE session_id IN (
             SELECT id FROM orbit_draw_sessions
             WHERE state IN ('open','revealed')
               AND expires_at <= $1)`,
          [new Date(now)]);
        counts.drawExpired = await del(
          `UPDATE orbit_draw_sessions
           SET state='expired', label=NULL, winner=NULL, transcript_hash=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_draw_sessions
             WHERE state IN ('open','revealed') AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.drawReaped = await del(
          `DELETE FROM orbit_draw_sessions WHERE id IN (
             SELECT id FROM orbit_draw_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["borrow", async (del) => {
        // B59-B F54: expired item NULL; reaped 30 d.
        counts.borrowExpired = await del(
          `UPDATE orbit_borrow_listings
           SET state='expired', item=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_borrow_listings
             WHERE state IN ('listed','claimed','returned')
               AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.borrowReaped = await del(
          `DELETE FROM orbit_borrow_listings WHERE id IN (
             SELECT id FROM orbit_borrow_listings
             WHERE state IN ('closed','withdrawn','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["pool", async (del) => {
        // B59-B F49: expired lose submissions; reaped 30 d.
        // B60-A BA60-5: participants + consent too
        // (terminal pools included, legacy rows).
        await del(
          `DELETE FROM orbit_pool_submissions
           WHERE session_id IN (
             SELECT id FROM orbit_pool_sessions
             WHERE state IN ('open')
               AND expires_at <= $1)`,
          [new Date(now)]);
        await del(
          `DELETE FROM orbit_pool_participants
           WHERE session_id IN (
             SELECT id FROM orbit_pool_sessions
             WHERE state IN ('ended','expired')
                OR (state IN ('open')
                    AND expires_at <= $1))`,
          [new Date(now)]);
        counts.poolExpired = await del(
          `UPDATE orbit_pool_sessions
           SET state='expired', label=NULL, terminal_at=$1
           WHERE id IN (
             SELECT id FROM orbit_pool_sessions
             WHERE state IN ('open') AND expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
        counts.poolReaped = await del(
          `DELETE FROM orbit_pool_sessions WHERE id IN (
             SELECT id FROM orbit_pool_sessions
             WHERE state IN ('ended','expired')
               AND terminal_at < $1
             ORDER BY terminal_at, id LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["doubleLock", async (del) => {
        // B62-B F03: pending locks untouched 90 d are
        // reaped, consents cascade. Locked rooms persist
        // like prefs until revoke/roster change.
        // B63-A BA63-3: the <2-consent rule kept a stale
        // pending 2-of-3 group lock forever, and a locked
        // room closed by a block (closed + revision bump)
        // could never lazy-reset (context refuses closed
        // rooms), so its consents were retained forever.
        // Reap closed/revision-stale locks outright, and
        // stale locks whose active-member consents do not
        // cover every active member (>=2) -- i.e. not
        // actually locked. Fresh locked rooms persist.
        counts.doubleLockReaped = await del(
          `DELETE FROM orbit_double_locks WHERE room_id IN (
             SELECT l.room_id FROM orbit_double_locks l
             JOIN orbit_rooms r ON r.id=l.room_id
             WHERE r.closed OR l.revision <> r.revision
                OR (l.updated_at < $1 AND NOT (
                      (SELECT count(*) FROM orbit_members m
                        WHERE m.room_id=l.room_id AND m.active)
                        >= 2
                      AND (SELECT count(*) FROM
                             orbit_double_lock_consents c
                             JOIN orbit_members m
                               ON m.room_id=c.room_id
                              AND m.account_id=c.account_id
                              AND m.active
                            WHERE c.room_id=l.room_id)
                        = (SELECT count(*) FROM orbit_members m
                            WHERE m.room_id=l.room_id
                              AND m.active)))
             ORDER BY l.updated_at, l.room_id LIMIT $2)`,
          [cut(90), batch]);
      }],
      ["messageLayers", async (del) => {
        // B63-B F13: pending layers (some audience member
        // never consented) untouched 90 d are reaped,
        // audience rows cascade. Active layers persist
        // like prefs until revoke/close/roster change.
        // B64-A BA64-3: an active layer in a closed or
        // revision-stale room could never lazy-reset
        // (context refuses closed rooms) and was retained
        // forever; reap those outright (BA63-3 parity),
        // and stale layers that are not actually active
        // (>=2 audience, all consented, all active
        // members). Fresh active layers persist.
        counts.messageLayersReaped = await del(
          `DELETE FROM orbit_message_layers WHERE id IN (
             SELECT l.id FROM orbit_message_layers l
             JOIN orbit_rooms r ON r.id=l.room_id
             WHERE r.closed OR l.revision <> r.revision
                OR (l.updated_at < $1 AND NOT (
                      (SELECT count(*) FROM
                         orbit_message_layer_audience a
                       WHERE a.layer_id=l.id) >= 2
                      AND NOT EXISTS (SELECT 1 FROM
                            orbit_message_layer_audience a
                          WHERE a.layer_id=l.id
                            AND a.consented_at IS NULL)
                      AND NOT EXISTS (SELECT 1 FROM
                            orbit_message_layer_audience a
                          WHERE a.layer_id=l.id
                            AND NOT EXISTS (SELECT 1 FROM
                                  orbit_members m
                                WHERE m.room_id=l.room_id
                                  AND m.account_id=a.account_id
                                  AND m.active))))
             ORDER BY l.updated_at, l.id LIMIT $2)`,
          [cut(90), batch]);
      }],
      ["vault", async (del) => {
        // B63-B F24: pending policies with <2 consents
        // untouched 90 d are reaped, consents cascade
        // (double-lock parity). Active policies persist.
        // B64-A BA64-3: the <2 rule kept a stale pending
        // 2-of-3 policy forever, and an active policy in
        // a closed/revision-stale room could never
        // lazy-reset. Reap closed/revision-stale outright
        // and stale policies that are not actually active
        // (every active member, >=2, consented), BA63-3
        // parity. Fresh active policies persist.
        counts.vaultPoliciesReaped = await del(
          `DELETE FROM orbit_vault_policies WHERE room_id IN (
             SELECT v.room_id FROM orbit_vault_policies v
             JOIN orbit_rooms r ON r.id=v.room_id
             WHERE r.closed OR v.revision <> r.revision
                OR (v.updated_at < $1 AND NOT (
                      (SELECT count(*) FROM orbit_members m
                        WHERE m.room_id=v.room_id AND m.active)
                        >= 2
                      AND (SELECT count(*) FROM
                             orbit_vault_consents c
                             JOIN orbit_members m
                               ON m.room_id=c.room_id
                              AND m.account_id=c.account_id
                              AND m.active
                            WHERE c.room_id=v.room_id)
                        = (SELECT count(*) FROM orbit_members m
                            WHERE m.room_id=v.room_id
                              AND m.active)))
             ORDER BY v.updated_at, v.room_id LIMIT $2)`,
          [cut(90), batch]);
      }],
      ["xgate", async (del) => {
        // B60-B X01/X02 evaluations reaped at expiry.
        counts.xGateReaped = await del(
          `DELETE FROM orbit_x_gate_evaluations
           WHERE id IN (
             SELECT id FROM orbit_x_gate_evaluations
             WHERE expires_at <= $1
             ORDER BY expires_at, id LIMIT $2)`,
          [new Date(now), batch]);
      }],
      ["refreshUsed", async (del) => {
        // (sessionsExpired reaped above with counts.sessions.)
        // Used refresh hashes older than 30 days (family life is
        // 24 h; reuse detection only needs the live window).
        counts.refreshUsed = await del(
          `DELETE FROM orbit_refresh WHERE hash IN (
             SELECT hash FROM orbit_refresh
             WHERE used_at IS NOT NULL AND used_at < $1 LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["reminderJobs", async (del) => {
        // Settled reminder jobs 30 days after their fire time.
        counts.reminderJobs = await del(
          `DELETE FROM orbit_reminder_jobs WHERE job_id IN (
             SELECT job_id FROM orbit_reminder_jobs
             WHERE status IN ('sent','skipped') AND at < $1 LIMIT $2)`,
          [cut(30), batch]);
      }],
      ["rekeyDone", async (del) => {
        // Completed MLS rekey queue rows 90 days after creation;
        // the commit ledger remains the forensic record.
        counts.rekeyDone = await del(
          `DELETE FROM orbit_mls_rekey_queue WHERE id IN (
             SELECT id FROM orbit_mls_rekey_queue
             WHERE status='done' AND created_at < $1 LIMIT $2)`,
          [cut(90), batch]);
      }],
      ["attachmentRows", async (del) => {
        // Expired/deleted attachment metadata rows 90 days after
        // expiry, once no grant rows reference them (grants are
        // pruned above on their own shorter schedule; if that
        // section was skipped by another worker the NOT EXISTS
        // guard just defers these rows to a later tick).
        counts.attachmentRows = await del(
          `DELETE FROM orbit_attachments WHERE id IN (
             SELECT a.id FROM orbit_attachments a
             WHERE a.status IN ('expired','deleted')
               AND a.expires_at < $1
               AND NOT EXISTS (SELECT 1 FROM orbit_attachment_grants g
                 WHERE g.attachment_id=a.id)
             LIMIT $2)`,
          [cut(90), batch]);
      }],
      ["closedRoomPrefs", async (del) => {
        // B13-B AI6: per-account room state for a CLOSED room
        // (chat prefs, saved bookmarks, private/public read
        // cursors) was retained forever -- lists hide closed
        // rooms, set/save require an open room, and no section
        // reaped them, so saved bookmarks in long-closed rooms
        // also burned the 1000 cap invisibly. Closed rooms
        // never reopen; reap after the same 180-day horizon as
        // poll/meetup minimization. Rooms closed before
        // closed_at existed (NULL) are left alone: their
        // closure time is unknown, not assumed ancient.
        const closed = `JOIN orbit_rooms r ON r.id=x.room_id
             AND r.closed AND r.closed_at < $1 LIMIT $2`;
        counts.closedRoomPrefs =
          await del(`DELETE FROM orbit_chat_prefs WHERE (account_id,room_id) IN (
             SELECT x.account_id,x.room_id FROM orbit_chat_prefs x ${closed})`,
            [cut(180), batch]) +
          await del(`DELETE FROM orbit_saved_messages WHERE (account_id,event_id) IN (
             SELECT x.account_id,x.event_id FROM orbit_saved_messages x ${closed})`,
            [cut(180), batch]) +
          await del(`DELETE FROM orbit_private_reads WHERE (room_id,account_id) IN (
             SELECT x.room_id,x.account_id FROM orbit_private_reads x ${closed})`,
            [cut(180), batch]) +
          await del(`DELETE FROM orbit_receipts WHERE (room_id,account_id) IN (
             SELECT x.room_id,x.account_id FROM orbit_receipts x ${closed})`,
            [cut(180), batch]);
      }],
      // REV-08A: MLS retention runs last, inside the same
      // per-section transaction + try-lock discipline, so a
      // second worker skips it (counts.mlsRetention stays null
      // and "mlsRetention" lands in counts.skipped) and a
      // failure rolls back only this section. Earlier sections
      // already reaped expired welcomes/key packages/claim
      // audit on their own schedules; this section's counts
      // are the residual closed-room/revoked-device backlog.
      ...(mlsEnabled ? [["mlsRetention", async (_del, db) => {
        counts.mlsRetention = await pruneMlsRetention(db, {
          now, retentionDays: mls.retentionDays,
          batch, dryRun: mls.dryRun !== false,
          enabled: true,
        });
      }]] : []),
    ];
    const failed = [];
    for (const [name, work] of sections) {
      // REV-08 adversarial: section work mutates `counts` as its
      // statements run, before the section transaction commits.
      // If a later statement (or the commit) fails, the section
      // rolls back but its counts stayed, so cleanupCounts
      // reported deletions that never happened. Snapshot before
      // the section and restore on failure; a skipped section
      // keeps only its skipped entry.
      const snapshot = { ...counts, skipped: [...counts.skipped] };
      try {
        await transact(async (db) => {
          const { rows: [gate] } = await db.query(
            "SELECT pg_try_advisory_xact_lock(246187110) AS locked");
          if (!gate.locked) {
            counts.skipped.push(name);
            return;
          }
          const del = async (sql, params) =>
            (await db.query(sql, params)).rowCount ?? 0;
          await work(del, db);
        });
      } catch (error) {
        Object.assign(counts, snapshot);
        failed.push([name, error]);
      }
    }
    if (failed.length) {
      // REV-09C adversarial: a section throwing a non-Error (or a
      // frozen Error) made the property assignments below throw a
      // masking TypeError in strict mode, losing cleanupCounts /
      // cleanupFailed and the original failure. Wrap anything that
      // cannot carry the properties; message is not copied from a
      // non-Error value (it could be arbitrary data).
      let error = failed[0][1];
      if (!(error instanceof Error) || !Object.isExtensible(error))
        error = new Error("cleanup section failed: " + failed[0][0],
          error instanceof Error ? { cause: error } : undefined);
      error.cleanupCounts = counts;
      error.cleanupFailed = failed.map(([name]) => name);
      throw error;
    }
    return counts;
  }
  return { runOnce };
}
