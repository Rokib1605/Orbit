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
import { reminderWorker } from "./reminders.mjs";
import { workers } from "./workers.mjs";
import { mlsService, queueDeviceRevocation } from "./mls.mjs";
import { databaseCleanup } from "./cleanup.mjs";
import { meetups } from "./meetups.mjs";
import { audit } from "./audit.mjs";

const token = () => randomBytes(32).toString("base64url");
const hash = value => createHash("sha256").update(value).digest("base64url");
const valid = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const uuid = value => typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const denied = () => {throw new NetworkFailure("sign_in");};
const one = async (db,sql,params) => (await db.query(sql,params)).rows[0];
const accessMs = 10*60_000, familyMs = 24*60*60_000;

export function sessions(database, clock = Date.now) {
  function pair(at, deadline) {
    const access = token(), refresh = token();
    return { access, refresh, accessUntil: new Date(Math.min(at+accessMs,deadline)), expiresAt: new Date(deadline) };
  }
  // Every account-wide session/device mutation takes the same advisory
  // lock before acquiring any session/device row locks. Token discovery
  // is only a non-locking hint; resolve still authenticates under lock.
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
    // Only ordinary resolved operations need the activity column. Issuance,
    // rotation and migration/import paths must not gain this dependency.
    return one(db,`SELECT ${includeActivity ? "id,last_seen_at" : "id"} FROM orbit_devices
      WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE`,[device,account]);
  }
  async function end(db,id,at) {
    await db.query(`UPDATE orbit_sessions SET ended_at=$2,access_hash=NULL
      WHERE id=$1 AND ended_at IS NULL`,[id,at]);
  }
  async function issue(verified) {
    // Only an internal verified provider/device adapter may call this.
    // Never map untrusted request fields directly to this argument.
    if (typeof verified?.issuer !== "string" || typeof verified?.subject !== "string" ||
        !uuid(verified?.deviceId)) denied();
    return database.transaction(async db => {
      const account = await one(db,"SELECT id FROM orbit_accounts WHERE issuer=$1 AND subject=$2",
        [verified.issuer,verified.subject]);
      if (!account) denied();
      // A count/update followed by INSERT is not a concurrency boundary.
      // Serialize issuance with other issuers and account-wide mutations.
      await lockAccount(db, account.id);
      if (!await activeDevice(db,account.id,verified.deviceId)) denied();
      const at=clock(), p=pair(at,at+familyMs), id=randomUUID();
      // A10: cap live session families per device (5). Issuing a
      // sixth ends the oldest family instead of accumulating
      // unbounded 24h bearer families on one device.
      await db.query(`UPDATE orbit_sessions SET ended_at=$3,access_hash=NULL
        WHERE id IN (SELECT id FROM orbit_sessions
          WHERE account_id=$1 AND device_id=$2 AND ended_at IS NULL
            AND expires_at>$3 ORDER BY expires_at DESC,id DESC OFFSET 4)`,
        [account.id,verified.deviceId,new Date(at)]);
      await db.query(`INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,access_until,expires_at)
        VALUES($1,$2,$3,$4,$5,$6)`,[id,account.id,verified.deviceId,hash(p.access),p.accessUntil,p.expiresAt]);
      await db.query("INSERT INTO orbit_refresh(hash,session_id) VALUES($1,$2)",[hash(p.refresh),id]);
      await audit(db,"session_issued",account.id,verified.deviceId);
      return p;
    });
  }

  async function resolve(db, access, recordActivity = true) {
    if (!valid(access)) denied();
    const a = await one(db,`SELECT id,account_id,device_id,access_until,expires_at
      FROM orbit_sessions WHERE access_hash=$1 AND ended_at IS NULL FOR SHARE`,[hash(access)]);
    const at=clock();
    if (!a || +a.access_until<=at || +a.expires_at<=at) denied();
    const device = await activeDevice(db,a.account_id,a.device_id,recordActivity);
    if (!device) denied();
    // Best-effort activity is not an auth prerequisite. A contender
    // must never wait to upgrade the device row while holding a
    // session SHARE lock: issue/rotate/logout can hold other rows.
    // SKIP LOCKED avoids the upgrade cycle; the next ordinary request
    // can record activity. Account-wide mutations skip this write
    // altogether so they cannot hold an upgraded device while waiting
    // to update multiple sessions.
    // The already SHARE-locked device row is enough to skip redundant
    // activity probes while its timestamp is fresh. For stale/null times
    // preserve the exact advisory + SKIP LOCKED recheck and update path.
    if (recordActivity && (device.last_seen_at == null || +device.last_seen_at < at - 60_000)) {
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

  // Rate admission only: one read-only snapshot query, not an authorization
  // capability. Every operation must still resolve under its own SQL locks;
  // this hint cannot confer access after rotate/revoke/expiry. Do not update
  // device activity here or hold additional row locks ahead of actual work.
  async function admissionIdentity(access) {
    if (!valid(access)) return null;
    const sql = `SELECT s.account_id, s.device_id
      FROM orbit_sessions s JOIN orbit_devices d
        ON d.id=s.device_id AND d.account_id=s.account_id
      WHERE s.access_hash=$1 AND s.ended_at IS NULL
        AND s.access_until>$2 AND s.expires_at>$2 AND d.revoked_at IS NULL`;
    const params = [hash(access),new Date(clock())];
    // PostgreSQL can execute this single read in an implicit transaction.
    // Embedded/test adapters retain an explicit transaction fallback.
    const {rows} = typeof database.snapshot === "function"
      ? await database.snapshot(sql,params)
      : await database.transaction(db => db.query(sql,params));
    const row = rows[0];
    return row ? {accountId:row.account_id,deviceId:row.device_id} : null;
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
      const at=clock(), now=new Date(at);
      if (!current || current.used_at || +s.expires_at<=at ||
          !await activeDevice(db,s.account_id,s.device_id)) {
        // Commit family invalidation before reporting the error.
        await end(db,s.id,now);
        if (current?.used_at)
          await audit(db,"refresh_reuse",s.account_id,s.device_id);
        return;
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
    let principal;
    await database.transaction(async db=>{
      const s=await one(db,"SELECT * FROM orbit_sessions WHERE access_hash=$1 AND ended_at IS NULL FOR UPDATE",[hash(access)]);
      const at=clock();
      if (!s || +s.access_until<=at || +s.expires_at<=at ||
          !await activeDevice(db,s.account_id,s.device_id)) denied();
      principal={accountId:s.account_id,deviceId:s.device_id};
      await end(db,s.id,new Date(at));
      await db.query("DELETE FROM orbit_push_tokens WHERE device_id=$1 AND account_id=$2",
        [s.device_id,s.account_id]);
    });
    presenceApi.disconnect(principal.accountId, principal.deviceId);
    callsApi.disconnect(principal.accountId, principal.deviceId);
    availabilityApi.disconnect(principal.accountId);
  }

  // Internal account-scoped device management. An external provider and
  // device proof must still gate real-user session issuance.
  async function devices(access) {
    return database.transaction(async db=>{
      const principal=await resolve(db,access);
      const {rows}=await db.query(`SELECT d.id,d.label,d.revoked_at AS "revokedAt",
          d.created_at AS "createdAt",d.last_seen_at AS "lastSeenAt",
          k.thumbprint AS "keyThumbprint"
        FROM orbit_devices d LEFT JOIN orbit_device_keys k ON k.device_id=d.id
        WHERE d.account_id=$1 ORDER BY d.created_at,d.id`,[principal.accountId]);
      return rows.map(row=>({...row,current:row.id===principal.deviceId}));
    });
  }

  async function deviceMutation(access,work) {
    return database.transaction(async db=>{
      // Do not resolve (and hold SHARE locks) before waiting for
      // the account lock. Two devices revoking each other otherwise
      // form an account-lock/device-row cycle. The unlocked hint
      // is never authority; verify the token and active device after
      // acquiring the account lock.
      const accountId = await lockAccessAccount(db, access);
      const principal=await resolve(db,access,false);
      if (principal.accountId !== accountId) denied();
      return work(db,principal);
    });
  }

  async function renameDevice(access,id,label) {
    if (!uuid(id) || typeof label!=="string" || !label.isWellFormed() ||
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
        [id,principal.accountId,new Date(clock())]);
      if (!result) throw new NetworkFailure("unavailable");
      await db.query("DELETE FROM orbit_push_tokens WHERE device_id=$1 AND account_id=$2",
        [id,principal.accountId]);
      await queueDeviceRevocation(db, principal.accountId, id);
      if (!target.revoked_at)
        await audit(db,"device_revoked",principal.accountId,id);
      return {...result, accountId: principal.accountId};
    });
    presenceApi.disconnect(result.accountId, id);
    callsApi.disconnect(result.accountId, id);
    availabilityApi.disconnect(result.accountId);
    const {accountId, ...view} = result;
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
          AND device_id IN (SELECT id FROM orbit_devices
            WHERE account_id=$1 AND revoked_at IS NULL)
        ORDER BY created_at,id`,[principal.accountId,new Date(clock())]);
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
        [principal.accountId,new Date(clock())]);
      deviceIds=[...new Set(rows.map(r=>r.device_id))];
      await db.query("DELETE FROM orbit_push_tokens WHERE account_id=$1",
        [principal.accountId]);
      await audit(db,"logout_all",principal.accountId,null);
    });
    for (const deviceId of deviceIds) {
      presenceApi.disconnect(principal.accountId, deviceId);
      callsApi.disconnect(principal.accountId, deviceId);
    }
    availabilityApi.disconnect(principal.accountId);
    return {ended:deviceIds.length};
  }

  // The authenticated entry resolves the token while the same SQL transaction
  // owns the membership and room locks. It accepts no acting account field.
  const deliveryApi = delivery(database, resolve);
  const scheduledApi = scheduledQueue(database, resolve, clock);
  const remindersApi = reminderWorker(database, clock);
  return {
    issue, rotate, logout, logoutAll, listSessions, devices, renameDevice, revokeDevice,
    // Stable across token rotation. Never sufficient for authentication.
    scope: access => database.transaction(db=>resolve(db,access)),
    admissionIdentity,
    delivery: deliveryApi,
    relationships: relationships(database, resolve, clock),
    polls: polls(database, resolve, clock),
    meetups: meetups(database, resolve, clock),
    scheduled: scheduledApi,
    presence: presenceApi,
    chatControls: chatControls(database, resolve, clock),
    calls: callsApi,
    availability: availabilityApi,
    mls: mlsApi,
    attachments: attachments(database, resolve, clock),
    pushTokens: pushTokens(database, resolve),
    inbox: inbox(database, resolve, deliveryApi),
    reminders: remindersApi,
    workers: workers({ database, scheduled: scheduledApi, reminders: remindersApi,
      sweeps: [presenceApi.sweep, callsApi.sweep, availabilityApi.sweep],
      cleanup: databaseCleanup(database, clock), clock }),
  };
}
