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
// Presence/availability/call state is in-memory only (no tables),
// so it has no preview category; it dies with the process/session.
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
  check(db && typeof db.query === "function" && uuidOk(accountId));
  const row = await one(db, `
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
        AS "mlsRekeyPending"`,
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
    "directPairs", "mlsRekeyPending"];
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
});
const retainedOf = (c) => ({
  eventsSent: c.eventsSent,
  pollsCreated: c.pollsCreated,
  meetupsCreated: c.meetupsCreated,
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
        counts: pick("friends", "blocksIssued") },
      { name: "rooms_and_memberships", format: "application/json",
        counts: pick("activeMemberships", "roomsOwned",
          "openRoomsOwned", "directPairs") },
      { name: "messages_and_activity", format: "application/json",
        counts: pick("eventsSent", "pollsCreated", "pollVotes",
          "meetupsCreated", "meetupRsvps", "scheduledPending",
          "scheduledSettled",
          "chatPrefs", "savedMessages") },
      { name: "attachments", format: "application/zip",
        counts: pick("attachments", "attachmentBytes",
          "attachmentGrants") },
      { name: "notifications_and_invites",
        format: "application/json",
        counts: pick("pushTokens", "reminderJobs", "invitesIssued") },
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
  const run = (access, preview) =>
    database.transaction(async (db) => {
      const principal = await resolve(db, access);
      return preview(db, principal.accountId, clock());
    });
  return {
    exportPreview: (access) => run(access, exportPreview),
    exportManifestPreview: (access) =>
      run(access, exportManifestPreview),
    deletionPreview: (access) => run(access, deletionPreview),
    deletionSchedulePreview: (access) =>
      run(access, deletionSchedulePreview),
  };
}
