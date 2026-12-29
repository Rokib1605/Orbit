// REV-07/08 account export / deletion PREVIEW (flag-off, synthetic).
//
// Counts and categories only: no message content, no envelopes, no
// blob refs, no ids, no names, no tokens. This module performs NO
// export and NO deletion; it answers "what categories exist for
// this account, roughly how much, and what would block deletion"
// so the owner policy decisions (grace period, retained vs
// anonymized shared-room history, IdP subject handling, MLS group
// succession) can be made against real shapes. The RPC ops are
// gated by the `privacy` flag (default off everywhere, staging
// synthetic-ack only, production forced off in flags.mjs).
//
// Presence/call state is in-memory only (no tables) and dies
// with the process/session. Availability is process-local by
// default; behind f09_durable_availability (B38-B, default OFF)
// one orbit_availability row per account persists, so it is
// counted below (0/1) and listed under wouldDelete. F20 mood
// prefs (B39-B, f20_mood default OFF) persist one self row plus
// per-room chat rows in orbit_mood_prefs, counted as moodPrefs
// and listed under wouldDelete. F07 branches (B41-B,
// p3_parallel_chat default OFF) persist orbit_branches plus
// orbit_branch_events, counted as branchesCreated /
// branchEventsSent and listed under retainedOrAnonymized
// (shared-room history, eventsSent/pollsCreated parity). The
// sealed push-token vault (B41-C, b37_push_vault default OFF)
// persists one orbit_push_vault row per sealed provider token,
// counted as pushVault and listed under wouldDelete (B42-A fold
// fix: B41-C never touched this module and B41-B's privacy fold
// predates the vault, so sealed-token rows were invisible to
// every preview; token VALUES stay excluded, counts only).
// (shared-room history, eventsSent/pollsCreated parity).
// F31 fair meet (B42-B, p3_fair_meet default OFF) persists
// orbit_fairmeets/candidates/reports, counted as
// fairMeetsCreated (retainedOrAnonymized, meetupsCreated
// parity) / fairMeetReports (wouldDelete, meetupRsvps
// parity: own self-reported minutes). F44 date keeper (B43-B,
// f44_date_keeper default OFF) persists orbit_dates (+rooms,
// opt-ins, reminder jobs, timezone, delete tombstones),
// counted as datesOwned (live + tombstones) / dateReminders
// (own opt-ins) / dateTimezone, all wouldDelete (own data;
// shared visibility does not retain the date itself). F30
// since-you-left (B44-B, f30_since_left default OFF) persists
// orbit_digest_changes (metadata only) plus own ack/cursor
// rows, counted as digestChanges (retainedOrAnonymized,
// pollsCreated parity: shared-room history) / digestState
// (wouldDelete: own ack position + issued cursors). F32 claim
// & cover (B45-B, f32_claim_cover default OFF) persists
// orbit_covers + orbit_cover_audit, counted as covers (rows
// where the account is owner or coverer; retainedOrAnonymized,
// meetupsCreated parity: shared-room history). F10 universe
// (B46-B, f10_universe default OFF) persists consent rows
// (+room scopes) / appearance overrides, counted as
// universeConsents / universeAppearance, both wouldDelete
// (own data). F36 home circle (B46-B, f36_home_circle default
// OFF) persists circles/members/check-ins, counted as
// homeCircles (owned; retainedOrAnonymized, shared history) /
// circleCheckins (own; wouldDelete). F51 sky clock (B47-B,
// f51_sky_clock default OFF) persists one coarse-zone/override
// pref row, counted as skyPref (wouldDelete). F47 focus orbit
// (B47-B, f47_focus_orbit default OFF) persists own focus
// session rows, counted as focusSessions (wouldDelete). F55
// pulse (B48-B, f55_pulse default OFF) persists own opt-in row
// + pulse rows, counted as pulseOptIn / pulses (wouldDelete).
// F11 history_jump (B48-B) creates no rows (index-only
// migration 047), so it adds no category. F46 daily echo
// (B49-B, f46_daily_echo default OFF) persists own answer
// rows (+delete tombstones), counted as echoAnswers
// (wouldDelete). F15 wrapped (B49-B, p3_memory default OFF)
// persists per-source consent rows only (no artefact, no
// aggregation), counted as wrappedConsents (wouldDelete). F01
// live thoughts (B50-B, f01_live_thoughts default OFF) persists
// own consent rows only (draft text is process-memory only,
// never counted because never stored), counted as
// thoughtConsents (wouldDelete). F12 blind typing
// (B51-B, f12_blind_typing default OFF) persists round
// tombstones plus live commit escrow, counted as
// blindRounds (rounds where the account is initiator or
// peer, wouldDelete). F19 interactive (B51-B,
// f19_interactive default OFF) adds no table: interactive
// and interactive_result events ride eventsSent (reaction
// parity), so no new category. F02 invisible call
// (B52-B, f02_invisible_call default OFF) persists one own
// pref row, counted as invisibleCallPref (wouldDelete).
// F08 teleport (B52-B, f08_teleport default OFF) persists
// own handover rows (hashed token only), counted as
// teleportHandovers (wouldDelete). F16 digital touch
// (B53-B, f16_digital_touch default OFF) persists own
// opt-in + sent touches, counted as digitalTouches
// (wouldDelete). F17 parallel watching (B53-B,
// f17_parallel_watching default OFF) persists hosted
// sessions + participant rows, counted as watchSessions
// (wouldDelete; B54-A BA54-6: participation counts too,
// hosted rows cascade participants). F06 ghost (B53-B, p3_ghost
// default OFF) persists sent ghost rows (envelope nulled
// at expiry/revoke), counted as ghostMessages
// (wouldDelete). F18 mutual wishes (B53-B,
// f18_mutual_wishes default OFF) persists own wish rows
// incl. cooldown tombstones, counted as mutualWishes
// (wouldDelete; peer wishes are the peer's category, and
// no count here reveals a peer wish). F05 memory engine
// (B54-B, f05_memory_engine default OFF) persists own
// opt-in + entries, counted as memoryEntries
// (wouldDelete). F23 memory search (f23_memory_search)
// persists saved searches, memorySearches. F25 live
// translation (f25_live_translation) persists glossary
// entries, translationGlossary. F22 message teleport
// (f22_message_teleport) persists draft handovers,
// draftHandovers. All wouldDelete. F28 adda switch
// (B55-B, f28_adda_switch default OFF) persists own
// proposals + votes, counted as switchProposals
// (wouldDelete; no count reveals another member's
// vote). F35 who said it (f35_who_said_it) persists
// hosted sessions + participations + own quotes/guesses
// (deleted at session end), saidSessions. F33 inside
// joke (f33_inside_joke) persists proposed entries +
// entries about the account as subject (B56-A BB56-5:
// subject-only entries were counted for nobody) +
// consents given, jokeEntries. F34 pass the mic
// (f34_pass_the_mic) persists hosted sessions +
// participations + turns, micSessions. F27 same minute
// (B56-B, f27_same_minute default OFF) persists hosted
// sessions + participations + own clips, minuteSessions.
// F29 sound tables (f29_sound_tables) persists hosted
// tables + participations + own notes, soundTables.
// F56 bluff meter (B57-B, f56_bluff_meter default OFF)
// persists hosted rounds + participations + own votes,
// bluffRounds. F40 time shield (f40_time_shield)
// persists authored shield posts, shieldPosts.
// B58-B F37/F41/F48/F38 persist hosted sessions +
// participations + own rows (verseSessions/
// fusionSessions/shotSessions/mysterySessions); F42
// persists opt-in + sent/received/claimed envelopes,
// meshRelay. B59-B F43/F50/F53/F49 persist hosted
// sessions + participations (surpriseSessions/
// promisePacts/fairDraws/momentPools), F39 favours
// requested/helped (favourLoops), F45 ledgers paid/
// shared/disputed (splitLedgers), F54 listings lent/
// borrowed (borrowBoard).
// All wouldDelete.
// The security audit trail stores deterministic SHA-256 hashes of
// account/device ids (audit.mjs), so own audit rows are countable
// by hash; whether they are retained after deletion is a policy
// decision, surfaced under retainedOrAnonymized.
import { createHash } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const auditHash = (id) =>
  createHash("sha256").update(String(id)).digest("base64url");

// One bounded aggregate query; every value is a count (or the
// declared attachment byte total). Nothing row-shaped leaves here.
async function counts(db, accountId, now) {
  // B58-C: db.query was shape-checked then re-read by one(),
  // so a flipping getter validated a benign query and ran
  // an evil one with the account id. Pin it exactly once
  // (intrinsic bind); unreadable wiring is unavailable.
  let query = null;
  try {
    // B62-C: array/function txn client pinned its query
    // (audit B62-C parity); plain-object client only.
    const fn = db && typeof db === "object" &&
      !Array.isArray(db) ? db.query : null;
    if (typeof fn === "function")
      query = Function.prototype.bind.call(fn, db);
  } catch { query = null; }
  check(query !== null, "unavailable");
  check(uuidOk(accountId));
  const row = await one({ query }, `
    SELECT
      (SELECT count(*)::int FROM orbit_accounts WHERE id=$1) AS account,
      (SELECT count(*)::int FROM orbit_devices WHERE account_id=$1) AS devices,
      (SELECT count(*)::int FROM orbit_devices
        WHERE account_id=$1 AND revoked_at IS NULL) AS "activeDevices",
      (SELECT count(*)::int FROM orbit_device_keys k
        JOIN orbit_devices d ON d.id=k.device_id
        WHERE d.account_id=$1) AS "deviceKeys",
      (SELECT count(*)::int FROM orbit_sessions WHERE account_id=$1) AS sessions,
      (SELECT count(*)::int FROM orbit_sessions
        WHERE account_id=$1 AND ended_at IS NULL AND expires_at>$2)
        AS "liveSessions",
      (SELECT count(*)::int FROM orbit_friends WHERE a=$1 OR b=$1) AS friends,
      (SELECT count(*)::int FROM orbit_blocks WHERE actor=$1) AS "blocksIssued",
      (SELECT count(*)::int FROM orbit_members WHERE account_id=$1) AS memberships,
      (SELECT count(*)::int FROM orbit_members
        WHERE account_id=$1 AND active) AS "activeMemberships",
      (SELECT count(*)::int FROM orbit_rooms WHERE owner=$1) AS "roomsOwned",
      (SELECT count(*)::int FROM orbit_rooms
        WHERE owner=$1 AND NOT closed) AS "openRoomsOwned",
      (SELECT count(*)::int FROM orbit_rooms r
        WHERE r.owner=$1 AND r.kind='group' AND NOT r.closed
          AND EXISTS (SELECT 1 FROM orbit_members m
            WHERE m.room_id=r.id AND m.active AND m.account_id<>$1))
        AS "ownedGroupRoomsWithOtherMembers",
      (SELECT count(*)::int FROM orbit_events WHERE sender=$1) AS "eventsSent",
      (SELECT count(*)::int FROM orbit_polls WHERE creator=$1) AS "pollsCreated",
      (SELECT count(*)::int FROM orbit_poll_votes
        WHERE account_id=$1) AS "pollVotes",
      (SELECT count(*)::int FROM orbit_meetups
        WHERE created_by=$1) AS "meetupsCreated",
      (SELECT count(*)::int FROM orbit_meetup_rsvps
        WHERE account_id=$1) AS "meetupRsvps",
      (SELECT count(*)::int FROM orbit_scheduled
        WHERE account_id=$1 AND status='pending') AS "scheduledPending",
      (SELECT count(*)::int FROM orbit_chat_prefs
        WHERE account_id=$1) AS "chatPrefs",
      (SELECT count(*)::int FROM orbit_saved_messages
        WHERE account_id=$1) AS "savedMessages",
      (SELECT count(*)::int FROM orbit_attachments
        WHERE account_id=$1) AS attachments,
      (SELECT COALESCE(SUM(size_bytes),0)::bigint FROM orbit_attachments
        WHERE account_id=$1) AS "attachmentBytes",
      (SELECT count(*)::int FROM orbit_attachment_grants
        WHERE account_id=$1) AS "attachmentGrants",
      (SELECT count(*)::int FROM orbit_push_tokens
        WHERE account_id=$1) AS "pushTokens",
      (SELECT count(*)::int FROM orbit_reminder_jobs
        WHERE account_id=$1) AS "reminderJobs",
      (SELECT count(*)::int FROM orbit_invites WHERE issuer=$1) AS "invitesIssued",
      (SELECT count(*)::int FROM orbit_private_reads
        WHERE account_id=$1) AS "privateReads",
      (SELECT count(*)::int FROM orbit_receipts
        WHERE account_id=$1) AS receipts,
      (SELECT count(*)::int FROM orbit_mls_key_packages
        WHERE account_id=$1) AS "mlsKeyPackages",
      (SELECT count(*)::int FROM orbit_mls_key_packages
        WHERE account_id=$1 AND consumed_at IS NULL AND expires_at>$2)
        AS "mlsKeyPackagesLive",
      (SELECT count(*)::int FROM orbit_mls_members
        WHERE account_id=$1 AND removed_epoch IS NULL)
        AS "mlsRosterMemberships",
      (SELECT count(*)::int FROM orbit_mls_welcomes w
        JOIN orbit_devices d ON d.id=w.device_id
        WHERE d.account_id=$1 AND w.claimed_at IS NULL
          AND w.expires_at>$2) AS "mlsWelcomesPending",
      (SELECT count(*)::int FROM orbit_mls_welcomes w
        JOIN orbit_devices d ON d.id=w.device_id
        WHERE d.account_id=$1) AS "mlsWelcomes",
      (SELECT count(*)::int FROM orbit_mls_commits c
        JOIN orbit_devices d ON d.id=c.sender_device
        WHERE d.account_id=$1) AS "mlsCommitsSent",
      (SELECT count(*)::int FROM orbit_mls_claim_audit
        WHERE claimer_account=$1) AS "mlsClaimsMade",
      (SELECT count(*)::int FROM orbit_mls_groups g
        JOIN orbit_rooms r ON r.id=g.room_id AND NOT r.closed
        WHERE EXISTS (SELECT 1 FROM orbit_mls_members m
            WHERE m.room_id=g.room_id AND m.account_id=$1
              AND m.removed_epoch IS NULL)
          AND NOT EXISTS (SELECT 1 FROM orbit_mls_members m
            WHERE m.room_id=g.room_id AND m.account_id<>$1
              AND m.removed_epoch IS NULL))
        AS "mlsSoleRosterOpenGroups",
      (SELECT count(*)::int FROM orbit_security_audit
        WHERE actor_hash=$3 OR target_hash=$3) AS "securityAuditEvents",
      -- B4-B Z6: own-data categories the preview omitted, so a
      -- deletion preview materially undercounted what exists:
      -- refresh-token rows (own credentials), settled scheduled
      -- rows (only pending was counted), direct-pair rows, and
      -- pending MLS rekeys for own devices. Cancelled-invite
      -- recipient rows stay deliberately uncounted, like
      -- blocksReceived: they are written when ANOTHER account
      -- blocks/unblocks, so counting them would leak that
      -- timing (see categoriesOf note).
      (SELECT count(*)::int FROM orbit_refresh r
        JOIN orbit_sessions s ON s.id=r.session_id
        WHERE s.account_id=$1) AS "refreshTokens",
      (SELECT count(*)::int FROM orbit_scheduled
        WHERE account_id=$1 AND status<>'pending')
        AS "scheduledSettled",
      (SELECT count(*)::int FROM orbit_direct_pairs
        WHERE a=$1 OR b=$1) AS "directPairs",
      (SELECT count(*)::int FROM orbit_mls_rekey_queue q
        JOIN orbit_devices d ON d.id=q.device_id
        WHERE d.account_id=$1 AND q.status='pending')
        AS "mlsRekeyPending",
      (SELECT count(*)::int FROM orbit_availability
        WHERE account_id=$1) AS availability,
      (SELECT count(*)::int FROM orbit_mood_prefs
        WHERE account_id=$1) AS "moodPrefs",
      (SELECT count(*)::int FROM orbit_branches
        WHERE created_by=$1) AS "branchesCreated",
      (SELECT count(*)::int FROM orbit_branch_events
        WHERE sender=$1) AS "branchEventsSent",
      (SELECT count(*)::int FROM orbit_push_vault
        WHERE account_id=$1) AS "pushVault",
      (SELECT count(*)::int FROM orbit_fairmeets
        WHERE created_by=$1) AS "fairMeetsCreated",
      (SELECT count(*)::int FROM orbit_fairmeet_reports
        WHERE account_id=$1) AS "fairMeetReports",
      ((SELECT count(*)::int FROM orbit_dates WHERE owner=$1)
        + (SELECT count(*)::int FROM orbit_date_tombstones
             WHERE owner=$1)) AS "datesOwned",
      (SELECT count(*)::int FROM orbit_date_remind_optins
        WHERE account_id=$1) AS "dateReminders",
      (SELECT count(*)::int FROM orbit_date_timezones
        WHERE account_id=$1) AS "dateTimezone",
      (SELECT count(*)::int FROM orbit_digest_changes
        WHERE actor=$1 OR subject_id=$1) AS "digestChanges",
      ((SELECT count(*)::int FROM orbit_digest_state
          WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_digest_cursors
             WHERE account_id=$1)) AS "digestState",
      (SELECT count(*)::int FROM orbit_covers
        WHERE owner=$1 OR coverer=$1) AS covers,
      ((SELECT count(*)::int FROM orbit_universe_consents
          WHERE owner=$1)
        + (SELECT count(*)::int FROM orbit_universe_consent_rooms
             WHERE owner=$1)) AS "universeConsents",
      (SELECT count(*)::int FROM orbit_universe_appearance
        WHERE viewer=$1) AS "universeAppearance",
      ((SELECT count(*)::int FROM orbit_circles WHERE owner=$1)
        + (SELECT count(*)::int FROM orbit_circle_tombstones
             WHERE owner=$1)) AS "homeCircles",
      (SELECT count(*)::int FROM orbit_circle_checkins
        WHERE account_id=$1) AS "circleCheckins",
      (SELECT count(*)::int FROM orbit_sky_prefs
        WHERE account_id=$1) AS "skyPref",
      (SELECT count(*)::int FROM orbit_focus_sessions
        WHERE account_id=$1) AS "focusSessions",
      (SELECT count(*)::int FROM orbit_pulse_optins
        WHERE account_id=$1) AS "pulseOptIn",
      (SELECT count(*)::int FROM orbit_pulses
        WHERE account_id=$1) AS pulses,
      (SELECT count(*)::int FROM orbit_echo_answers
        WHERE account_id=$1) AS "echoAnswers",
      (SELECT count(*)::int FROM orbit_wrapped_consents
        WHERE account_id=$1) AS "wrappedConsents",
      (SELECT count(*)::int FROM orbit_thought_consents
        WHERE account_id=$1) AS "thoughtConsents",
      (SELECT count(*)::int FROM orbit_blind_rounds
        WHERE initiator=$1 OR peer=$1) AS "blindRounds",
      (SELECT count(*)::int FROM orbit_invisible_call_prefs
        WHERE account_id=$1) AS "invisibleCallPref",
      (SELECT count(*)::int FROM orbit_teleport_handovers
        WHERE account_id=$1) AS "teleportHandovers",
      ((SELECT count(*)::int FROM orbit_touch_optins
          WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_touches
             WHERE sender=$1)) AS "digitalTouches",
      (SELECT count(*)::int FROM orbit_watch_sessions ws
        WHERE ws.host=$1 OR EXISTS
          (SELECT 1 FROM orbit_watch_participants wp
           WHERE wp.session_id=ws.id
             AND wp.account_id=$1)) AS "watchSessions",
      (SELECT count(*)::int FROM orbit_ghost_messages
        WHERE sender=$1) AS "ghostMessages",
      (SELECT count(*)::int FROM orbit_mutual_wishes
        WHERE account_id=$1) AS "mutualWishes",
      ((SELECT count(*)::int FROM orbit_memory_optins
          WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_memory_entries
             WHERE account_id=$1)) AS "memoryEntries",
      (SELECT count(*)::int FROM orbit_memory_searches
        WHERE account_id=$1) AS "memorySearches",
      (SELECT count(*)::int FROM orbit_translation_glossary
        WHERE account_id=$1) AS "translationGlossary",
      (SELECT count(*)::int FROM orbit_draft_handovers
        WHERE account_id=$1) AS "draftHandovers",
      ((SELECT count(*)::int FROM orbit_switch_proposals
          WHERE proposer=$1)
        + (SELECT count(*)::int FROM orbit_switch_votes
             WHERE account_id=$1)) AS "switchProposals",
      ((SELECT count(*)::int FROM orbit_said_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_said_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_said_quotes
             WHERE author=$1)
        + (SELECT count(*)::int FROM orbit_said_guesses
             WHERE guesser=$1)) AS "saidSessions",
      ((SELECT count(*)::int FROM orbit_joke_entries
          WHERE proposer=$1)
        + (SELECT count(*)::int FROM orbit_joke_entries
             WHERE subject=$1)
        + (SELECT count(*)::int FROM orbit_joke_consents
             WHERE account_id=$1)) AS "jokeEntries",
      ((SELECT count(*)::int FROM orbit_mic_sessions
          WHERE host=$1)
        + (SELECT count(*)::int FROM orbit_mic_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_mic_turns
             WHERE account_id=$1)) AS "micSessions",
      ((SELECT count(*)::int FROM orbit_minute_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_minute_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_minute_clips
             WHERE account_id=$1)) AS "minuteSessions",
      ((SELECT count(*)::int FROM orbit_sound_tables
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_table_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_table_notes
             WHERE account_id=$1)) AS "soundTables",
      ((SELECT count(*)::int FROM orbit_bluff_rounds
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_bluff_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_bluff_votes
             WHERE account_id=$1)) AS "bluffRounds",
      (SELECT count(*)::int FROM orbit_shield_posts
         WHERE author=$1) AS "shieldPosts",
      ((SELECT count(*)::int FROM orbit_verse_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_verse_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_verse_scenes
             WHERE account_id=$1)) AS "verseSessions",
      ((SELECT count(*)::int FROM orbit_fusion_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_fusion_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_fusion_samples
             WHERE account_id=$1)) AS "fusionSessions",
      ((SELECT count(*)::int FROM orbit_shot_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_shot_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_shot_photos
             WHERE account_id=$1)) AS "shotSessions",
      ((SELECT count(*)::int FROM orbit_mesh_optins
          WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_mesh_envelopes
             WHERE sender=$1 OR recipient=$1
                OR claimed_by=$1)) AS "meshRelay",
      ((SELECT count(*)::int FROM orbit_mystery_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_mystery_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_mystery_posts
             WHERE account_id=$1)) AS "mysterySessions",
      ((SELECT count(*)::int FROM orbit_surprise_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_surprise_invites
             WHERE account_id=$1)) AS "surpriseSessions",
      (SELECT count(*)::int FROM orbit_favour_requests
         WHERE requester=$1 OR helper=$1) AS "favourLoops",
      ((SELECT count(*)::int FROM orbit_split_ledgers
          WHERE payer=$1)
        + (SELECT count(*)::int FROM orbit_split_shares
             WHERE account_id=$1)
        + (SELECT count(*)::int FROM orbit_split_trail
             WHERE account_id=$1)) AS "splitLedgers",
      ((SELECT count(*)::int FROM orbit_pact_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_pact_participants
             WHERE account_id=$1)) AS "promisePacts",
      ((SELECT count(*)::int FROM orbit_draw_sessions
          WHERE host=$1)
        + (SELECT count(*)::int FROM orbit_draw_entries
             WHERE account_id=$1)) AS "fairDraws",
      (SELECT count(*)::int FROM orbit_borrow_listings
         WHERE lender=$1 OR borrower=$1) AS "borrowBoard",
      ((SELECT count(*)::int FROM orbit_pool_sessions
          WHERE host=$1)
        + (SELECT count(*)::int
             FROM orbit_pool_participants
             WHERE account_id=$1)
        + (SELECT count(*)::int
             FROM orbit_pool_submissions
             WHERE account_id=$1)) AS "momentPools",
      (SELECT count(*)::int FROM orbit_x_gate_evaluations
         WHERE account_id=$1) AS "xGateEvaluations",
      (SELECT count(*)::int FROM orbit_double_lock_consents
         WHERE account_id=$1) AS "doubleLockConsents",
      (SELECT count(*)::int FROM orbit_message_layer_audience
         WHERE account_id=$1) AS "messageLayerAudiences",
      (SELECT count(*)::int FROM orbit_vault_consents
         WHERE account_id=$1) AS "vaultConsents"`,
    [accountId, now, auditHash(accountId)]);
  check(row && row.account === 1, "unavailable");
  // B31-B BA6: AV4 validated count fields present in the row,
  // but a row missing most counts passed -- categories came
  // back undefined and blocker arithmetic read undefined > 0
  // as false, reporting deletion-eligible on no evidence.
  // Every count the query selects must be present.
  const COUNT_KEYS = ["devices", "activeDevices", "deviceKeys",
    "sessions", "liveSessions", "friends", "blocksIssued",
    "memberships", "activeMemberships", "roomsOwned",
    "openRoomsOwned", "ownedGroupRoomsWithOtherMembers",
    "eventsSent", "pollsCreated", "pollVotes", "meetupsCreated",
    "meetupRsvps", "scheduledPending", "chatPrefs",
    "savedMessages", "attachments", "attachmentBytes",
    "attachmentGrants", "pushTokens", "reminderJobs",
    "invitesIssued", "privateReads", "receipts", "mlsKeyPackages",
    "mlsKeyPackagesLive", "mlsRosterMemberships",
    "mlsWelcomesPending", "mlsWelcomes", "mlsCommitsSent",
    "mlsClaimsMade", "mlsSoleRosterOpenGroups",
    "securityAuditEvents", "refreshTokens", "scheduledSettled",
    "directPairs", "mlsRekeyPending", "availability", "moodPrefs",
    "branchesCreated", "branchEventsSent", "pushVault",
    "fairMeetsCreated", "fairMeetReports", "datesOwned",
    "dateReminders", "dateTimezone", "digestChanges",
    "digestState", "covers", "universeConsents",
    "universeAppearance", "homeCircles", "circleCheckins",
    "skyPref", "focusSessions", "pulseOptIn", "pulses",
    "echoAnswers", "wrappedConsents", "thoughtConsents",
    "blindRounds", "invisibleCallPref",
    "teleportHandovers", "digitalTouches", "watchSessions",
    "ghostMessages", "mutualWishes", "memoryEntries",
    "memorySearches", "translationGlossary",
    "draftHandovers", "switchProposals", "saidSessions",
    "jokeEntries", "micSessions", "minuteSessions",
    "soundTables", "bluffRounds", "shieldPosts",
    "verseSessions", "fusionSessions", "shotSessions",
    "meshRelay", "mysterySessions", "surpriseSessions",
    "favourLoops", "splitLedgers", "promisePacts",
    "fairDraws", "borrowBoard", "momentPools",
    "xGateEvaluations", "doubleLockConsents",
    "messageLayerAudiences", "vaultConsents"];
  check(COUNT_KEYS.every((k) => Object.hasOwn(row, k)),
    "unavailable");
  row.attachmentBytes = Number(row.attachmentBytes);
  // B26-B AV4: count fields were embedded verbatim, so a broken
  // adapter's object/string/negative/fractional "count" rode
  // into the preview and blocker arithmetic. Every count the
  // query selects is a non-negative integer (attachmentBytes a
  // bigint sum); anything else is unavailable, fail closed.
  for (const [key, value] of Object.entries(row)) {
    if (key === "account") continue;
    check(Number.isSafeInteger(value) && value >= 0, "unavailable");
  }
  return row;
}

// B4-B Z6: a NaN/broken clock threw an opaque RangeError from
// toISOString (and fed an Invalid Date into the counts query);
// fail closed with the same unavailable as an unknown account.
const at = (now) => {
  const when = new Date(now ?? Date.now());
  check(Number.isFinite(+when), "unavailable");
  return when;
};

// Shared exact shapes so the four previews can never drift apart.
// REV-08 adversarial fix: blocksReceived is deliberately absent
// everywhere. Who blocked this account is other people's private
// action; even a count leaks existence and timing (poll the
// preview, watch it change), and the old deletion total
// (issued + received) revealed it by subtraction. A future real
// deletion still removes received-block rows; it just never
// counts them back to the account.
const categoriesOf = (c) => ({
  devices: c.devices,
  activeDevices: c.activeDevices,
  deviceKeys: c.deviceKeys,
  liveSessions: c.liveSessions,
  friends: c.friends,
  blocksIssued: c.blocksIssued,
  activeMemberships: c.activeMemberships,
  roomsOwned: c.roomsOwned,
  openRoomsOwned: c.openRoomsOwned,
  eventsSent: c.eventsSent,
  pollsCreated: c.pollsCreated,
  pollVotes: c.pollVotes,
  meetupsCreated: c.meetupsCreated,
  meetupRsvps: c.meetupRsvps,
  scheduledPending: c.scheduledPending,
  chatPrefs: c.chatPrefs,
  savedMessages: c.savedMessages,
  attachments: c.attachments,
  attachmentBytes: c.attachmentBytes,
  attachmentGrants: c.attachmentGrants,
  pushTokens: c.pushTokens,
  reminderJobs: c.reminderJobs,
  invitesIssued: c.invitesIssued,
  mlsKeyPackagesLive: c.mlsKeyPackagesLive,
  mlsRosterMemberships: c.mlsRosterMemberships,
  mlsWelcomesPending: c.mlsWelcomesPending,
  mlsClaimsMade: c.mlsClaimsMade,
  refreshTokens: c.refreshTokens,
  scheduledSettled: c.scheduledSettled,
  directPairs: c.directPairs,
  mlsRekeyPending: c.mlsRekeyPending,
  availability: c.availability,
  moodPrefs: c.moodPrefs,
  branchesCreated: c.branchesCreated,
  branchEventsSent: c.branchEventsSent,
  pushVault: c.pushVault,
  fairMeetsCreated: c.fairMeetsCreated,
  fairMeetReports: c.fairMeetReports,
  datesOwned: c.datesOwned,
  dateReminders: c.dateReminders,
  dateTimezone: c.dateTimezone,
  digestChanges: c.digestChanges,
  digestState: c.digestState,
  covers: c.covers,
  universeConsents: c.universeConsents,
  universeAppearance: c.universeAppearance,
  homeCircles: c.homeCircles,
  circleCheckins: c.circleCheckins,
  skyPref: c.skyPref,
  focusSessions: c.focusSessions,
  pulseOptIn: c.pulseOptIn,
  pulses: c.pulses,
  echoAnswers: c.echoAnswers,
  wrappedConsents: c.wrappedConsents,
  thoughtConsents: c.thoughtConsents,
  blindRounds: c.blindRounds,
  invisibleCallPref: c.invisibleCallPref,
  teleportHandovers: c.teleportHandovers,
  digitalTouches: c.digitalTouches,
  watchSessions: c.watchSessions,
  ghostMessages: c.ghostMessages,
  mutualWishes: c.mutualWishes,
  memoryEntries: c.memoryEntries,
  memorySearches: c.memorySearches,
  translationGlossary: c.translationGlossary,
  draftHandovers: c.draftHandovers,
  switchProposals: c.switchProposals,
  saidSessions: c.saidSessions,
  jokeEntries: c.jokeEntries,
  micSessions: c.micSessions,
  minuteSessions: c.minuteSessions,
  soundTables: c.soundTables,
  bluffRounds: c.bluffRounds,
  shieldPosts: c.shieldPosts,
  verseSessions: c.verseSessions,
  fusionSessions: c.fusionSessions,
  shotSessions: c.shotSessions,
  meshRelay: c.meshRelay,
  mysterySessions: c.mysterySessions,
  surpriseSessions: c.surpriseSessions,
  favourLoops: c.favourLoops,
  splitLedgers: c.splitLedgers,
  promisePacts: c.promisePacts,
  fairDraws: c.fairDraws,
  borrowBoard: c.borrowBoard,
  momentPools: c.momentPools,
  xGateEvaluations: c.xGateEvaluations,
  doubleLockConsents: c.doubleLockConsents,
  messageLayerAudiences: c.messageLayerAudiences,
  vaultConsents: c.vaultConsents,
});
const blockersOf = (c) => {
  const blockers = [];
  if (c.ownedGroupRoomsWithOtherMembers > 0)
    blockers.push({ type: "owned_group_rooms_with_other_members",
      count: c.ownedGroupRoomsWithOtherMembers });
  if (c.mlsSoleRosterOpenGroups > 0)
    blockers.push({ type: "mls_sole_roster_open_groups",
      count: c.mlsSoleRosterOpenGroups });
  return blockers;
};
const wouldDeleteOf = (c) => ({
  account: c.account,
  devices: c.devices,
  deviceKeys: c.deviceKeys,
  sessions: c.sessions,
  friends: c.friends,
  blocksIssued: c.blocksIssued,
  memberships: c.memberships,
  chatPrefs: c.chatPrefs,
  savedMessages: c.savedMessages,
  scheduledPending: c.scheduledPending,
  attachments: c.attachments,
  attachmentBytes: c.attachmentBytes,
  attachmentGrants: c.attachmentGrants,
  pushTokens: c.pushTokens,
  reminderJobs: c.reminderJobs,
  invitesIssued: c.invitesIssued,
  privateReads: c.privateReads,
  receipts: c.receipts,
  pollVotes: c.pollVotes,
  meetupRsvps: c.meetupRsvps,
  mlsKeyPackages: c.mlsKeyPackages,
  mlsWelcomes: c.mlsWelcomes,
  // B4-B Z6: already-counted categories that were missing from
  // wouldDelete (owned rooms and MLS roster rows do not survive
  // deletion either), plus the newly counted own-data rows.
  roomsOwned: c.roomsOwned,
  mlsRosterMemberships: c.mlsRosterMemberships,
  refreshTokens: c.refreshTokens,
  scheduledSettled: c.scheduledSettled,
  directPairs: c.directPairs,
  mlsRekeyPending: c.mlsRekeyPending,
  availability: c.availability,
  moodPrefs: c.moodPrefs,
  // B42-A: sealed vault rows cascade from the hash row on
  // deletion (migration 037 FK), so they would not survive it.
  pushVault: c.pushVault,
  fairMeetReports: c.fairMeetReports,
  datesOwned: c.datesOwned,
  dateReminders: c.dateReminders,
  dateTimezone: c.dateTimezone,
  digestState: c.digestState,
  universeConsents: c.universeConsents,
  universeAppearance: c.universeAppearance,
  circleCheckins: c.circleCheckins,
  skyPref: c.skyPref,
  focusSessions: c.focusSessions,
  pulseOptIn: c.pulseOptIn,
  pulses: c.pulses,
  echoAnswers: c.echoAnswers,
  wrappedConsents: c.wrappedConsents,
  thoughtConsents: c.thoughtConsents,
  blindRounds: c.blindRounds,
  invisibleCallPref: c.invisibleCallPref,
  teleportHandovers: c.teleportHandovers,
  digitalTouches: c.digitalTouches,
  watchSessions: c.watchSessions,
  ghostMessages: c.ghostMessages,
  mutualWishes: c.mutualWishes,
  memoryEntries: c.memoryEntries,
  memorySearches: c.memorySearches,
  translationGlossary: c.translationGlossary,
  draftHandovers: c.draftHandovers,
  switchProposals: c.switchProposals,
  saidSessions: c.saidSessions,
  jokeEntries: c.jokeEntries,
  micSessions: c.micSessions,
  minuteSessions: c.minuteSessions,
  soundTables: c.soundTables,
  bluffRounds: c.bluffRounds,
  shieldPosts: c.shieldPosts,
  verseSessions: c.verseSessions,
  fusionSessions: c.fusionSessions,
  shotSessions: c.shotSessions,
  meshRelay: c.meshRelay,
  mysterySessions: c.mysterySessions,
  surpriseSessions: c.surpriseSessions,
  favourLoops: c.favourLoops,
  splitLedgers: c.splitLedgers,
  promisePacts: c.promisePacts,
  fairDraws: c.fairDraws,
  borrowBoard: c.borrowBoard,
  momentPools: c.momentPools,
  xGateEvaluations: c.xGateEvaluations,
  doubleLockConsents: c.doubleLockConsents,
  messageLayerAudiences: c.messageLayerAudiences,
  vaultConsents: c.vaultConsents,
});
const retainedOf = (c) => ({
  eventsSent: c.eventsSent,
  branchesCreated: c.branchesCreated,
  branchEventsSent: c.branchEventsSent,
  fairMeetsCreated: c.fairMeetsCreated,
  pollsCreated: c.pollsCreated,
  meetupsCreated: c.meetupsCreated,
  digestChanges: c.digestChanges,
  covers: c.covers,
  homeCircles: c.homeCircles,
  mlsCommitsSent: c.mlsCommitsSent,
  mlsClaimsMade: c.mlsClaimsMade,
  securityAuditEvents: c.securityAuditEvents,
});
// Re-authentication requirement for any future real export or
// deletion request. maxAgeSeconds / deviceProofRequired are null
// until the owner sets that policy; the preview itself only ever
// requires the existing session and performs neither action.
const reauthOf = () => ({
  required: true,
  method: "fresh_idp_reauthentication",
  maxAgeSeconds: null,
  deviceProofRequired: null,
});

// Export preview for one account. `db` is a transaction client;
// callers that need authentication use privacyService() below,
// which resolves the session inside the same transaction. The
// bare module functions take an accountId and are INTERNAL ONLY:
// never pass a request-supplied id (that would be an IDOR); the
// RPC surface accepts no account field at all.
export async function exportPreview(db, accountId, now) {
  const when = at(now);
  const c = await counts(db, accountId, when);
  return {
    previewOnly: true,
    generatedAt: when.toISOString(),
    categories: categoriesOf(c),
  };
}

// REV-08 export MANIFEST preview: the next step toward a real
// export, still preview-only. It names the proposed sections and
// container formats and the re-authentication a real export
// would require, with the same counts-only categories. Formats
// are proposed, not final policy (formatStatus), no file is
// produced, no delivery channel exists (delivery.available
// false), and contentIncluded is false: no envelopes, blob refs,
// ids, names or token values appear anywhere in the shape.
export async function exportManifestPreview(db, accountId, now) {
  const when = at(now);
  const c = await counts(db, accountId, when);
  const categories = categoriesOf(c);
  const pick = (...keys) =>
    Object.fromEntries(keys.map((k) => [k, categories[k]]));
  return {
    previewOnly: true,
    generatedAt: when.toISOString(),
    manifestVersion: 1,
    exportAvailable: false,
    contentIncluded: false,
    formatStatus: "proposed_not_final",
    reauth: reauthOf(),
    delivery: { available: false, channel: null },
    categories,
    sections: [
      { name: "profile_and_devices", format: "application/json",
        counts: pick("devices", "activeDevices", "deviceKeys",
          "liveSessions", "refreshTokens") },
      { name: "social_graph", format: "application/json",
        // B39-A: B38-B added the availability category but no
        // section picked it, so section counts no longer
        // partitioned categories exactly (REV-08 full-run fail).
        counts: pick("friends", "blocksIssued", "availability") },
      { name: "rooms_and_memberships", format: "application/json",
        counts: pick("activeMemberships", "roomsOwned",
          "openRoomsOwned", "directPairs") },
      { name: "messages_and_activity", format: "application/json",
        counts: pick("eventsSent", "pollsCreated", "pollVotes",
          "meetupsCreated", "meetupRsvps", "scheduledPending",
          "scheduledSettled",
          // B40-A: B39-B added the moodPrefs category but no
          // section picked it, so section counts no longer
          // partitioned categories exactly (REV-08 fold fail).
          "chatPrefs", "savedMessages", "moodPrefs",
          // B41-B: F07 branch counts picked here so section
          // counts keep partitioning categories (REV-08).
          "branchesCreated", "branchEventsSent",
          // B42-B: F31 fair-meet counts picked here so section
          // counts keep partitioning categories (REV-08).
          "fairMeetsCreated", "fairMeetReports",
          // B43-B: F44 date counts picked here (REV-08 partition).
          "datesOwned", "dateReminders", "dateTimezone",
          // B44-B: F30 digest counts picked here (REV-08).
          "digestChanges", "digestState",
          // B45-B: F32 cover counts picked here (REV-08).
          "covers",
          // B46-B: F10/F36 counts picked here (REV-08).
          "universeConsents", "universeAppearance",
          "homeCircles", "circleCheckins",
          // B47-B: F51/F47 counts picked here (REV-08).
          "skyPref", "focusSessions",
          // B48-B: F55 counts picked here (REV-08).
          "pulseOptIn", "pulses",
          // B49-B: F46/F15 counts picked here (REV-08).
          "echoAnswers", "wrappedConsents",
          // B50-B: F01 consent count picked here (REV-08).
          "thoughtConsents",
          // B51-B: F12 round count picked here (REV-08).
          "blindRounds",
          // B52-B: F02/F08 counts picked here (REV-08).
          "invisibleCallPref", "teleportHandovers",
          // B53-B: F16/F17/F06/F18 counts picked (REV-08).
          "digitalTouches", "watchSessions",
          "ghostMessages", "mutualWishes",
          // B54-B: F05/F23/F25/F22 counts picked (REV-08).
          "memoryEntries", "memorySearches",
          "translationGlossary", "draftHandovers",
          // B55-B: F28/F35/F33/F34 counts picked (REV-08).
          "switchProposals", "saidSessions",
          "jokeEntries", "micSessions",
          // B56-B: F27/F29 counts picked (REV-08).
          "minuteSessions", "soundTables",
          // B57-B: F56/F40 counts picked (REV-08).
          "bluffRounds", "shieldPosts",
          // B58-B: F37/F41/F48/F42/F38 counts picked.
          "verseSessions", "fusionSessions",
          "shotSessions", "meshRelay",
          "mysterySessions",
          // B59-B: F43/F39/F45/F50/F53/F54/F49 picked.
          "surpriseSessions", "favourLoops",
          "splitLedgers", "promisePacts", "fairDraws",
          "borrowBoard", "momentPools",
          "xGateEvaluations", "doubleLockConsents",
          "messageLayerAudiences", "vaultConsents") },
      { name: "attachments", format: "application/zip",
        counts: pick("attachments", "attachmentBytes",
          "attachmentGrants") },
      { name: "notifications_and_invites",
        format: "application/json",
        // B42-A: pushVault picked here so section counts keep
        // partitioning categories (REV-08).
        counts: pick("pushTokens", "pushVault", "reminderJobs",
          "invitesIssued") },
      { name: "mls_coordination", format: "application/json",
        counts: pick("mlsKeyPackagesLive", "mlsRosterMemberships",
          "mlsWelcomesPending", "mlsClaimsMade",
          "mlsRekeyPending") },
    ],
    excludedCategories: [
      "session_tokens", "refresh_tokens", "push_token_values",
      "device_private_keys", "other_accounts_private_data",
      "blocks_received",
    ],
  };
}

// Deletion preview: what a future deletion would remove outright,
// what it would have to retain/anonymize (shared-room history and
// audit/MLS ledgers cannot simply vanish without breaking other
// members' history or FK integrity), and hard blockers that need
// a user action first. Deletes nothing. graceDays is null until
// the owner sets a deletion grace policy.
export async function deletionPreview(db, accountId, now) {
  const when = at(now);
  const c = await counts(db, accountId, when);
  const blockers = blockersOf(c);
  return {
    previewOnly: true,
    generatedAt: when.toISOString(),
    eligible: blockers.length === 0,
    graceDays: null,
    blockers,
    wouldDelete: wouldDeleteOf(c),
    retainedOrAnonymized: retainedOf(c),
  };
}

// REV-08 deletion SCHEDULE preview: the next step toward a real
// deletion, still preview-only. Nothing is scheduled
// (schedule.state "not_scheduled", every date null, graceDays
// policy-null), nothing is deleted, and the IdP subject is not
// unlinked; the shape only spells out the steps a real deletion
// would have to take, the succession options for each blocker
// class, and the IdP-subject unlink step with its undecided
// re-registration policy. The subject value itself never appears
// (subjectValueIncluded false). Step order is a proposal: the
// IdP unlink cannot share a transaction with the database
// deletion, so a real implementation needs an idempotent,
// retryable ordering that never half-deletes; that design and
// the grace/cancellation policy are owner decisions.
export async function deletionSchedulePreview(db, accountId, now) {
  const when = at(now);
  const c = await counts(db, accountId, when);
  const blockers = blockersOf(c);
  return {
    previewOnly: true,
    generatedAt: when.toISOString(),
    deletionAvailable: false,
    eligible: blockers.length === 0,
    graceDays: null,
    schedule: {
      state: "not_scheduled",
      startsAt: null,
      graceEndsAt: null,
      deletesAt: null,
      cancellableUntil: null,
    },
    reauth: reauthOf(),
    blockers,
    wouldDelete: wouldDeleteOf(c),
    retainedOrAnonymized: retainedOf(c),
    succession: {
      ownedGroupRoomsWithOtherMembers: {
        count: c.ownedGroupRoomsWithOtherMembers,
        options: ["transfer_ownership", "close_room"],
      },
      mlsSoleRosterOpenGroups: {
        count: c.mlsSoleRosterOpenGroups,
        options: ["add_successor_and_rekey", "close_group"],
      },
    },
    idpSubject: {
      unlinkRequired: true,
      step: "unlink_idp_subject",
      timing: "after_grace_period",
      reRegistrationPolicy: null,
      subjectValueIncluded: false,
    },
    steps: [
      { step: "reauthenticate", required: true },
      { step: "resolve_blockers", required: blockers.length > 0 },
      { step: "grace_period", required: true, graceDays: null },
      { step: "revoke_sessions_and_devices", required: true },
      { step: "unlink_idp_subject", required: true },
      { step: "delete_account_data", required: true },
      { step: "retain_or_anonymize_shared_history", required: true },
    ],
  };
}

// Authenticated service form, same (database, resolve, clock)
// shape as the other modules; wired in sessions.mjs as
// session.privacy. Account identity comes only from resolve().
// rpc.mjs fails closed with `unavailable` if this is unwired.
export function privacyService(database, resolve, clock = Date.now) {
  if (typeof clock !== "function")
    throw new Error("privacy clock must be a function");
  // B58-C: database.transaction/resolve were re-read per op
  // (swapping either after wiring retargeted the preview,
  // verified EVIL), shapeless wiring and a throwing clock /
  // principal getter crashed raw. Pin transaction (intrinsic
  // bind) + resolve exactly once; unreadable wiring is the
  // pinned unavailable, a shapeless principal sign_in, and
  // a broken clock unavailable (counts at() parity).
  let pinnedTx = null;
  try {
    // B62-C: array/function database pinned its transaction
    // (enrollment B61-C parity); plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const run = async (access, preview) => {
    check(pinnedTx !== null && resolveFn !== null, "unavailable");
    return pinnedTx(async (db) => {
      const raw = await resolveFn(db, access);
      let accountId;
      // B62-C: array/function principal bound identity.
      try { accountId = raw && typeof raw === "object" &&
        !Array.isArray(raw) ? raw.accountId : null; }
      catch { accountId = null; }
      check(uuidOk(accountId), "sign_in");
      let now;
      try { now = clock(); } catch { check(false, "unavailable"); }
      return preview(db, accountId, now);
    });
  };
  return {
    exportPreview: (access) => run(access, exportPreview),
    exportManifestPreview: (access) =>
      run(access, exportManifestPreview),
    deletionPreview: (access) => run(access, deletionPreview),
    deletionSchedulePreview: (access) =>
      run(access, deletionSchedulePreview),
  };
}
