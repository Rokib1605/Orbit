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
import { attachments } from "./attachments.mjs";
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
  async function activeDevice(db, account, device) {
    return one(db,`SELECT id FROM orbit_devices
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
    if (typeof verified?.issuer !== "string" || typeof verified?.subject !== "string" ||
        !uuid(verified?.deviceId)) denied();
    return database.transaction(async db => {
      const account = await one(db,"SELECT id FROM orbit_accounts WHERE issuer=$1 AND subject=$2",
        [verified.issuer,verified.subject]);
      if (!account) denied();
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
        [account.id + ":" + verified.deviceId]);
      if (!await activeDevice(db,account.id,verified.deviceId)) denied();
      const at=nowMs(), p=pair(at,at+familyMs), id=randomUUID();
      // B6-B AB1: reap broken-clock families (see futureDated)
      // so they neither count toward the cap below nor survive
      // as immortal refresh families.
      await db.query(
        `UPDATE orbit_sessions SET ended_at=$3,access_hash=NULL
         WHERE account_id=$1 AND device_id=$2 AND ended_at IS NULL
           AND expires_at>$4`,
        [account.id,verified.deviceId,new Date(at),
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
        [account.id,verified.deviceId,new Date(at)]);
      await db.query(`INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,access_until,expires_at)
        VALUES($1,$2,$3,$4,$5,$6)`,[id,account.id,verified.deviceId,hash(p.access),p.accessUntil,p.expiresAt]);
      await db.query("INSERT INTO orbit_refresh(hash,session_id) VALUES($1,$2)",[hash(p.refresh),id]);
      await audit(db,"session_issued",account.id,verified.deviceId);
      for (const row of evicted)
        await audit(db,"session_evicted",account.id,row.id);
      return evictionNotice === true
        ? {...p, evictedSessions: evicted.length} : p;
    });
  }

  async function resolve(db, access) {
    if (!valid(access)) denied();
    const a = await one(db,`SELECT id,account_id,device_id,access_until,expires_at
      FROM orbit_sessions WHERE access_hash=$1 AND ended_at IS NULL FOR SHARE`,[hash(access)]);
    const at=nowMs();
    if (!a || +a.access_until<=at || +a.expires_at<=at ||
        futureDated(at,+a.access_until,+a.expires_at) ||
        !await activeDevice(db,a.account_id,a.device_id)) denied();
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
    const {rows:[gate]} = await db.query(
      "SELECT pg_try_advisory_xact_lock(246187106, hashtext($1)) AS locked",
      [a.device_id]);
    if (gate.locked)
      await db.query(`UPDATE orbit_devices SET last_seen_at=$2 WHERE id=$1
        AND (last_seen_at IS NULL OR last_seen_at < $2::timestamptz - interval '60 seconds')`,
        [a.device_id,new Date(at)]);
    return {accountId:a.account_id,deviceId:a.device_id,sessionId:a.id};
  }

  const presenceApi = presenceService(database, resolve, clock);
  const callsApi = callService(database, resolve, clock);
  const availabilityApi = availabilityService(database, resolve, clock);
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
    if (lastLiveSession) availabilityApi.disconnect(principal.accountId);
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
      const first=await resolve(db,access);
      await db.query("SELECT pg_advisory_xact_lock(246187103, hashtext($1))",
        [first.accountId]);
      const principal=await resolve(db,access);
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
      availabilityApi.disconnect(result.accountId);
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
      principal=await resolve(db,access);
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
    availabilityApi.disconnect(principal.accountId);
    return {ended:deviceIds.length};
  }

  // The authenticated entry resolves the token while the same SQL transaction
  // owns the membership and room locks. It accepts no acting account field.
  const deliveryApi = delivery(database, resolve);
  const scheduledApi = scheduledQueue(database, resolve, clock);
  const remindersApi = reminderWorker(database, clock);
  const pushTokensApi = pushTokens(database, resolve);
  // B1-A: synthetic-only dispatch stack, constructed only when the
  // flag is on. notificationDispatcher gets the F09 quietCheck so
  // message/call wake-ups also respect quiet; its retries tick
  // with the worker. Nothing here can reach a real provider.
  let reminderDispatch = null;
  let notificationRetries = null;
  let notificationsApi = null;
  if (f26Reminders === true) {
    if (!Number.isInteger(reminderMaxAttempts) ||
        reminderMaxAttempts < 1 || reminderMaxAttempts > 10)
      throw new Error("reminderMaxAttempts must be an integer 1..10");
    const provider = reminderProvider ?? syntheticPushProvider();
    notificationsApi = notificationDispatcher({ database,
      pushTokens: pushTokensApi, provider, clock,
      quietCheck: (accountId) =>
        availabilityApi.quietInfo(accountId, clock()).quiet });
    notificationRetries = () => notificationsApi.runRetries();
    reminderDispatch = {
      validateReminder: validateReminderJob({ database,
        availability: availabilityApi, clock }),
      notify: createReminderDispatcher({ pushTokens: pushTokensApi,
        provider }),
      maxAttempts: reminderMaxAttempts,
      synthetic: true,
    };
  }
  return {
    issue, rotate, logout, logoutAll, listSessions, devices, renameDevice, revokeDevice,
    // Stable across token rotation. Never sufficient for authentication.
    scope: access => database.transaction(db=>resolve(db,access)),
    delivery: deliveryApi,
    relationships: relationships(database, resolve, clock),
    polls: polls(database, resolve, clock,
      { remindersEnabled: f26Reminders === true }),
    meetups: meetups(database, resolve, clock,
      { remindersEnabled: f26Reminders === true }),
    scheduled: scheduledApi,
    presence: presenceApi,
    chatControls: chatControls(database, resolve, clock),
    calls: callsApi,
    availability: availabilityApi,
    mls: mlsApi,
    attachments: attachments(database, resolve, clock,
      { redeemReplayMs: attachmentRedeemReplayMs }),
    pushTokens: pushTokensApi,
    inbox: inbox(database, resolve, deliveryApi),
    privacy: privacyService(database, resolve, clock),
    reminders: remindersApi,
    // B1-A: null unless f26Reminders; synthetic-labelled when set.
    notifications: notificationsApi,
    reminderDispatch,
    workers: workers({ database, scheduled: scheduledApi, reminders: remindersApi,
      reminderDispatch, notificationRetries,
      sweeps: [presenceApi.sweep, callsApi.sweep, availabilityApi.sweep],
      // REV-08A: mlsRetention stays null (pruning disabled)
      // unless the entrypoint passes flag+policy explicitly.
      cleanup: databaseCleanup(database, clock, { mlsRetention }), clock }),
  };
}
