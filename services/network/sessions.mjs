// Internal session lifecycle. A caller may issue only after external provider
// verification AND device proof. This module performs neither ceremony.
// Authentication is resolved again inside each delivery transaction.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { delivery, NetworkFailure } from "./delivery.mjs";
import { relationships } from "./relationships.mjs";
import { polls } from "./polls.mjs";
import { scheduledQueue } from "./scheduled.mjs";
import { presenceService } from "./presence.mjs";
import { chatControls } from "./chat-controls.mjs";
import { callService } from "./calls.mjs";
import { availabilityService } from "./availability.mjs";
import { moodService } from "./mood.mjs";
import { branchService } from "./branches.mjs";
import { fairMeetService } from "./fairmeet.mjs";
import { dateKeeperService } from "./datekeeper.mjs";
import { sinceLeftService } from "./since-left.mjs";
import { claimCoverService } from "./claim-cover.mjs";
import { universeService } from "./universe.mjs";
import { homeCircleService } from "./home-circle.mjs";
import { skyClockService } from "./sky-clock.mjs";
import { focusOrbitService } from "./focus-orbit.mjs";
import { pulseService } from "./pulse.mjs";
import { echoService } from "./echo.mjs";
import { wrappedService } from "./wrapped.mjs";
import { liveThoughtsService } from "./live-thoughts.mjs";
import { blindTypingService } from "./blind-typing.mjs";
import { invisibleCallService } from "./invisible-call.mjs";
import { teleportService } from "./teleport.mjs";
import { digitalTouchService } from "./digital-touch.mjs";
import { parallelWatchService } from "./parallel-watch.mjs";
import { ghostService } from "./ghost.mjs";
import { doubleLockService } from "./double-lock.mjs";
import { messageLayerService } from "./message-layers.mjs";
import { friendshipVaultService } from "./friendship-vault.mjs";
import { mutualWishesService } from "./mutual-wishes.mjs";
import { memoryEngineService } from "./memory-engine.mjs";
import { memorySearchService } from "./memory-search.mjs";
import { liveTranslationService } from "./live-translation.mjs";
import { messageTeleportService } from "./message-teleport.mjs";
import { addaSwitchService } from "./adda-switch.mjs";
import { whoSaidItService } from "./who-said-it.mjs";
import { insideJokeService } from "./inside-joke.mjs";
import { passTheMicService } from "./pass-the-mic.mjs";
import { sameMinuteService } from "./same-minute.mjs";
import { soundTablesService } from "./sound-tables.mjs";
import { bluffMeterService } from "./bluff-meter.mjs";
import { timeShieldService } from "./time-shield.mjs";
import { multiverseService } from "./multiverse.mjs";
import { fusionService } from "./fusion.mjs";
import { groupShotService } from "./group-shot.mjs";
import { nearbyMeshService } from "./nearby-mesh.mjs";
import { mysteryService } from "./mystery.mjs";
import { surpriseRoomService } from "./surprise-room.mjs";
import { favourLoopService } from "./favour-loop.mjs";
import { splitSettleService } from "./split-settle.mjs";
import { promisePactService } from "./promise-pact.mjs";
import { fairDrawService } from "./fair-draw.mjs";
import { borrowBoardService } from "./borrow-board.mjs";
import { momentPoolService } from "./moment-pool.mjs";
import { xGateService } from "./x-gates.mjs";
import { attachments } from "./attachments.mjs";
import { mediaGrants as createMediaGrants } from "./media-grants.mjs";
import { pushTokens } from "./push-tokens.mjs";
import { inbox } from "./inbox.mjs";
import { reminderWorker, validateReminderJob,
  createReminderDispatcher } from "./reminders.mjs";
import { notificationDispatcher,
  syntheticPushProvider } from "./notifications.mjs";
import { workers } from "./workers.mjs";
import { mlsService, queueDeviceRevocation } from "./mls.mjs";
import { databaseCleanup } from "./cleanup.mjs";
import { meetups } from "./meetups.mjs";
import { audit } from "./audit.mjs";
import { privacyService } from "./privacy.mjs";

const token = () => randomBytes(32).toString("base64url");
const hash = value => createHash("sha256").update(value).digest("base64url");
const valid = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const uuid = value => typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const denied = () => {throw new NetworkFailure("sign_in");};
const one = async (db,sql,params) => (await db.query(sql,params)).rows[0];
const accessMs = 10*60_000, familyMs = 24*60*60_000;
// B6-B AB1: a session minted while the clock was stepped
// forward (then corrected) had access_until/expires_at years
// out, and every check was only `expiry > now` -- an immortal
// access token, and rotate kept minting fresh access pairs
// against the far-future family deadline (verified +10y).
// A live stamp further out than its whole lifetime (+60 s
// skew for a small backward step) is a broken clock, not a
// session: resolve refuses it, rotate ends the family, and
// issue reaps such families instead of counting them live.
const clockSkewMs = 60_000;
const futureDated = (at, accessUntil, expiresAt) =>
  accessUntil > at + accessMs + clockSkewMs ||
  expiresAt > at + familyMs + clockSkewMs;
// REV-07A: concurrent-refresh grace window (see rotate).
const refreshGraceMs = 10_000;

// REV-07A: evictionNotice is an additive, default-OFF flag. The
// issue() response contract is exact keys
// {access,refresh,accessUntil,expiresAt}; with the flag off the
// shape is byte-for-byte the old one and evictions surface
// only via session_evicted audit rows. Turning it on adds
// evictedSessions (count of families this issue ended) so a
// client can tell the user another sign-in displaced an older
// one. REV-09B wiring: the only env path is the
// eviction_notice feature flag (flags.mjs: default off
// everywhere, lab opt-in, staging synthetic-ack only,
// production/unknown forced off; config.mjs startup-refuses an
// explicit opt-in in production/unknown/staging-no-ack).
// Entrypoints pass enabled("eviction_notice") explicitly:
// server.mjs (RPC/refresh session; never issues), and the two
// real issue() callers enrollment.mjs + device-approval.mjs.
// Any other sessions() construction stays off. Only the exact
// boolean true enables it; a truthy non-boolean never does.
export function sessions(database, clock = Date.now,
  options = {}) {
  // B52-C: options were destructured in the signature, so a
  // throwing option getter crashed construction raw (the error
  // may embed the guarded wiring value), and database.
  // transaction/snapshot were re-read per op -- swapping either
  // after wiring retargeted issue/scope/admissionIdentity and
  // every sub-service handed the original database object
  // (verified). Snapshot each option field exactly once and
  // pin transaction/snapshot (intrinsic bind) into a frozen
  // facade that is the only database the impl and its
  // sub-services ever see. Unreadable wiring fails closed per
  // field: feature gates off, TURN null (no minting), and the
  // provider options become enabled-but-unwired (pushVault
  // register refuses instead of hash-only, media complete
  // refuses instead of metadata-only, pushDispatch wake-ups
  // refuse instead of synthetic-settling, an unreadable
  // reminderProvider is an invalid provider, never the
  // synthetic default). A shapeless/unreadable transaction
  // keeps today's pinned construction refusal (mlsService),
  // never the raw getter error. No provider/credential claim;
  // every gate default is unchanged (OFF).
  const snap = (field, dflt, unreadable = dflt) => {
    try {
      // B62-C: array/function options honoured provider/gate
      // fields; shapeless options are unreadable wiring
      // (provider fields enabled-but-unwired, gates off).
      if (Array.isArray(options) ||
          typeof options === "function") return unreadable;
      if (!options || typeof options !== "object") return dflt;
      const value = options[field];
      return value === undefined ? dflt : value;
    } catch { return unreadable; }
  };
  let mlsRetention = snap("mlsRetention", null);
  try {
    // Nested policy snapshotted once too: cleanup.mjs reads
    // these fields at construction, so a throwing/flipping
    // getter there crashed sessions() raw / could arm pruning
    // the validated shape never saw. Unreadable = pruning off.
    if (mlsRetention && typeof mlsRetention === "object" &&
        !Array.isArray(mlsRetention))
      mlsRetention = { enabled: mlsRetention.enabled,
        retentionDays: mlsRetention.retentionDays,
        dryRun: mlsRetention.dryRun };
  } catch { mlsRetention = null; }
  const pinnedOptions = {
    evictionNotice: snap("evictionNotice", false),
    mlsRetention,
    f26Reminders: snap("f26Reminders", false),
    reminderProvider: snap("reminderProvider", null, {}),
    durableAvailability: snap("durableAvailability", false),
    webrtcSignalHardening: snap("webrtcSignalHardening", false),
    turnConfig: snap("turnConfig", null),
    pushVault: snap("pushVault", null,
      { enabled: true, key: null }),
    mediaGrants: snap("mediaGrants", null,
      { enabled: true, mode: null, objectStore: null }),
    f30SinceLeft: snap("f30SinceLeft", false),
    f32ClaimCover: snap("f32ClaimCover", false),
    f47FocusOrbit: snap("f47FocusOrbit", false),
    pushDispatch: snap("pushDispatch", null,
      { enabled: true, mode: null, provider: null }),
    // Unreadable bound: NaN trips the impl's pinned
    // reminderMaxAttempts refusal when f26 is on, inert off.
    reminderMaxAttempts: snap("reminderMaxAttempts", 5, NaN),
    // Unreadable replay window: 0 is the strict one-time rule.
    attachmentRedeemReplayMs: snap("attachmentRedeemReplayMs", 0),
  };
  const pinDb = (name) => {
    try {
      // B62-C: array/function database pinned transaction/
      // snapshot; plain-object database only.
      if (!database || typeof database !== "object" ||
          Array.isArray(database)) return null;
      const fn = database[name];
      return typeof fn === "function"
        ? Function.prototype.bind.call(fn, database) : null;
    } catch { return null; }
  };
  const pinnedDatabase = Object.freeze({
    transaction: pinDb("transaction"),
    snapshot: pinDb("snapshot"),
  });
  // B53-C: the clock argument was passed through
  // unsnapshotted to the impl and every sub-service. A
  // non-function clock crashed construction raw out of
  // whichever sub-service checked first (mlsService), and a
  // throwing clock crashed scope/issue raw out of nowMs
  // instead of the pinned sign_in denial a non-finite clock
  // already got (both verified). Snapshot it once behind a
  // pinned wrapper: unreadable/non-function/throwing/
  // non-number readings are the NaN broken clock every
  // consumer already fails closed on (enrollment/
  // device-approval readClock parity); finite readings pass
  // through unchanged. The wrapper is the only clock the
  // impl and its sub-services ever see.
  const clockFn = clock === undefined ? Date.now
    : typeof clock === "function" ? clock : null;
  const pinnedClock = () => {
    if (clockFn === null) return NaN;
    try {
      const value = clockFn();
      return typeof value === "number" ? value : NaN;
    } catch { return NaN; }
  };
  return sessionsImpl(pinnedDatabase, pinnedClock, pinnedOptions);
}

function sessionsImpl(database, clock = Date.now,
  { evictionNotice = false, mlsRetention = null,
    // B1-A F26/F09 wiring prep: exact-true only, entrypoint passes
    // flags.enabled("f26_reminders") && flags.enabled("b05")
    // (default OFF everywhere; staging synthetic-ack only;
    // production forced off). When on: meetup create/RSVP/cancel
    // and poll_convert sync reminder jobs in-transaction, and the
    // worker tick validates (cancel/RSVP/mute/F09-quiet) and
    // dispatches via a SYNTHETIC provider with a content-free
    // payload. reminderProvider, if injected, must also be
    // synthetic (createReminderDispatcher refuses otherwise):
    // real FCM/APNs are absent (hashed-only tokens), so no push
    // delivery or OS alarm is claimed. reminderMaxAttempts bounds
    // job-level retries (1..10, default 5).
    f26Reminders = false, reminderProvider = null,
    // B38-B IQ-06/F09: exact-true only, entrypoint passes
    // flags.enabled("f09_durable_availability") &&
    // flags.enabled("b05") (default OFF everywhere; staging
    // synthetic-ack only; production forced off). When on,
    // availability entry/tombstone/version persist in
    // orbit_availability (migration 033) instead of process
    // memory; ops and semantics are unchanged.
    durableAvailability = false,
    // B40-C: exact-true only, entrypoint passes
    // flags.enabled("b37_webrtc_hardening") && flags.enabled("b03")
    // (default OFF everywhere; staging synthetic-ack only;
    // production forced off). When on, call_signal payloads must
    // pass webrtc-signaling validation before enqueue; off is
    // today's opaque relay. No allowPrivateHost path exists here.
    webrtcSignalHardening = false,
    // B43-C: TURN credential minting behind call-party
    // authorization, exact-true only: turnConfig = { enabled,
    // mode, urls, secret, ttlSeconds?, relayRequired? } where
    // the entrypoint passes enabled =
    // flags.enabled("b37_webrtc_hardening") &&
    // flags.enabled("b03") (default OFF everywhere; staging
    // synthetic-ack only; production forced off), mode =
    // config.mode, and urls/secret are the integrator-injected
    // coturn deployment config (server.mjs has none yet and
    // passes nulls: enabling the flag alone mints nothing,
    // call_ice_servers fails closed `unavailable`). Only
    // lab/staging mint even if handed in directly; config is
    // snapshotted in callService. See calls.mjs.
    turnConfig = null,
    // B41-C: durable sealed push-token vault, exact-true only:
    // pushVault = { enabled, key } where the entrypoint passes
    // enabled = flags.enabled("b37_push_vault") &&
    // flags.enabled("a07") (default OFF everywhere; staging
    // synthetic-ack only; production forced off) and key is the
    // integrator-injected 32-byte vault key (KMS custody is an
    // owner gate; server.mjs has no key source yet). Enabled
    // without a valid key fails push_register closed; off is
    // today's hash-only registry. See push-tokens.mjs.
    pushVault = null,
    // B42-C: encrypted media grants wired to the durable
    // attachment manifest, exact-true only: mediaGrants =
    // { enabled, mode, objectStore } where the entrypoint passes
    // enabled = flags.enabled("b37_media_grants") &&
    // flags.enabled("a07") (default OFF everywhere; staging
    // synthetic-ack only; production forced off), mode =
    // config.mode, and objectStore is the integrator-injected
    // provider (server.mjs has none yet and passes null).
    // Enabled + valid store + lab/staging mode exposes the
    // internal session.media facade (no RPC op) authorized by
    // attachments.authorizeMedia and makes attachment_complete
    // byte-verified; enabled without that fails complete closed
    // and session.media is null; off is today's metadata-only
    // lifecycle. See attachments.mjs / media-grants.mjs.
    mediaGrants = null,
    // B44-B F30 Since You Left, exact-true only: entrypoint
    // passes flags.enabled("f30_since_left") &&
    // flags.enabled("b05") (default OFF everywhere; staging
    // synthetic-ack only; production forced off). When on,
    // meetup/poll/member transitions write the digest change
    // log in-transaction; off, source ops write nothing there
    // and digest ops stay flag-gated unavailable in rpc.
    f30SinceLeft = false,
    // B45-B F32 Claim & Cover, exact-true only: entrypoint
    // passes flags.enabled("f32_claim_cover") &&
    // flags.enabled("b05") (default OFF everywhere; staging
    // synthetic-ack only; production forced off). When on, an
    // active meetup cover grants that meetup's cancel right
    // in meetups.mjs; off, no cover right exists and cover
    // ops stay flag-gated unavailable in rpc.
    f32ClaimCover = false,
    // B47-B F47 Focus Orbit quietCheck composition, exact-true
    // only: entrypoint passes flags.enabled("f47_focus_orbit")
    // && flags.enabled("b05") (default OFF everywhere; staging
    // synthetic-ack only; production forced off). When on, an
    // active focus session suppresses synthetic message/call
    // dispatch and defers/suppresses reminder validation like
    // F09 quiet; off, dispatch ignores focus entirely and
    // focus ops stay flag-gated unavailable in rpc.
    f47FocusOrbit = false,
    // B44-C: content-free push dispatch wiring, exact-true only:
    // pushDispatch = { enabled, mode, provider } where the
    // entrypoint passes enabled =
    // flags.enabled("b37_push_dispatch") && flags.enabled("a07")
    // (default OFF everywhere; staging synthetic-ack only;
    // production forced off), mode = config.mode, and provider
    // is the integrator-injected dispatch adapter (e.g.
    // push-vault.mjs fcmDispatchAdapter over the durable vault;
    // server.mjs has no FCM/APNs credentials yet and passes
    // null). Wired (enabled + lab/staging + provider.send):
    // notificationDispatcher + its retries tick in
    // workers.runOnce({}) even without f26, validated f26
    // reminders dispatch through the provider instead of the
    // synthetic one, and session.pushDispatch.dispatchWakeup
    // sends content-free message/call wake-ups. Enabled but
    // unwired (no/invalid provider, production/unknown mode):
    // dispatchWakeup fails closed `unavailable` and reminders
    // are never settled via the synthetic provider. Off/truthy:
    // today's behaviour, facade null. See below.
    pushDispatch = null,
    reminderMaxAttempts = 5,
    // REV-09C: redeem replay window, default 0 (strict one-time).
    // No env/flag path; server.mjs does not set it. See
    // attachments.mjs header for bounds/theft analysis.
    attachmentRedeemReplayMs = 0 } = {}) {
  // B2-B W6: a non-finite clock previously failed only by
  // accident (Invalid Date reaching pg) in resolve, and the
  // expiry comparisons (+access_until <= NaN) are all false,
  // so any path that skipped the device-activity write would
  // have resolved an expired session. Deny cleanly instead.
  const nowMs = () => {
    const value = clock();
    if (!Number.isFinite(value)) denied();
    return value;
  };
  function pair(at, deadline) {
    const access = token(), refresh = token();
    return { access, refresh, accessUntil: new Date(Math.min(at+accessMs,deadline)), expiresAt: new Date(deadline) };
  }
  // Codex lock discipline (would be reverted by PR #18 as-is):
  // every account-wide session/device mutation takes advisory
  // 246187103 before any session/device row lock. Token discovery
  // is a non-locking hint only; resolve() still authenticates
  // under lock after it. Union issue() keeps its documented
  // per-account+device 246187109 instead of 103 (enrollment
  // identity->thumbprint->device-SHARE->issue cycle analysis).
  async function lockAccount(db, accountId) {
    await db.query("SELECT pg_advisory_xact_lock(246187103, hashtext($1))",
      [accountId]);
  }
  async function lockAccessAccount(db, access) {
    if (!valid(access)) denied();
    const hint = await one(db, `SELECT account_id FROM orbit_sessions
      WHERE access_hash=$1 AND ended_at IS NULL`, [hash(access)]);
    if (!hint) denied();
    await lockAccount(db, hint.account_id);
    return hint.account_id;
  }
  async function activeDevice(db, account, device, includeActivity = false) {
    // REV13: only ordinary resolved operations need the activity
    // column; issuance/rotation/import paths must not gain it.
    return one(db,`SELECT ${includeActivity ? "id,last_seen_at" : "id"} FROM orbit_devices
      WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE`,[device,account]);
  }
  async function end(db,id,at) {
    await db.query(`UPDATE orbit_sessions SET ended_at=$2,access_hash=NULL
      WHERE id=$1 AND ended_at IS NULL`,[id,at]);
  }
  // REV-08 adversarial: refresh_grace / session_evicted audit
  // rows were attempted under a savepoint that swallowed EVERY
  // error while migration 029's CHECK rejected the new events.
  // Migration 030 (in the migrate() list, applied before traffic)
  // widens the CHECK, so the savepoint only served to silently
  // drop security audit rows on any other failure, breaking
  // audit.mjs's invariant that a security action cannot commit
  // without its audit row. Both events now use strict audit().
  async function issue(verified) {
    // Only an internal verified provider/device adapter may call this.
    // Never map untrusted request fields directly to this argument.
    // B51-C: verified fields were re-read across awaits (deviceId
    // seven times), so a flipping getter validated device proof
    // for one device and minted the session for another device of
    // the same account; a throwing getter crashed raw instead of
    // sign_in. Snapshot exactly once, bound like enrollment
    // (issuer/subject 1..512), and use only the snapshot. The
    // account id is likewise snapshotted once before use.
    let issuer, subject, deviceId;
    try {
      issuer = verified?.issuer;
      subject = verified?.subject;
      deviceId = verified?.deviceId;
    } catch { denied(); }
    if (typeof issuer !== "string" || issuer.length < 1 ||
        issuer.length > 512 || typeof subject !== "string" ||
        subject.length < 1 || subject.length > 512 ||
        !uuid(deviceId)) denied();
    return database.transaction(async db => {
      const accountRow = await one(db,"SELECT id FROM orbit_accounts WHERE issuer=$1 AND subject=$2",
        [issuer,subject]);
      let accountId;
      try { accountId = accountRow?.id; } catch { denied(); }
      if (typeof accountId !== "string" || accountId.length < 1 ||
          accountId.length > 128) denied();
      const account = { id: accountId };
      // REV-07A: serialize issue per account+device so the
      // family-cap eviction below cannot TOCTOU (concurrent
      // issues each keeping 4 and inserting, ending over cap or
      // evicting each other's fresh family). New advisory
      // namespace 246187109 keyed by "accountId:deviceId".
      // Deliberately NOT the account-device lock 246187103:
      // enrollment bindDevice holds identity(104)->thumbprint
      // (105)->device row FOR SHARE and then calls issue(), while
      // revocation holds 103 and waits for the device row UPDATE;
      // issue() taking 103 would close that cycle and deadlock.
      // Nobody takes 109 and then 103/104/105, and revocation
      // never takes 109: issue either commits before the revoke
      // UPDATE (the new family then fails every later device
      // recheck) or its activeDevice FOR SHARE waits and sees
      // revoked_at. hashtext collisions only add serialization.
      await db.query("SELECT pg_advisory_xact_lock(246187109, hashtext($1))",
        [account.id + ":" + deviceId]);
      if (!await activeDevice(db,account.id,deviceId)) denied();
      const at=nowMs(), p=pair(at,at+familyMs), id=randomUUID();
      // B6-B AB1: reap broken-clock families (see futureDated)
      // so they neither count toward the cap below nor survive
      // as immortal refresh families.
      await db.query(
        `UPDATE orbit_sessions SET ended_at=$3,access_hash=NULL
         WHERE account_id=$1 AND device_id=$2 AND ended_at IS NULL
           AND expires_at>$4`,
        [account.id,deviceId,new Date(at),
         new Date(at+familyMs+clockSkewMs)]);
      // A10: cap live session families per device (5). Issuing a
      // sixth ends the oldest family instead of accumulating
      // unbounded 24h bearer families on one device. REV-07A:
      // eviction+insert run under the 109 lock, so the cap is
      // exact under concurrency; RETURNING ids feed the
      // session_evicted audit rows (one per evicted family, so
      // the evicted count is derivable from the audit trail).
      const {rows:evicted} = await db.query(
        `UPDATE orbit_sessions SET ended_at=$3,access_hash=NULL
        WHERE id IN (SELECT id FROM orbit_sessions
          WHERE account_id=$1 AND device_id=$2 AND ended_at IS NULL
            AND expires_at>$3 ORDER BY expires_at DESC,id DESC OFFSET 4)
        RETURNING id`,
        [account.id,deviceId,new Date(at)]);
      await db.query(`INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,access_until,expires_at)
        VALUES($1,$2,$3,$4,$5,$6)`,[id,account.id,deviceId,hash(p.access),p.accessUntil,p.expiresAt]);
      await db.query("INSERT INTO orbit_refresh(hash,session_id) VALUES($1,$2)",[hash(p.refresh),id]);
      await audit(db,"session_issued",account.id,deviceId);
      for (const row of evicted)
        await audit(db,"session_evicted",account.id,row.id);
      return evictionNotice === true
        ? {...p, evictedSessions: evicted.length} : p;
    });
  }

  async function resolve(db, access, recordActivity = true) {
    if (!valid(access)) denied();
    const a = await one(db,`SELECT id,account_id,device_id,access_until,expires_at
      FROM orbit_sessions WHERE access_hash=$1 AND ended_at IS NULL FOR SHARE`,[hash(access)]);
    const at=nowMs();
    if (!a || +a.access_until<=at || +a.expires_at<=at ||
        futureDated(at,+a.access_until,+a.expires_at)) denied();
    const device = await activeDevice(db,a.account_id,a.device_id,recordActivity);
    if (!device) denied();
    // Device activity for the trusted-device list, throttled to one
    // write per minute per device. Timestamp only, no IP/location.
    // A7: this UPDATE runs while the txn holds FOR SHARE on the
    // device row (activeDevice). Concurrent resolves of one device
    // each held SHARE and each tried to upgrade via UPDATE —
    // deadlock (40P01) on real PostgreSQL, invisible on embedded
    // PGlite's serialized transactions. Best-effort instead: only
    // the txn that wins a non-blocking advisory try-lock updates;
    // others skip (their SHARE locks release at commit, so the
    // winner's UPDATE cannot cycle). Hash collisions only skip an
    // occasional activity write.
    // REV13: the SHARE-locked row's timestamp lets fresh activity
    // skip both probes (exact 60 s still fresh). Stale/null keeps
    // codex discipline: advisory try-lock, then a SKIP LOCKED
    // NO KEY UPDATE stale recheck -- a contender must never wait
    // to upgrade the device row while holding session SHARE.
    // Account-wide mutations pass recordActivity=false and skip
    // the write entirely (no upgraded device held while updating
    // many sessions).
    if (recordActivity &&
        (device.last_seen_at == null || +device.last_seen_at < at - 60_000)) {
      const {rows:[gate]} = await db.query(
        "SELECT pg_try_advisory_xact_lock(246187106, hashtext($1)) AS locked",
        [a.device_id]);
      if (gate.locked) {
        const stale = await one(db, `SELECT id FROM orbit_devices WHERE id=$1
          AND (last_seen_at IS NULL OR last_seen_at < $2::timestamptz - interval '60 seconds')
          FOR NO KEY UPDATE SKIP LOCKED`, [a.device_id,new Date(at)]);
        if (stale) await db.query("UPDATE orbit_devices SET last_seen_at=$2 WHERE id=$1",
          [a.device_id,new Date(at)]);
      }
    }
    return {accountId:a.account_id,deviceId:a.device_id,sessionId:a.id};
  }

  // REV12 hand-port (B36-B): rate admission only -- one read-only
  // snapshot query, not an authorization capability. Every operation
  // must still resolve under its own SQL locks; this hint cannot
  // confer access after rotate/revoke/expiry. No device-activity
  // write, no row locks ahead of actual work. Union AB1 guard kept:
  // future-dated (broken-clock) sessions get no admission identity.
  async function admissionIdentity(access) {
    if (!valid(access)) return null;
    const at = nowMs();
    const sql = `SELECT s.account_id, s.device_id,
        s.access_until, s.expires_at
      FROM orbit_sessions s JOIN orbit_devices d
        ON d.id=s.device_id AND d.account_id=s.account_id
      WHERE s.access_hash=$1 AND s.ended_at IS NULL
        AND s.access_until>$2 AND s.expires_at>$2 AND d.revoked_at IS NULL`;
    const params = [hash(access),new Date(at)];
    // REV13: PostgreSQL runs this single read in an implicit
    // transaction (no BEGIN/COMMIT, no row locks); embedded/test
    // adapters without snapshot keep the explicit-transaction path.
    const {rows} = typeof database.snapshot === "function"
      ? await database.snapshot(sql,params)
      : await database.transaction(db => db.query(sql,params));
    const row = rows[0];
    if (!row || futureDated(at,+row.access_until,+row.expires_at))
      return null;
    return {accountId:row.account_id,deviceId:row.device_id};
  }

  // B52-B F02: presence consults the call service's
  // inCall for invisible-call hiding; callsApi is built
  // just below, so pass a late-bound probe (absent until
  // then = no hiding, construction order only).
  // B53-A BA53-3: the probe re-read callsApiRef.inCall per
  // roomState, so swapping session.calls.inCall after
  // wiring retargeted hiding (verified: invisible in-call
  // member exposed). Pin the function exactly once
  // (intrinsic bind, B52-C parity) when callsApi is built;
  // the exposed facade object is then inert for presence.
  let inCallPinned = null, inCallPinFailed = false;
  const presenceApi = presenceService(database, resolve, clock,
    { inCall: (accountId) => {
        if (inCallPinned) return inCallPinned(accountId);
        // Pin failure fails closed in presence (BA53-3);
        // the construction window before callsApi exists
        // is unreachable from outside sessions().
        if (inCallPinFailed)
          throw new Error("inCall wiring unreadable");
        return false;
      } });
  // B44-A: a throwing turnConfig getter crashed sessions()
  // construction outright (media wiring parity, B43-A).
  // Unreadable TURN wiring fails closed: no minting.
  let turnForCalls = null;
  try {
    turnForCalls = turnConfig?.enabled === true ? turnConfig : null;
  } catch { turnForCalls = null; }
  const callsApi = callService(database, resolve, clock,
    { signalHardening: webrtcSignalHardening === true,
      turn: turnForCalls });
  try {
    if (typeof callsApi.inCall === "function")
      inCallPinned = Function.prototype.bind.call(
        callsApi.inCall, callsApi);
  } catch { inCallPinned = null; }
  if (!inCallPinned) inCallPinFailed = true;
  const availabilityApi = availabilityService(database, resolve, clock,
    { durable: durableAvailability === true });
  const mlsApi = mlsService(database, resolve, clock);

  async function rotate(refresh) {
    if (!valid(refresh)) denied();
    const result = await database.transaction(async db => {
      const key=hash(refresh);
      const found=await one(db,"SELECT session_id FROM orbit_refresh WHERE hash=$1",[key]);
      if (!found) return;
      const s=await one(db,"SELECT * FROM orbit_sessions WHERE id=$1 FOR UPDATE",[found.session_id]);
      if (!s || s.ended_at) return;
      const current=await one(db,"SELECT used_at FROM orbit_refresh WHERE hash=$1",[key]);
      const at=nowMs(), now=new Date(at);
      // B22-B AR4: every rotation inserts a refresh row and
      // nothing bounded rows per family -- a rotate loop inside
      // the 24 h family life minted rows without bound (the
      // per-token HTTP bucket rotates with the token; cleanup
      // reaps used rows only after 30 days). Legit rotation is
      // at most once per 10-minute access life (~144/day, grace
      // doubling included); cap the family at 1000 rows and end
      // it like an expired one instead of growing storage.
      const {n:familyRows}=await one(db,
        "SELECT count(*)::int AS n FROM orbit_refresh WHERE session_id=$1",
        [s.id]);
      if (familyRows>=1000) {
        await end(db,s.id,now);
        return;
      }
      const deviceActive=await activeDevice(db,s.account_id,s.device_id);
      // B6-B AB1: a future-dated family deadline (broken clock
      // at issue, since corrected) must not keep rotating;
      // end the family like an expired one. access_until is
      // not window-checked here: it may legitimately be past
      // (that is what refresh is for).
      if (!current || +s.expires_at<=at ||
          +s.expires_at>at+familyMs+clockSkewMs || !deviceActive) {
        // Commit family invalidation before reporting the error.
        await end(db,s.id,now);
        if (current?.used_at)
          await audit(db,"refresh_reuse",s.account_id,s.device_id);
        return;
      }
      if (current.used_at) {
        // REV-07A concurrent-refresh grace. Two in-flight
        // refreshes of one token (app retry / two tabs) used to
        // nuke the family for the loser AND the winner. The
        // winner's new refresh cannot be returned (only its hash
        // is stored), so within a short grace the immediately
        // previous token instead rotates the successor chain
        // once more and returns that fresh pair. Eligibility,
        // all checked under the session row FOR UPDATE above so
        // concurrent rotates serialize:
        //  - used_at within refreshGraceMs, and
        //  - no refresh row was used after it (it really is the
        //    immediately previous token), and
        //  - exactly one unused successor exists to consume.
        // Once-only per token comes from the chain state: the
        // grace rotation stamps the consumed successor with
        // used_at strictly after the presented token's used_at
        // (max(now, used_at+1ms), so equal-millisecond or frozen
        // clocks still order the chain), after which a second
        // replay of the same token sees a later used row and
        // nukes. The winner presenting that successor sees no
        // later row and may grace once itself (its delta can be
        // a few ms negative from the +1ms stamp; 1s of clock
        // skew is tolerated), so both clients converge on a
        // live pair instead of a dead family. After the grace
        // window, reuse nukes the family exactly as before.
        const delta=at-+current.used_at;
        let successor=null;
        if (delta>=-1000 && delta<=refreshGraceMs) {
          const {rows:unused}=await db.query(
            "SELECT hash FROM orbit_refresh WHERE session_id=$1 AND used_at IS NULL",
            [s.id]);
          const later=await one(db,
            "SELECT 1 AS x FROM orbit_refresh WHERE session_id=$1 AND used_at>$2 LIMIT 1",
            [s.id,current.used_at]);
          if (unused.length===1 && !later)
            successor=unused[0].hash;
        }
        if (!successor) {
          await end(db,s.id,now);
          await audit(db,"refresh_reuse",s.account_id,s.device_id);
          return;
        }
        const p=pair(at,+s.expires_at);
        await db.query("UPDATE orbit_refresh SET used_at=$2 WHERE hash=$1",
          [successor,new Date(Math.max(at,+current.used_at+1))]);
        await db.query("INSERT INTO orbit_refresh(hash,session_id) VALUES($1,$2)",[hash(p.refresh),s.id]);
        await db.query("UPDATE orbit_sessions SET access_hash=$2,access_until=$3 WHERE id=$1",
          [s.id,hash(p.access),p.accessUntil]);
        await audit(db,"refresh_grace",s.account_id,s.device_id);
        return p;
      }
      const p=pair(at,+s.expires_at);
      await db.query("UPDATE orbit_refresh SET used_at=$2 WHERE hash=$1",[key,now]);
      await db.query("INSERT INTO orbit_refresh(hash,session_id) VALUES($1,$2)",[hash(p.refresh),s.id]);
      await db.query("UPDATE orbit_sessions SET access_hash=$2,access_until=$3 WHERE id=$1",
        [s.id,hash(p.access),p.accessUntil]);
      return p;
    });
    if (!result) denied();
    return result;
  }

  async function logout(access) {
    if (!valid(access)) denied();
    let principal, lastLiveSession = false;
    await database.transaction(async db=>{
      const s=await one(db,"SELECT * FROM orbit_sessions WHERE access_hash=$1 AND ended_at IS NULL FOR UPDATE",[hash(access)]);
      const at=nowMs();
      // B11-B AG3: logout was the one session path AB1 missed --
      // a future-dated token resolve()/rotate() refuse could
      // still act here (end the family, clear availability,
      // drop the push token; verified), and a future-dated
      // OTHER session counted as live in the checks below, so
      // a sane logout/revoke never cleared availability or the
      // device push token (verified both). Same futureDated
      // bound as resolve; rotate()/issue() reap such families.
      if (!s || +s.access_until<=at || +s.expires_at<=at ||
          futureDated(at,+s.access_until,+s.expires_at) ||
          !await activeDevice(db,s.account_id,s.device_id)) denied();
      principal={accountId:s.account_id,deviceId:s.device_id};
      await end(db,s.id,new Date(at));
      // REV-06: only drop the device push token when no other live
      // session on this device remains to receive wakeups.
      await db.query(`DELETE FROM orbit_push_tokens
        WHERE device_id=$1 AND account_id=$2 AND NOT EXISTS (
          SELECT 1 FROM orbit_sessions
          WHERE device_id=$1 AND account_id=$2
            AND ended_at IS NULL AND expires_at>$3
            AND expires_at<=$4)`,
        [s.device_id,s.account_id,new Date(at),
         new Date(at+familyMs+clockSkewMs)]);
      // B1-A logout semantics: availability is account-wide, so a
      // single-device logout clears it ONLY when no other live
      // session (on a non-revoked device) remains -- mirroring the
      // push-token rule above. Previously any one device's logout
      // wiped the status other devices were sharing (B0 drift #5).
      const {rows:[other]} = await db.query(
        `SELECT 1 AS x FROM orbit_sessions s
         JOIN orbit_devices d ON d.id=s.device_id
           AND d.revoked_at IS NULL AND d.account_id=s.account_id
         WHERE s.account_id=$1 AND s.ended_at IS NULL
           AND s.expires_at>$2 AND s.expires_at<=$3 LIMIT 1`,
        [s.account_id, new Date(at),
         new Date(at+familyMs+clockSkewMs)]);
      lastLiveSession = !other;
    });
    presenceApi.disconnect(principal.accountId, principal.deviceId);
    callsApi.disconnect(principal.accountId, principal.deviceId);
    if (lastLiveSession) await availabilityApi.disconnect(principal.accountId);
  }

  // Internal account-scoped device management. An external provider and
  // device proof must still gate real-user session issuance.
  async function devices(access) {
    return database.transaction(async db=>{
      const principal=await resolve(db,access);
      // B6-B AB4: revoked devices accumulate forever (claim ->
      // revoke cycles; cleanup never deletes device rows), and
      // this list returned every one with its key thumbprint
      // (verified 121 rows). Active devices are capped at 10
      // by claim/enrollment; bound the revoked history shown
      // to the 50 most recent. The current device is active,
      // so it is always present.
      const {rows}=await db.query(`SELECT d.id,d.label,d.revoked_at AS "revokedAt",
          d.created_at AS "createdAt",d.last_seen_at AS "lastSeenAt",
          k.thumbprint AS "keyThumbprint"
        FROM orbit_devices d LEFT JOIN orbit_device_keys k ON k.device_id=d.id
        WHERE d.account_id=$1 AND (d.revoked_at IS NULL OR d.id IN (
          SELECT id FROM orbit_devices
          WHERE account_id=$1 AND revoked_at IS NOT NULL
          ORDER BY revoked_at DESC,created_at DESC,id DESC LIMIT 50))
        ORDER BY d.created_at,d.id`,[principal.accountId]);
      return rows.map(row=>({...row,current:row.id===principal.deviceId}));
    });
  }

  async function deviceMutation(access,work) {
    return database.transaction(async db=>{
      // REV-02: account-scoped advisory lock instead of one global
      // device lock. Resolve first to learn the account, lock that
      // account's key, then re-resolve so a session revoked while
      // waiting cannot act. Same-account device mutations still
      // serialize (no cross-device revoke deadlock); other accounts
      // proceed in parallel. REV-03: enrollment/device-approval use
      // scoped identity/thumbprint locks and take this same
      // account-device lock in claim/review/decide; see
      // docs/ADDA_LOCK_ORDERING.md for the global order.
      // Codex: do not resolve (holding SHARE locks) before waiting
      // for the account lock -- two devices revoking each other
      // form an account-lock/device-row cycle. Hint is never
      // authority; verify token + active device after the lock.
      const accountId = await lockAccessAccount(db, access);
      const principal=await resolve(db,access,false);
      if (principal.accountId !== accountId) denied();
      return work(db,principal);
    });
  }

  async function renameDevice(access,id,label) {
    // B29-B AY4: only the trimmed length was bounded, so a
    // megabyte of padding around one character passed (the
    // AV6 meetup-text mirror). Bound the raw string too.
    if (!uuid(id) || typeof label!=="string" || !label.isWellFormed() ||
        [...label].length>96 ||
        /[\u0000-\u001f\u007f\p{Cf}]/u.test(label) || [...label.trim()].length<1 ||
        [...label.trim()].length>64) throw new NetworkFailure("invalid_request");
    return deviceMutation(access,async(db,principal)=>{
      const result=await one(db,`UPDATE orbit_devices SET label=$3
        WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL
        RETURNING id,label`,[id,principal.accountId,label.trim()]);
      if (!result) throw new NetworkFailure("unavailable");
      return result;
    });
  }

  async function revokeDevice(access,id) {
    if (!uuid(id)) throw new NetworkFailure("invalid_request");
    const result = await deviceMutation(access,async(db,principal)=>{
      // A3 (REV-03 review): never revoke the last active device.
      // Re-entry requires an existing active device, so token-only
      // revoke-all (or a user mistake) irreversibly bricked the
      // account. Account-device lock serializes this count check.
      // Already-revoked devices stay idempotently revocable.
      // Recovery ceremony remains an owner/pilot gate; until it
      // exists this guard is the fail-safe.
      const target=await one(db,
        "SELECT revoked_at FROM orbit_devices WHERE id=$1 AND account_id=$2",
        [id,principal.accountId]);
      if (!target) throw new NetworkFailure("unavailable");
      if (!target.revoked_at) {
        const {n}=await one(db,
          `SELECT count(*)::int AS n FROM orbit_devices
           WHERE account_id=$1 AND revoked_at IS NULL`,[principal.accountId]);
        if (n<=1) throw new NetworkFailure("last_device");
      }
      // No need to update other session rows: every access and refresh locks
      // and rechecks the device. This avoids session/device lock inversion.
      const result=await one(db,`UPDATE orbit_devices
        SET revoked_at=COALESCE(revoked_at,$3)
        WHERE id=$1 AND account_id=$2 RETURNING id,revoked_at AS "revokedAt"`,
        [id,principal.accountId,new Date(nowMs())]);
      if (!result) throw new NetworkFailure("unavailable");
      await db.query("DELETE FROM orbit_push_tokens WHERE device_id=$1 AND account_id=$2",
        [id,principal.accountId]);
      // B21-B AQ2: the idempotent revoke retry re-ran
      // queueDeviceRevocation unconditionally, so a retry
      // landing after the rekey commit completed inserted a
      // fresh pending rekey and re-suspended the group
      // (verified). Queue (like the audit row) only on the
      // first revoke; a retry changes nothing.
      if (!target.revoked_at) {
        await queueDeviceRevocation(db, principal.accountId, id);
        await audit(db,"device_revoked",principal.accountId,id);
      }
      // B1-A: same account-wide availability guard as logout --
      // revoking one device keeps the status while another live
      // session on a non-revoked device remains. B11-B AG3: a
      // future-dated session is not live (see logout).
      const revokeAt = nowMs();
      const {rows:[other]} = await db.query(
        `SELECT 1 AS x FROM orbit_sessions s
         JOIN orbit_devices d ON d.id=s.device_id
           AND d.revoked_at IS NULL AND d.account_id=s.account_id
         WHERE s.account_id=$1 AND s.ended_at IS NULL
           AND s.expires_at>$2 AND s.expires_at<=$3 LIMIT 1`,
        [principal.accountId, new Date(revokeAt),
         new Date(revokeAt+familyMs+clockSkewMs)]);
      return {...result, accountId: principal.accountId,
        lastLiveSession: !other};
    });
    presenceApi.disconnect(result.accountId, id);
    callsApi.disconnect(result.accountId, id);
    if (result.lastLiveSession)
      await availabilityApi.disconnect(result.accountId);
    const {accountId, lastLiveSession, ...view} = result;
    return view;
  }

  // MB11: list own active sessions (no token material) and log out
  // every device. Account is derived from the access token only.
  async function listSessions(access) {
    return database.transaction(async db=>{
      const principal=await resolve(db,access);
      const {rows}=await db.query(`SELECT id,device_id AS "deviceId",
          created_at AS "createdAt",access_until AS "accessUntil",
          expires_at AS "expiresAt" FROM orbit_sessions
        WHERE account_id=$1 AND ended_at IS NULL AND expires_at>$2
          AND expires_at<=$3
          AND device_id IN (SELECT id FROM orbit_devices
            WHERE account_id=$1 AND revoked_at IS NULL)
        ORDER BY created_at,id`,
        [principal.accountId,new Date(nowMs()),
         new Date(nowMs()+familyMs+clockSkewMs)]);
      return rows.map(row=>({...row,current:row.id===principal.sessionId}));
    });
  }
  async function logoutAll(access) {
    let principal, deviceIds=[];
    await database.transaction(async db=>{
      const accountId = await lockAccessAccount(db, access);
      principal=await resolve(db,access,false);
      if (principal.accountId !== accountId) denied();
      const {rows}=await db.query(`UPDATE orbit_sessions
        SET ended_at=$2,access_hash=NULL
        WHERE account_id=$1 AND ended_at IS NULL RETURNING device_id`,
        [principal.accountId,new Date(nowMs())]);
      deviceIds=[...new Set(rows.map(r=>r.device_id))];
      await db.query("DELETE FROM orbit_push_tokens WHERE account_id=$1",
        [principal.accountId]);
      await audit(db,"logout_all",principal.accountId,null);
    });
    for (const deviceId of deviceIds) {
      presenceApi.disconnect(principal.accountId, deviceId);
      callsApi.disconnect(principal.accountId, deviceId);
    }
    // logout_all always clears account-wide availability.
    await availabilityApi.disconnect(principal.accountId);
    return {ended:deviceIds.length};
  }

  // The authenticated entry resolves the token while the same SQL transaction
  // owns the membership and room locks. It accepts no acting account field.
  const deliveryApi = delivery(database, resolve,
    { digestEnabled: f30SinceLeft === true });
  const scheduledApi = scheduledQueue(database, resolve, clock);
  const remindersApi = reminderWorker(database, clock);
  // B45-A BA45-5: pushVault.enabled was read twice (and a
  // throwing enabled/key getter crashed sessions()
  // construction -- the media/TURN/pushDispatch parity was
  // missed here). Snapshot enabled+key exactly once;
  // unreadable wiring fails closed as enabled-without-key,
  // so register refuses instead of storing hash-only.
  let vaultEnabled = false, vaultKey = null;
  try {
    vaultEnabled = pushVault?.enabled === true;
    // B62-C: array/function pushVault container supplied the
    // vault key; shapeless is enabled-but-unwired.
    vaultKey = vaultEnabled && pushVault &&
        typeof pushVault === "object" &&
        !Array.isArray(pushVault) ? pushVault.key : null;
  } catch { vaultEnabled = true; vaultKey = null; }
  const pushTokensApi = pushTokens(database, resolve,
    { vaultEnabled, vaultKey });
  // B42-C (see option note above): snapshot the store's methods
  // once, bound, and only for lab/staging -- a production/unknown
  // mode handed in directly still fails complete closed instead
  // of byte-verifying against a synthetic store. The same frozen
  // snapshot feeds attachments (verify/delete) and media-grants
  // (put/get), so swapping methods on the injected object after
  // wiring retargets neither.
  // B43-A: a throwing options/store getter crashed sessions()
  // construction outright. Unreadable wiring fails closed:
  // media stays enabled-for-complete (pending completion
  // unavailable, never silently metadata-only), no facade.
  let mediaEnabled = false, mediaMode = null, injectedStore = null;
  let storePut = null, storeGet = null, storeRemove = null;
  try {
    mediaEnabled = mediaGrants?.enabled === true;
    // B62-C: array/function mediaGrants container and array
    // object-store were laundered into the plain snapshot.
    const mediaPlain = mediaGrants &&
      typeof mediaGrants === "object" &&
      !Array.isArray(mediaGrants);
    mediaMode = mediaEnabled && mediaPlain ? mediaGrants.mode : null;
    injectedStore = mediaEnabled &&
      (mediaMode === "lab" || mediaMode === "staging")
      ? mediaGrants.objectStore : null;
    const storePlain = injectedStore &&
      typeof injectedStore === "object" &&
      !Array.isArray(injectedStore);
    storePut = storePlain ? injectedStore.put : null;
    storeGet = storePlain ? injectedStore.get : null;
    storeRemove = storePlain ? injectedStore.remove : null;
  } catch {
    mediaEnabled = true; mediaMode = null; injectedStore = null;
    storePut = storeGet = storeRemove = null;
  }
  // B51-C: bind outside the guard above -- a store method whose
  // own bind throws crashed sessions() construction, and one
  // whose bind returns a non-function/other function passed a
  // truthy mediaStore into createMediaGrants, which then threw
  // unavailable out of construction. Intrinsic bind, validated
  // bound results; unreadable wiring is no store (mediaEnabled
  // stays as read, so complete still fails closed).
  let mediaStore = null;
  try {
    if (typeof storePut === "function" &&
        typeof storeGet === "function" &&
        typeof storeRemove === "function") {
      const bound = Object.freeze({
        put: Function.prototype.bind.call(storePut, injectedStore),
        get: Function.prototype.bind.call(storeGet, injectedStore),
        remove: Function.prototype.bind.call(storeRemove, injectedStore) });
      if (typeof bound.put === "function" &&
          typeof bound.get === "function" &&
          typeof bound.remove === "function")
        mediaStore = bound;
    }
  } catch { mediaStore = null; }
  const attachmentsApi = attachments(database, resolve, clock,
    { redeemReplayMs: attachmentRedeemReplayMs,
      mediaEnabled, mediaObjectStore: mediaStore });
  const mediaApi = mediaStore
    ? createMediaGrants({ enabled: true, mode: mediaMode,
        objectStore: mediaStore,
        authorize: attachmentsApi.authorizeMedia, clock })
    : null;
  // B44-C: snapshot the injected provider once (send bound,
  // synthetic captured) so mutating/swapping methods on the
  // injected object after wiring cannot retarget dispatch
  // (B42-C media-store rule). A throwing getter fails closed:
  // enabled-but-unwired, nothing sent, no synthetic settle.
  let pushEnabled = false, pushMode = null, pushProvider = null;
  try {
    pushEnabled = pushDispatch?.enabled === true;
    // B62-C: array/function pushDispatch container and array
    // provider were laundered into the plain snapshot.
    const pushPlain = pushDispatch &&
      typeof pushDispatch === "object" &&
      !Array.isArray(pushDispatch);
    pushMode = pushEnabled && pushPlain ? pushDispatch.mode : null;
    const injected = pushEnabled &&
      (pushMode === "lab" || pushMode === "staging")
      ? pushDispatch.provider : null;
    const send = injected && typeof injected === "object" &&
        !Array.isArray(injected)
      ? injected.send : null;
    if (typeof send === "function")
      pushProvider = Object.freeze({
        // B88-C: pass declared single-provider kind through.
        provider: ["fcm", "apns", "webpush"].includes(injected.provider)
          ? injected.provider : undefined,
        synthetic: injected.synthetic === true,
        // B52-C: intrinsic bind (B51-C provider parity).
        send: Function.prototype.bind.call(send, injected) });  } catch {
    pushEnabled = true; pushMode = null; pushProvider = null;
  }
  const pushWired = pushProvider !== null;
  // B47-B F51/F47 services (rpc flag-gates their ops,
  // fail-closed if absent). Focus quietInfo is composed into
  // dispatch only under the exact-true f47FocusOrbit option.
  const skyApi = skyClockService(database, resolve, clock);
  const focusApi = focusOrbitService(database, resolve, clock);
  const dispatchQuietInfo = async (accountId, now) => {
    const quiet = await availabilityApi.quietInfo(accountId, now);
    if (f47FocusOrbit !== true) return quiet;
    const focus = await focusApi.quietInfo(accountId, now);
    if (!focus.quiet) return quiet;
    if (!quiet.quiet) return focus;
    return { quiet: true,
      until: quiet.until === null || focus.until === null
        ? null : Math.max(quiet.until, focus.until) };
  };
  // B1-A: synthetic-only dispatch stack, constructed only when the
  // flag is on. notificationDispatcher gets the F09 quietCheck so
  // message/call wake-ups also respect quiet; its retries tick
  // with the worker. B44-C: a wired pushDispatch provider
  // replaces the synthetic one (and constructs the dispatcher
  // even without f26, so retries tick); enabled-but-unwired
  // constructs nothing and reminders throw unavailable into the
  // bounded retry path instead of synthetic-settling.
  let reminderDispatch = null;
  let notificationRetries = null;
  let notificationsApi = null;
  if (f26Reminders === true &&
      (!Number.isInteger(reminderMaxAttempts) ||
       reminderMaxAttempts < 1 || reminderMaxAttempts > 10))
    throw new Error("reminderMaxAttempts must be an integer 1..10");
  // B45-A BA45-5: the f26 synthetic reminderProvider was
  // handed to both dispatchers unsnapshotted, so swapping
  // provider.send (or flipping synthetic) after wiring
  // retargeted dispatch, and a throwing send getter crashed
  // construction. Snapshot send+synthetic once, bound;
  // unreadable/invalid fails closed like enabled-but-unwired
  // pushDispatch (reminders unavailable, never synthetic-
  // settled). A readable non-synthetic provider still hits
  // createReminderDispatcher's pinned refusal below.
  let reminderSnapshot = null;
  if (f26Reminders === true && !pushWired && !pushEnabled &&
      reminderProvider != null) {
    try {
      // B62-C: array reminderProvider laundered likewise.
      const send = reminderProvider &&
          typeof reminderProvider === "object" &&
          !Array.isArray(reminderProvider)
        ? reminderProvider.send : null;
      if (typeof send === "function")
        reminderSnapshot = Object.freeze({
          synthetic: reminderProvider.synthetic === true,
          // B52-C: intrinsic bind (see pushProvider above).
          send: Function.prototype.bind.call(send, reminderProvider) });    } catch { reminderSnapshot = null; }
  }
  const dispatchProvider = pushWired ? pushProvider
    : pushEnabled ? null
    : f26Reminders === true
      ? (reminderProvider == null
          ? syntheticPushProvider() : reminderSnapshot) : null;
  if (dispatchProvider) {
    notificationsApi = notificationDispatcher({ database,
      pushTokens: pushTokensApi, provider: dispatchProvider, clock,
      quietCheck: async (accountId) =>
        (await dispatchQuietInfo(accountId, clock())).quiet });
    notificationRetries = () => notificationsApi.runRetries();
  }
  if (f26Reminders === true) {
    reminderDispatch = {
      validateReminder: validateReminderJob({ database,
        availability: { quietInfo: dispatchQuietInfo }, clock }),
      notify: dispatchProvider
        ? createReminderDispatcher({ pushTokens: pushTokensApi,
            provider: dispatchProvider,
            allowProviderDispatch: pushWired })
        : async () => { throw new NetworkFailure("unavailable"); },
      maxAttempts: reminderMaxAttempts,
      synthetic: dispatchProvider
        ? dispatchProvider.synthetic === true : false,
    };
  }
  // B44-C internal wake-up facade (no RPC op): message/call only
  // -- reminder/meetup wake-ups go through the validated worker
  // tick, never this facade. Exact fields, so no content-bearing
  // extra (title/body/sender/data) can ride along; mute/quiet/
  // dedup/target rules are notificationDispatcher's.
  const pushDispatchApi = !pushEnabled ? null : {
    status: () => ({ enabled: true, wired: pushWired,
      synthetic: pushWired ? pushProvider.synthetic : false }),
    async dispatchWakeup(args) {
      if (!pushWired || !notificationsApi)
        throw new NetworkFailure("unavailable");
      // B45-A BA45-4: kind was validated then re-read for the
      // dispatch, so a getter returning "message" for the
      // check and "reminder" after sent a reminder wake-up
      // through this facade, bypassing the validated tick.
      // Snapshot every field exactly once; throwing
      // getter/Proxy is the pinned invalid_request.
      let snap;
      try {
        const keys = args && typeof args === "object" &&
          !Array.isArray(args) ? Object.keys(args).sort() : null;
        const shape = JSON.stringify(keys);
        if (shape !== '["accountId","dedupKey","kind"]' &&
            shape !== '["accountId","dedupKey","kind","roomId"]')
          throw new NetworkFailure("invalid_request");
        snap = { accountId: args.accountId,
          dedupKey: args.dedupKey, kind: args.kind,
          roomId: args.roomId ?? null };
        if (!["message", "call"].includes(snap.kind))
          throw new NetworkFailure("invalid_request");
      } catch (error) {
        if (error instanceof NetworkFailure) throw error;
        throw new NetworkFailure("invalid_request");
      }
      const result = await notificationsApi.dispatch(
        snap.accountId, snap.dedupKey, snap.kind, snap.roomId);
      return { ...result, synthetic: pushProvider.synthetic };
    },
  };
  return {
    issue, rotate, logout, logoutAll, listSessions, devices, renameDevice, revokeDevice,
    // Stable across token rotation. Never sufficient for authentication.
    scope: access => database.transaction(db=>resolve(db,access)),
    admissionIdentity,
    delivery: deliveryApi,
    relationships: relationships(database, resolve, clock,
      { digestEnabled: f30SinceLeft === true }),
    polls: polls(database, resolve, clock,
      { remindersEnabled: f26Reminders === true,
        digestEnabled: f30SinceLeft === true }),
    meetups: meetups(database, resolve, clock,
      { remindersEnabled: f26Reminders === true,
        digestEnabled: f30SinceLeft === true,
        coverEnabled: f32ClaimCover === true }),
    scheduled: scheduledApi,
    presence: presenceApi,
    chatControls: chatControls(database, resolve, clock),
    // B41-A fold fix: B40 merged271 took B40-C sessions.mjs
    // wholesale and dropped B39-B mood wiring; restore it
    // alongside B40-C signal hardening (f20_mood default OFF,
    // rpc flag-gates mood_set/mood_list).
    mood: moodService(database, resolve),
    // B41-B F07 branches (p3_parallel_chat default OFF; rpc
    // flag-gates branch_* ops, fail-closed if absent).
    branches: branchService(database, resolve),
    // B42-B F31 fair meet (p3_fair_meet default OFF; rpc
    // flag-gates fairmeet_* ops, fail-closed if absent).
    fairMeet: fairMeetService(database, resolve, clock),
    // B43-B F44 date keeper (f44_date_keeper default OFF; rpc
    // flag-gates date_* ops, fail-closed if absent).
    dateKeeper: dateKeeperService(database, resolve, clock),
    // B44-B F30 since-you-left digest (f30_since_left default
    // OFF; rpc flag-gates digest_* ops, fail-closed if absent).
    sinceLeft: sinceLeftService(database, resolve, clock),
    // B45-B F32 claim & cover (f32_claim_cover default OFF;
    // rpc flag-gates cover_* ops, fail-closed if absent).
    claimCover: claimCoverService(database, resolve, clock),
    // B46-B F10 universe consent/view (f10_universe default
    // OFF; rpc flag-gates universe_* ops, fail-closed absent).
    universe: universeService(database, resolve, clock),
    // B46-B F36 home circle (f36_home_circle default OFF; rpc
    // flag-gates circle_* ops, fail-closed if absent).
    homeCircle: homeCircleService(database, resolve, clock),
    // B47-B F51 sky pref sync (f51_sky_clock default OFF; rpc
    // flag-gates sky_* ops, fail-closed if absent).
    sky: skyApi,
    // B47-B F47 focus orbit (f47_focus_orbit default OFF; rpc
    // flag-gates focus_* ops, fail-closed if absent).
    focus: focusApi,
    // B48-B F55 pulse (f55_pulse default OFF; rpc flag-gates
    // pulse_* ops, fail-closed if absent). F11 history_jump
    // rides deliveryApi.historyJump under p3_memory + core.
    pulse: pulseService(database, resolve, clock),
    // B49-B F46 daily echo (f46_daily_echo default OFF; rpc
    // flag-gates echo_* ops, fail-closed if absent) + F15
    // wrapped consent (p3_memory default OFF; consent rows
    // only, generation on-device).
    echo: echoService(database, resolve, clock),
    wrapped: wrappedService(database, resolve, clock),
    // B50-B F01 live thoughts (f01_live_thoughts default OFF;
    // rpc flag-gates thoughts_* ops, fail-closed if absent;
    // consent rows only, drafts process-memory only).
    thoughts: liveThoughtsService(database, resolve, clock),
    // B51-B F12 blind typing (f12_blind_typing default
    // OFF; rpc flag-gates blind_* ops, fail-closed if
    // absent; F19 rides deliveryApi.interactiveSend/
    // interactiveRespond under f19_interactive).
    blind: blindTypingService(database, resolve, clock),
    // B52-B F02/F08 (both default OFF; rpc flag-gates,
    // fail-closed if absent). Teleport rides callsApi's
    // internal binding/move helpers.
    invisibleCall: invisibleCallService(database, resolve,
      clock),
    teleport: teleportService(database, resolve, clock,
      callsApi),
    // B53-B F16/F17/F06/F18 (all default OFF; rpc
    // flag-gates, fail-closed if absent).
    digitalTouch: digitalTouchService(database, resolve,
      clock),
    parallelWatch: parallelWatchService(database, resolve,
      clock),
    ghost: ghostService(database, resolve, clock),
    // B62-B F03 double-lock coordination (p3_double_lock
    // default OFF; rpc flag-gates, fail-closed if absent).
    doubleLock: doubleLockService(database, resolve, clock),
    // B63-B F13/F24 coordination (f13_message_layers /
    // p3_vault default OFF; rpc flag-gates, fail-closed if
    // absent; no content/item/key/recovery, see modules).
    messageLayers: messageLayerService(database, resolve,
      clock),
    vault: friendshipVaultService(database, resolve, clock),
    mutualWishes: mutualWishesService(database, resolve,
      clock),
    // B54-B F05/F23/F25/F22 (all default OFF; rpc
    // flag-gates, fail-closed if absent).
    memoryEngine: memoryEngineService(database, resolve,
      clock),
    memorySearch: memorySearchService(database, resolve,
      clock),
    liveTranslation: liveTranslationService(database,
      resolve, clock),
    messageTeleport: messageTeleportService(database,
      resolve, clock),
    // B55-B F28/F35/F33/F34 (all default OFF; rpc
    // flag-gates, fail-closed if absent).
    addaSwitch: addaSwitchService(database, resolve,
      clock),
    whoSaidIt: whoSaidItService(database, resolve,
      clock),
    insideJoke: insideJokeService(database, resolve,
      clock),
    passTheMic: passTheMicService(database, resolve,
      clock),
    // B56-B F27/F29 (both default OFF; rpc flag-gates,
    // fail-closed if absent).
    sameMinute: sameMinuteService(database, resolve,
      clock),
    soundTables: soundTablesService(database, resolve,
      clock),
    // B57-B F56/F40 (both default OFF; rpc flag-gates,
    // fail-closed if absent).
    bluffMeter: bluffMeterService(database, resolve,
      clock),
    timeShield: timeShieldService(database, resolve,
      clock),
    // B58-B F37/F41/F48/F42/F38 (all default OFF; rpc
    // flag-gates, fail-closed if absent).
    multiverse: multiverseService(database, resolve,
      clock),
    fusion: fusionService(database, resolve, clock),
    groupShot: groupShotService(database, resolve,
      clock),
    nearbyMesh: nearbyMeshService(database, resolve,
      clock),
    mystery: mysteryService(database, resolve, clock),
    // B59-B F43/F39/F45/F50/F53/F54/F49 (all default
    // OFF; rpc flag-gates, fail-closed if absent).
    surpriseRoom: surpriseRoomService(database, resolve,
      clock),
    favourLoop: favourLoopService(database, resolve,
      clock),
    splitSettle: splitSettleService(database, resolve,
      clock),
    promisePact: promisePactService(database, resolve,
      clock),
    fairDraw: fairDrawService(database, resolve, clock),
    borrowBoard: borrowBoardService(database, resolve,
      clock),
    momentPool: momentPoolService(database, resolve,
      clock),
    // B60-B X01/X02 gates (default OFF; rpc flag-gates).
    xGates: xGateService(database, resolve, clock),
    calls: callsApi,
    availability: availabilityApi,
    mls: mlsApi,
    attachments: attachmentsApi,
    // B42-C: internal media-grants facade or null (see above).
    // Deliberately no RPC op maps to it; a byte transport is a
    // provider/owner gate, and handing this out promotes nothing.
    media: mediaApi,
    pushTokens: pushTokensApi,
    inbox: inbox(database, resolve, deliveryApi),
    privacy: privacyService(database, resolve, clock),
    reminders: remindersApi,
    // B1-A: null unless f26Reminders; synthetic-labelled when set.
    // B44-C: also non-null when pushDispatch is wired.
    notifications: notificationsApi,
    reminderDispatch,
    // B44-C: null unless pushDispatch enabled exact-true.
    pushDispatch: pushDispatchApi,
    workers: workers({ database, scheduled: scheduledApi, reminders: remindersApi,
      reminderDispatch, notificationRetries,
      sweeps: [presenceApi.sweep, callsApi.sweep, availabilityApi.sweep],
      // REV-08A: mlsRetention stays null (pruning disabled)
      // unless the entrypoint passes flag+policy explicitly.
      cleanup: databaseCleanup(database, clock, { mlsRetention }), clock }),
  };
}
