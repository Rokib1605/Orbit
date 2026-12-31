// MB01 MLS coordination boundary (fail-closed).
//
// This module coordinates roster/epoch state for a future reviewed MLS
// library. It implements NO cryptography: key packages and commits are
// opaque blobs produced by clients, hashed here only for bookkeeping.
// The server never sees private keys or plaintext. Real messaging
// stays disabled until CP02 gates pass (reviewed library, authenticated
// roster, secure local storage, external review).
//
// Rules enforced here:
// - key packages bind to an authenticated, non-revoked device, expire,
//   and are consumed exactly once;
// - a commit must name the current epoch (stale epochs rejected), come
//   from a current roster device, and carry a fresh commit id
//   (an exact same-sender replay is duplicate, B16-B AL1); one
//   commit per epoch transition, so concurrent
//   membership changes conflict instead of forking silently;
// - removing a device suspends the group and queues a durable rekey;
//   sends must check assertSendAllowed() and fail closed while suspended;
// - roster_hash is a deterministic hash of sorted active device ids so
//   clients can detect roster divergence.
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const blobOk = (v) => typeof v === "string" && v.length >= 1 &&
  v.length <= 65536 && /^[A-Za-z0-9_-]+$/.test(v);
const hash = (v) => createHash("sha256").update(v).digest("base64url");
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
// B48-C snapshot parity for the coordination seams (B47-C
// closed the direct auth/provider constructors; mls.mjs data
// was still re-read after awaits inside the transaction, so
// a flipping getter validated one package/device/add-list
// and stored another). Snapshot known fields once at entry;
// unreadable data is the pinned invalid_request. JSON/RPC
// transport data is plain and unaffected.
const snapshotData = (data, fields, allowedKeys = null) => {
  try {
    if (!data || typeof data !== "object" || Array.isArray(data))
      return null;
    // B65-C: Object.keys saw only enumerable string keys, so
    // a non-enumerable or symbol extra (e.g. plaintext)
    // laundered past an exact-shape op. Own keys exactly.
    // B66-A: an extra inherited from the prototype
    // laundered the same way and reached the transaction.
    // Every key in the prototype chain (short of
    // Object.prototype) must be an allowed key.
    if (allowedKeys) {
      for (let o = data; o && o !== Object.prototype;
          o = Object.getPrototypeOf(o))
        if (!Reflect.ownKeys(o).every(
            (k) => allowedKeys.includes(k)))
          return null;
    }
    const out = {};
    for (const f of fields) if (f in data) out[f] = data[f];
    return out;
  } catch { return null; }
};
const snapshotList = (value, item) => {
  try {
    if (!Array.isArray(value)) return null;
    // B65-C: length was re-read every iteration, so a Proxy
    // array flipping length past the cap after the check
    // looped unbounded over index reads. Length exactly
    // once, capped; entries by index only (iterator never
    // invoked, B64-C parity).
    const len = value.length;
    if (!Number.isSafeInteger(len) || len < 0 || len > 256)
      return null;
    const out = [];
    for (let i = 0; i < len; i++) out.push(item(value[i]));
    return out;
  } catch { return null; }
};
const pinnedQuery = (db) => {
  let query;
  // B61-C: array/function txn client carrying query queued
  // revocations / pruned retention; shapeless is refused.
  try {
    query = db && typeof db === "object" && !Array.isArray(db)
      ? db.query : null;
  } catch { query = null; }
  check(typeof query === "function");
  // B52-C: intrinsic bind -- db.query's own bind must not
  // substitute an unvalidated query fn.
  return { query: Function.prototype.bind.call(query, db) };};
// B32-B BB4: join(",") over any iterable hashed a bare string
// as its characters, coerced non-strings (123 -> "123"), kept
// duplicates, and collided distinct rosters (["a,b","c"] vs
// ["a","b,c"]) -- divergence detection silently passed. Real
// device ids are uuids: validate, dedupe (a roster is a set),
// cap the list; the join encoding (and every stored hash for
// a valid roster) is unchanged.
export const rosterHash = (deviceIds) => {
  // B48-C: every(uuidOk) read each element, then new Set()
  // re-read them -- a flipping element hashed a roster that
  // was never validated. Read each element exactly once.
  let ids = null;
  try {
    if (Array.isArray(deviceIds)) {
      // B65-C: length exactly once (see snapshotList); a
      // flipping length re-read 300+ times pre-fix.
      const len = deviceIds.length;
      if (Number.isSafeInteger(len) && len >= 1 && len <= 10000) {
        ids = [];
        for (let i = 0; i < len; i++) ids.push(deviceIds[i]);
      }
    }
  } catch { ids = null; }
  check(ids && ids.every(uuidOk));
  // B69-C: a roster past the 257 adapter/coordination
  // cap (B68-C commit bound) still hashed here, so a
  // divergence check could bless a roster no adapter
  // group or coordination commit can hold. Unique
  // devices cap at 257; duplicates are the same roster.
  const unique = [...new Set(ids)];
  check(unique.length <= 257);
  return hash(unique.sort().join(","));
};

// Run inside the very same transaction that invalidates this device.
export async function queueDeviceRevocation(db, accountId, deviceId) {
  // B48-C: shapeless db / non-uuid ids crashed raw or reached
  // the driver; this runs inside the revocation transaction,
  // so a raw throw there is an opaque 500 on device revoke.
  db = pinnedQuery(db);
  check(uuidOk(accountId) && uuidOk(deviceId));
  const { rows } = await db.query(
    `SELECT m.room_id FROM orbit_mls_members m
     JOIN orbit_mls_groups g ON g.room_id=m.room_id
     JOIN orbit_rooms r ON r.id=m.room_id AND NOT r.closed
     WHERE m.account_id=$1 AND m.device_id=$2 AND m.removed_epoch IS NULL
     ORDER BY m.room_id FOR UPDATE OF g, m`,
    [accountId, deviceId]);
  // B4-B Z1: closed rooms are excluded above -- no commit can
  // ever clear a pending rekey there (every MLS op requires a
  // non-closed room), so queueing one stranded it pending
  // forever and permanently excluded the group from MLS
  // retention pruning. Closed-group material is unreachable.
  for (const { room_id } of rows) {
    await db.query(
      `INSERT INTO orbit_mls_rekey_queue(id,room_id,device_id,reason)
       VALUES($1,$2,$3,'device_revoked')
       ON CONFLICT (room_id,device_id,reason) WHERE status='pending' DO NOTHING`,
      [randomUUID(), room_id, deviceId]);
    await db.query(
      "UPDATE orbit_mls_groups SET suspended=true WHERE room_id=$1",
      [room_id]);
  }
  return { groups: rows.length };
}

// REV-07 MLS retention pruning (flag-off, cleanup-independent).
//
// Caller design: this function deletes NOTHING unless the caller
// explicitly passes enabled:true, and even then defaults to a
// dry run. REV-08A wired the caller: cleanup.mjs runs this as
// its last section only when constructed with
// mlsRetention.enabled (server.mjs derives that from
// featureFlags().enabled("mls_retention") — default off
// everywhere, staging synthetic-ack only, production forced off
// in flags.mjs and startup-refused in config.mjs — plus the
// owner-set ADDA_MLS_RETENTION_DAYS, required 30..3650, never
// defaulted, and dry-run unless ADDA_MLS_RETENTION_DRY_RUN=0).
//
// What may be pruned, and why it cannot touch live material:
// - MLS groups (commits/roster/welcomes/rekey/group row) only for
//   rooms that are CLOSED (orbit_rooms.closed; there is no reopen
//   path, and every MLS op requires a non-closed room, so closed
//   group material is unreachable through the API), whose group
//   row has not been updated since the retention cutoff, with no
//   commit and no room event at/after the cutoff, and with no
//   pending rekey (an unresolved revocation is excluded and
//   reported, never silently dropped).
// - Welcomes queued into closed rooms (unclaimable: claimWelcomes
//   requires a non-closed room), even if unexpired/unclaimed --
//   beyond cleanup.mjs, which only reaps expired/claimed ones.
// - Key packages belonging to REVOKED devices (unclaimable:
//   claimKeyPackage requires a non-revoked target device), even
//   if unexpired/unconsumed -- beyond cleanup.mjs expiry/consumed
//   rules. Live-device stock is never touched here.
// - Claim-audit rows older than max(retentionDays, 30) days: the
//   30-day floor preserves cleanup.mjs's existing audit retention
//   and the 24h claim-drain window; a shorter retentionDays can
//   never shorten audit retention through this path.
//
// Closure time (REV-08A): migration 030 added rooms.closed_at
// and both room-close writers now stamp it on first close
// (delivery remove, relationships block). When closed_at is
// present it is authoritative: the room must have closed before
// the cutoff (retention-from-closure), however idle it was
// before. FALLBACK for closed_at IS NULL (rooms closed before
// the writers existed, or by direct SQL): eligibility falls
// back to the inactivity proof alone (group update + commit +
// room event all before cutoff), so a recently-closed but
// long-idle legacy room can still qualify — operators must
// dry-run first and eyeball candidateGroups before arming
// ADDA_MLS_RETENTION_DRY_RUN=0. retentionDays itself is an
// owner policy decision (no default is invented: callers must
// pass it, 30..3650).
//
// Bounded + resumable: at most `batch` candidate groups are
// selected per run and at most `batch` rows per category are
// deleted; a group row is deleted only once its children are
// gone, so repeated runs drain large groups without one huge
// delete. Dry-run counts report TOTAL eligible rows (not the
// per-run batch), so operators see the full backlog first.
// Runs inside the caller's transaction (`db` is a txn client,
// same contract as queueDeviceRevocation).
export async function pruneMlsRetention(db, options = {}) {
  // B48-C: destructuring threw raw on null/throwing-getter
  // options before the enabled gate could fail closed.
  let now, retentionDays, batch, dryRun, enabled;
  try {
    // B69-C: inherited enabled/dryRun armed deletion
    // (destructuring reads the prototype chain) and
    // extra options were silently ignored, unlike the
    // exact-shape ops below. Plain object, exact own
    // keys, each field read exactly once (cleanup.mjs
    // passes exactly this shape).
    const proto = options && typeof options === "object" &&
      !Array.isArray(options)
      ? Object.getPrototypeOf(options) : undefined;
    check(proto === Object.prototype || proto === null);
    check(Reflect.ownKeys(options).every((k) =>
      ["now", "retentionDays", "batch", "dryRun", "enabled"]
        .includes(k)));
    now = options.now; retentionDays = options.retentionDays;
    batch = options.batch; dryRun = options.dryRun;
    enabled = options.enabled;
    if (now === undefined) now = Date.now();
    if (batch === undefined) batch = 500;
    if (dryRun === undefined) dryRun = true;
    if (enabled === undefined) enabled = false;
  } catch (e) {
    if (e?.code === "invalid_request") throw e;
    check(false);
  }
  const zero = { groups: 0, members: 0, commits: 0, welcomes: 0,
    rekeyQueue: 0, keyPackages: 0, claimAudit: 0 };
  if (enabled !== true)
    return { enabled: false, dryRun: true, retentionDays: retentionDays ?? null,
      cutoff: null, candidateGroups: 0, excludedPendingRekeyGroups: 0,
      counts: { ...zero } };
  db = pinnedQuery(db);
  check(Number.isInteger(retentionDays) && retentionDays >= 30 &&
    retentionDays <= 3650 &&
    Number.isInteger(batch) && batch >= 1 && batch <= 5000 &&
    (typeof now === "number" || now instanceof Date));
  const when = new Date(now);
  check(Number.isFinite(+when));
  const cutoff = new Date(+when - retentionDays * 86400_000);
  const auditCutoff =
    new Date(+when - Math.max(retentionDays, 30) * 86400_000);
  // Candidate closed groups past retention (see header). The
  // pending-rekey exclusion is counted separately so an operator
  // can see stranded groups instead of wondering why they remain.
  const candidateWhere = `
    FROM orbit_mls_groups g JOIN orbit_rooms r ON r.id=g.room_id
    WHERE r.closed AND (r.closed_at IS NULL OR r.closed_at < $1)
      AND g.updated_at < $1
      AND NOT EXISTS (SELECT 1 FROM orbit_mls_commits c
        WHERE c.room_id=g.room_id AND c.created_at >= $1)
      AND NOT EXISTS (SELECT 1 FROM orbit_events e
        WHERE e.room_id=g.room_id AND e.created_at >= $1)`;
  const excluded = await one(db,
    `SELECT count(*)::int AS n ${candidateWhere}
       AND EXISTS (SELECT 1 FROM orbit_mls_rekey_queue q
         WHERE q.room_id=g.room_id AND q.status='pending')`, [cutoff]);
  // REV-12 adversarial: only exact false arms deletion (the
  // cleanup.mjs contract). Falsy non-booleans (0, "", null)
  // previously took the delete path; truthy strings were dry
  // only by accident.
  if (dryRun !== false) {
    const row = await one(db, `
      SELECT
        (SELECT count(*)::int ${candidateWhere}
           AND NOT EXISTS (SELECT 1 FROM orbit_mls_rekey_queue q
             WHERE q.room_id=g.room_id AND q.status='pending'))
          AS "candidateGroups",
        (SELECT count(*)::int FROM orbit_mls_members m
          WHERE m.room_id IN (SELECT g.room_id ${candidateWhere}
            AND NOT EXISTS (SELECT 1 FROM orbit_mls_rekey_queue q
              WHERE q.room_id=g.room_id AND q.status='pending')))
          AS members,
        (SELECT count(*)::int FROM orbit_mls_commits c
          WHERE c.room_id IN (SELECT g.room_id ${candidateWhere}
            AND NOT EXISTS (SELECT 1 FROM orbit_mls_rekey_queue q
              WHERE q.room_id=g.room_id AND q.status='pending')))
          AS commits,
        (SELECT count(*)::int FROM orbit_mls_welcomes w
          JOIN orbit_rooms r ON r.id=w.room_id
          WHERE r.closed AND (r.closed_at IS NULL OR r.closed_at < $1))
          AS welcomes,
        (SELECT count(*)::int FROM orbit_mls_rekey_queue q
          WHERE q.room_id IN (SELECT g.room_id ${candidateWhere}
            AND NOT EXISTS (SELECT 1 FROM orbit_mls_rekey_queue p
              WHERE p.room_id=g.room_id AND p.status='pending')))
          AS "rekeyQueue",
        (SELECT count(*)::int FROM orbit_mls_key_packages kp
          JOIN orbit_devices d ON d.id=kp.device_id
          WHERE d.revoked_at IS NOT NULL) AS "keyPackages",
        (SELECT count(*)::int FROM orbit_mls_claim_audit
          WHERE claimed_at < $2) AS "claimAudit"`,
      [cutoff, auditCutoff]);
    return { enabled: true, dryRun: true, retentionDays,
      cutoff: cutoff.toISOString(),
      candidateGroups: row.candidateGroups,
      excludedPendingRekeyGroups: excluded.n,
      counts: { groups: row.candidateGroups, members: row.members,
        commits: row.commits, welcomes: row.welcomes,
        rekeyQueue: row.rekeyQueue, keyPackages: row.keyPackages,
        claimAudit: row.claimAudit } };
  }
  const { rows: candidates } = await db.query(
    `SELECT g.room_id ${candidateWhere}
       AND NOT EXISTS (SELECT 1 FROM orbit_mls_rekey_queue q
         WHERE q.room_id=g.room_id AND q.status='pending')
     ORDER BY g.updated_at, g.room_id LIMIT $2`, [cutoff, batch]);
  const roomIds = candidates.map((r) => r.room_id);
  const del = async (sql, params) =>
    (await db.query(sql, params)).rowCount ?? 0;
  const counts = { ...zero };
  if (roomIds.length) {
    counts.commits = await del(
      `DELETE FROM orbit_mls_commits WHERE id IN (
         SELECT id FROM orbit_mls_commits
         WHERE room_id = ANY($1::uuid[]) LIMIT $2)`, [roomIds, batch]);
    counts.members = await del(
      `DELETE FROM orbit_mls_members WHERE (room_id,device_id) IN (
         SELECT room_id,device_id FROM orbit_mls_members
         WHERE room_id = ANY($1::uuid[]) LIMIT $2)`, [roomIds, batch]);
    counts.rekeyQueue = await del(
      `DELETE FROM orbit_mls_rekey_queue WHERE id IN (
         SELECT id FROM orbit_mls_rekey_queue
         WHERE room_id = ANY($1::uuid[]) LIMIT $2)`, [roomIds, batch]);
  }
  // Closed-room welcomes (superset of candidate-group welcomes;
  // counted/deleted once). Runs even with no candidate groups.
  // REV-08A: same closed_at gate as candidate groups — a room
  // closed inside the retention window keeps its welcomes too;
  // closed_at IS NULL keeps the legacy fallback.
  counts.welcomes = await del(
    `DELETE FROM orbit_mls_welcomes WHERE id IN (
       SELECT w.id FROM orbit_mls_welcomes w
       JOIN orbit_rooms r ON r.id=w.room_id
       WHERE r.closed AND (r.closed_at IS NULL OR r.closed_at < $2)
       LIMIT $1)`, [batch, cutoff]);
  counts.keyPackages = await del(
    `DELETE FROM orbit_mls_key_packages WHERE id IN (
       SELECT kp.id FROM orbit_mls_key_packages kp
       JOIN orbit_devices d ON d.id=kp.device_id
       WHERE d.revoked_at IS NOT NULL LIMIT $1)`, [batch]);
  counts.claimAudit = await del(
    `DELETE FROM orbit_mls_claim_audit WHERE id IN (
       SELECT id FROM orbit_mls_claim_audit
       WHERE claimed_at < $1 LIMIT $2)`, [auditCutoff, batch]);
  if (roomIds.length)
    // Group row last, only once every child category is drained
    // for it; otherwise a later run finishes the job (FK-safe).
    counts.groups = await del(
      `DELETE FROM orbit_mls_groups WHERE room_id IN (
         SELECT g.room_id FROM orbit_mls_groups g
         WHERE g.room_id = ANY($1::uuid[])
           AND NOT EXISTS (SELECT 1 FROM orbit_mls_members m
             WHERE m.room_id=g.room_id)
           AND NOT EXISTS (SELECT 1 FROM orbit_mls_commits c
             WHERE c.room_id=g.room_id)
           AND NOT EXISTS (SELECT 1 FROM orbit_mls_welcomes w
             WHERE w.room_id=g.room_id)
           AND NOT EXISTS (SELECT 1 FROM orbit_mls_rekey_queue q
             WHERE q.room_id=g.room_id)
         LIMIT $2)`, [roomIds, batch]);
  return { enabled: true, dryRun: false, retentionDays,
    cutoff: cutoff.toISOString(), candidateGroups: roomIds.length,
    excludedPendingRekeyGroups: excluded.n, counts };
}

export function mlsService(database, resolve, clock = Date.now) {
  // B48-C: constructor parity -- shapeless database/resolve
  // or a non-function clock constructed fine and crashed the
  // first op raw; database.transaction was re-read per op.
  // Pin wiring once (bound, so method-style fakes keep this).
  let transact;
  // B61-C: array/function database pinned its transaction.
  try {
    transact = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
  } catch { transact = null; }
  if (typeof transact !== "function" || typeof resolve !== "function")
    throw new Error("mls database/resolve must be functions");
  // B52-C: intrinsic bind (see pinnedQuery).
  transact = Function.prototype.bind.call(transact, database);  if (typeof clock !== "function")
    throw new Error("mls clock must be a function");
  // A throwing/non-finite clock fails every op closed as
  // unavailable (AR1), including mid-transaction reads.
  const tick = () => {
    let value;
    try { value = clock(); } catch { value = NaN; }
    check(Number.isFinite(value), "unavailable");
    return value;
  };
  // Principal snapshot: resolve() results were re-read after
  // awaits (device/account could flip between the roster
  // check and the insert); shapeless principals reached the
  // driver as undefined params.
  const principal = async (db, access) => {
    const p = await resolve(db, access);
    let accountId, deviceId;
    // B61-C: array/function principal bound registration.
    try {
      if (p && typeof p === "object" && !Array.isArray(p)) {
        accountId = p.accountId; deviceId = p.deviceId;
      }
    }
    catch { accountId = deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "unavailable");
    return { accountId, deviceId };
  };
  // B9-B AE2: key-package (<=30 d ttl) and welcome (7 d)
  // expiries minted from the JS clock were only tested
  // `expires_at > now`, so rows minted while the clock was
  // stepped forward stayed claimable for years after
  // correction (verified: 5-minute package claimed at +10 y),
  // future stock burned the per-device caps, a future
  // claimed_at redelivered a welcome past its 10-minute grace
  // forever, and future claim-audit stamps counted toward the
  // 24 h drain caps for years. Remaining life beyond the
  // whole possible lifetime (+60 s skew) is a broken clock.
  const PKG_MAX_MS = 30 * 24 * 3600_000 + 60_000;
  const pkgMax = () => new Date(tick() + PKG_MAX_MS);
  // B22-B AR1: mlsService was the one clock-using service
  // with no finite-clock guard (polls AB6, attachments,
  // scheduled dispatchDue all fail closed), so a NaN clock
  // reached the DB as an Invalid Date and every clock-using
  // op failed with an opaque driver error. Fail closed
  // unavailable before any query/mutation.
  const nowMs = () => tick();
  async function registerKeyPackage(access, data) {
    data = snapshotData(data,
      ["package", "ttlMinutes", "ciphersuite", "lastResort",
       "credentialThumbprint"],
      ["package", "ttlMinutes", "ciphersuite", "lastResort",
       "credentialThumbprint"]);
    // Ciphersuite is pinned to the RFC 9420 MTI suite 0x0001; other
    // suites (including experimental PQ suites) are rejected until a
    // reviewed library and negotiation policy exist.
    check(data && blobOk(data.package) &&
      Number.isInteger(data.ttlMinutes) &&
      data.ttlMinutes >= 5 && data.ttlMinutes <= 30 * 24 * 60 &&
      (data.ciphersuite === undefined || data.ciphersuite === 1) &&
      (data.lastResort === undefined || typeof data.lastResort === "boolean") &&
      // C1 (REV-03 review): credential binding is mandatory. A
      // package without the enrolled device-key thumbprint cannot
      // be attributed to this device and must not be handed to
      // claimers as if it were.
      /^[A-Za-z0-9_-]{43}$/.test(data.credentialThumbprint ?? "") &&
      Object.keys(data).every(k => ["package","ttlMinutes","ciphersuite",
        "lastResort","credentialThumbprint"].includes(k)));
    nowMs(); // AR1
    return transact(async (db) => {
      const p = await principal(db, access);
      // REV-02 stock cap: serialize registrations per device and cap
      // unexpired unconsumed packages (100 regular / 5 last-resort),
      // so one device cannot flood storage with 64 KiB blobs.
      await db.query("SELECT id FROM orbit_devices WHERE id=$1 FOR NO KEY UPDATE",
        [p.deviceId]);
      // REV-03 stock hygiene: drop this device's expired packages
      // and consumptions older than the 7-day audit retention, so
      // stock rows cannot accumulate between cleanup worker runs.
      // Recent consumptions stay for claim-drain accounting.
      await db.query(
        `DELETE FROM orbit_mls_key_packages WHERE device_id=$1
           AND (expires_at <= $2 OR expires_at > $3
             OR (consumed_at IS NOT NULL AND consumed_at < $2 - interval '7 days'))`,
        [p.deviceId, new Date(tick()), pkgMax()]);
      const held = await one(db,
        `SELECT count(*) FILTER (WHERE NOT last_resort)::int AS regular,
           count(*) FILTER (WHERE last_resort)::int AS "lastResort"
         FROM orbit_mls_key_packages WHERE device_id=$1
           AND consumed_at IS NULL AND expires_at>$2 AND expires_at<=$3`,
        [p.deviceId, new Date(tick()), pkgMax()]);
      {
        const key = await one(db,
          "SELECT thumbprint FROM orbit_device_keys WHERE device_id=$1",
          [p.deviceId]);
        check(key && key.thumbprint === data.credentialThumbprint,
          "unavailable");
      }
      // B17-B AM2: register was not desired-state -- an exact
      // lost-response retry hit the package_hash UNIQUE as
      // id_conflict (and at the stock cap, rate_limited first),
      // indistinguishable from a conflicting reuse, pushing
      // clients to mint a fresh package and burn stock. An
      // existing unconsumed, unexpired row for THIS device with
      // the same package/thumbprint/lastResort is that retry:
      // return it duplicate (ttl is not stored; the original
      // expiry stands). A consumed package is never resurrected
      // by a retry -- same hash in any other state (consumed,
      // another device, different binding) stays id_conflict.
      const priorPkg = await one(db,
        `SELECT id,account_id,device_id,expires_at,consumed_at,
                last_resort,credential_thumbprint
         FROM orbit_mls_key_packages WHERE package_hash=$1`,
        [hash(data.package)]);
      if (priorPkg) {
        const nowMs = tick();
        check(priorPkg.device_id === p.deviceId &&
          priorPkg.account_id === p.accountId &&
          priorPkg.credential_thumbprint === data.credentialThumbprint &&
          priorPkg.last_resort === (data.lastResort ?? false) &&
          priorPkg.consumed_at === null &&
          +priorPkg.expires_at > nowMs &&
          +priorPkg.expires_at <= nowMs + PKG_MAX_MS, "id_conflict");
        const stock = await one(db,
          `SELECT count(*)::int AS n FROM orbit_mls_key_packages
           WHERE device_id=$1 AND consumed_at IS NULL AND expires_at>$2
             AND expires_at<=$3 AND NOT last_resort`,
          [p.deviceId, new Date(tick()), pkgMax()]);
        return { id: priorPkg.id, expiresAt: priorPkg.expires_at,
          stock: stock.n, replenish: stock.n < 5, duplicate: true };
      }
      check(data.lastResort ? held.lastResort < 5 : held.regular < 100,
        "rate_limited");
      const id = randomUUID();
      const expiresAt = new Date(tick() + data.ttlMinutes * 60000);
      try {
        await db.query(
          `INSERT INTO orbit_mls_key_packages
             (id,account_id,device_id,package_hash,package,expires_at,
              ciphersuite,last_resort,credential_thumbprint)
           VALUES($1,$2,$3,$4,$5,$6,1,$7,$8)`,
          [id, p.accountId, p.deviceId, hash(data.package), data.package,
            expiresAt, data.lastResort ?? false,
            data.credentialThumbprint]);
      } catch (e) {
        if (e.code === "23505") check(false, "id_conflict");
        throw e;
      }
      const stock = await one(db,
        `SELECT count(*)::int AS n FROM orbit_mls_key_packages
         WHERE device_id=$1 AND consumed_at IS NULL AND expires_at>$2
           AND expires_at<=$3 AND NOT last_resort`,
        [p.deviceId, new Date(tick()), pkgMax()]);
      return { id, expiresAt, stock: stock.n, replenish: stock.n < 5 };
    });
  }

  async function keyPackageStatus(access) {
    nowMs(); // AR1
    return transact(async (db) => {
      const p = await principal(db, access);
      const row = await one(db,
        `SELECT count(*) FILTER (WHERE NOT last_resort)::int AS stock,
           count(*) FILTER (WHERE last_resort)::int AS "lastResort",
           min(expires_at) AS "nextExpiry"
         FROM orbit_mls_key_packages WHERE device_id=$1
           AND consumed_at IS NULL AND expires_at>$2 AND expires_at<=$3`,
        [p.deviceId, new Date(tick()), pkgMax()]);
      return { ...row, replenish: row.stock < 5 };
    });
  }

  // Consume one unexpired package for a target device (exactly once).
  async function claimKeyPackage(access, data) {
    data = snapshotData(data, ["deviceId"], ["deviceId"]);
    check(data && uuidOk(data.deviceId) && Object.keys(data).length === 1);
    nowMs(); // AR1
    return transact(async (db) => {
      const p = await principal(db, access);
      check(data.deviceId !== p.deviceId, "unavailable");
      const target = await one(db,
        "SELECT account_id FROM orbit_devices WHERE id=$1 AND revoked_at IS NULL FOR SHARE",
        [data.deviceId]);
      check(target, "unavailable");
      if (target.account_id !== p.accountId) {
        check(await one(db,
          `SELECT 1 FROM orbit_members a JOIN orbit_members b ON a.room_id=b.room_id
           JOIN orbit_rooms r ON r.id=a.room_id
           WHERE a.account_id=$1 AND b.account_id=$2 AND a.active AND b.active
           AND NOT r.closed ORDER BY r.id LIMIT 1 FOR SHARE OF r, a, b`,
          [p.accountId, target.account_id]), "unavailable");
      }
      const now = new Date(tick());
      // REV-03: serialize claims per claimer account. Without this,
      // concurrent claims from two devices of one account both read
      // the drain count below the cap and both consume, exceeding
      // it. Lock order: claimer account row, then package rows.
      await db.query("SELECT id FROM orbit_accounts WHERE id=$1 FOR NO KEY UPDATE",
        [p.accountId]);
      // REV-02 claim-drain guard, REV-03 ledger: cap claims per
      // claimer->target device (10/24h) and per claimer overall
      // (50/24h). Counted from the claim-audit ledger (migration
      // 027, covers last-resort claims) plus un-audited legacy
      // claimed_by_* consumptions.
      // Count audit rows (every claim, incl. repeated last-resort
      // claims of one package) plus legacy consumptions that have
      // no audit row (pre-027 seeds/backfill gaps). A regular claim
      // writes both, so the NOT EXISTS guard prevents double count.
      const drain = await one(db,
        `SELECT
           (SELECT count(*) FROM orbit_mls_claim_audit
             WHERE claimer_account=$1 AND claimed_at > $3
               AND claimed_at <= $4 AND target_device=$2)
           + (SELECT count(*) FROM orbit_mls_key_packages kp
               WHERE kp.claimed_by_account=$1 AND kp.consumed_at > $3
                 AND kp.consumed_at <= $4 AND kp.device_id=$2
                 AND NOT EXISTS (SELECT 1 FROM orbit_mls_claim_audit a
                   WHERE a.package_id=kp.id)) AS target,
           (SELECT count(*) FROM orbit_mls_claim_audit
             WHERE claimer_account=$1 AND claimed_at > $3
               AND claimed_at <= $4)
           + (SELECT count(*) FROM orbit_mls_key_packages kp
               WHERE kp.claimed_by_account=$1 AND kp.consumed_at > $3
                 AND kp.consumed_at <= $4
                 AND NOT EXISTS (SELECT 1 FROM orbit_mls_claim_audit a
                   WHERE a.package_id=kp.id)) AS total`,
        [p.accountId, data.deviceId, new Date(tick() - 24 * 3600_000),
         new Date(tick() + 60_000)]);
      drain.target = Number(drain.target); drain.total = Number(drain.total);
      check(drain.target < 10 && drain.total < 50, "rate_limited");
      const audit = (packageId, lastResort) => db.query(
        `INSERT INTO orbit_mls_claim_audit
           (id,claimer_account,claimer_device,target_device,package_id,
            last_resort,claimed_at) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), p.accountId, p.deviceId, data.deviceId,
         packageId, lastResort, now]);
      // B83-C: a package whose credential thumbprint no
      // longer matches the enrolled device key (key
      // rotation, or a legacy NULL binding) must not be
      // handed out as bound to this device; both claim
      // arms require the current binding (EXISTS below).
      const row = await one(db,
        `UPDATE orbit_mls_key_packages
           SET consumed_at=$2, claimed_by_account=$3, claimed_by_device=$4
         WHERE id=(SELECT id FROM orbit_mls_key_packages
                   WHERE device_id=$1 AND consumed_at IS NULL
                     AND expires_at>$2 AND expires_at<=$5
                     AND NOT last_resort
                     AND EXISTS (SELECT 1 FROM orbit_device_keys dk
                       WHERE dk.device_id=orbit_mls_key_packages.device_id
                         AND dk.thumbprint=orbit_mls_key_packages.credential_thumbprint)
                   ORDER BY created_at LIMIT 1
                   FOR UPDATE SKIP LOCKED)
         RETURNING id,package,expires_at,credential_thumbprint,ciphersuite`,
        [data.deviceId, now, p.accountId, p.deviceId, pkgMax()]);
      if (row) {
        await audit(row.id, false);
        return { id: row.id, package: row.package,
          expiresAt: row.expires_at, lastResort: false,
          credentialThumbprint: row.credential_thumbprint,
          ciphersuite: row.ciphersuite };
      }
      // Last-resort packages are reusable by design (RFC 9420) but
      // flagged so the client rotates them as soon as possible.
      const last = await one(db,
        `SELECT id,package,expires_at,credential_thumbprint,ciphersuite
           FROM orbit_mls_key_packages
         WHERE device_id=$1 AND consumed_at IS NULL AND expires_at>$2
           AND expires_at<=$3 AND last_resort
           AND EXISTS (SELECT 1 FROM orbit_device_keys dk
             WHERE dk.device_id=orbit_mls_key_packages.device_id
               AND dk.thumbprint=orbit_mls_key_packages.credential_thumbprint)
           ORDER BY created_at LIMIT 1`,
        [data.deviceId, now, pkgMax()]);
      check(last, "unavailable");
      // REV-03: last-resort packages stay reusable, but every claim
      // is now audited and counts toward the drain caps above.
      await audit(last.id, true);
      return { id: last.id, package: last.package,
        expiresAt: last.expires_at, lastResort: true,
        credentialThumbprint: last.credential_thumbprint,
        ciphersuite: last.ciphersuite };
    });
  }

  async function roomMember(db, principal, room) {
    check(uuidOk(room));
    const r = await one(db,
      "SELECT kind,owner FROM orbit_rooms WHERE id=$1 AND NOT closed FOR SHARE",
      [room]);
    check(r, "unavailable");
    check(await one(db,
      `SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2
       AND active`, [room, principal.accountId]), "unavailable");
    return r;
  }

  // Create group state at epoch 0 with the creator device as sole member.
  async function createGroup(access, data) {
    data = snapshotData(data, ["room"], ["room"]);
    check(data && uuidOk(data.room) && Object.keys(data).length === 1);
    return transact(async (db) => {
      const p = await principal(db, access);
      const room = await roomMember(db, p, data.room);
      // Group rooms: only the room owner may create MLS state, so a
      // member cannot squat the group as sole roster member.
      check(room.kind !== "group" || room.owner === p.accountId, "unavailable");
      const rh = rosterHash([p.deviceId]);
      const existing = await one(db,
        "SELECT epoch,roster_hash,suspended FROM orbit_mls_groups WHERE room_id=$1 FOR UPDATE",
        [data.room]);
      if (existing) {
        // C-F3: a direct room's epoch-0 sole-member state created
        // by the peer (no commits yet) must not squat the room
        // forever. The other DM party may reset it to their own
        // device; anything with history stays room_conflict.
        const { rows: roster } = await db.query(
          `SELECT account_id,device_id FROM orbit_mls_members
           WHERE room_id=$1 AND removed_epoch IS NULL`, [data.room]);
        const commits = await one(db,
          "SELECT count(*)::int AS n FROM orbit_mls_commits WHERE room_id=$1",
          [data.room]);
        // B13-B AI4: the creator's own lost-response retry hit
        // room_conflict (the reset arm below requires the sole
        // roster account to be the PEER), indistinguishable
        // from a genuine squat. An epoch-0 sole-roster group
        // that is exactly this device, with no commits, is the
        // retry: return it as duplicate, changing nothing.
        if (existing.epoch === 0 && commits.n === 0 &&
            roster.length === 1 &&
            roster[0].account_id === p.accountId &&
            roster[0].device_id === p.deviceId)
          return { room: data.room, epoch: 0,
            rosterHash: existing.roster_hash,
            suspended: existing.suspended, duplicate: true };
        check(room.kind === "direct" && existing.epoch === 0 &&
          roster.length === 1 && roster[0].account_id !== p.accountId &&
          commits.n === 0, "room_conflict");
        await db.query(
          "DELETE FROM orbit_mls_members WHERE room_id=$1", [data.room]);
        // B4-B Z1: the reset below clears suspension, so it must
        // also settle pending rekeys (the revoked sole device is
        // no longer on the roster; leaving them pending gave
        // suspended=false with pendingRekeys=1, adds allowed
        // during a supposedly-pending rekey, then a later commit
        // re-suspended the group out of nowhere).
        await db.query(
          `UPDATE orbit_mls_rekey_queue
             SET status='done',completed_epoch=0
           WHERE room_id=$1 AND status='pending'`, [data.room]);
        await db.query(
          "DELETE FROM orbit_mls_welcomes WHERE room_id=$1", [data.room]);
        await db.query(
          `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
           VALUES($1,$2,$3,0)`, [data.room, p.accountId, p.deviceId]);
        await db.query(
          "UPDATE orbit_mls_groups SET roster_hash=$2,suspended=false WHERE room_id=$1",
          [data.room, rh]);
        return { room: data.room, epoch: 0, rosterHash: rh,
          suspended: false, reset: true };
      }
      await db.query(
        "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,0,$2)",
        [data.room, rh]);
      await db.query(
        `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
         VALUES($1,$2,$3,0)`, [data.room, p.accountId, p.deviceId]);
      return { room: data.room, epoch: 0, rosterHash: rh, suspended: false };
    });
  }

  async function groupState(db, room) {
    const g = await one(db,
      "SELECT * FROM orbit_mls_groups WHERE room_id=$1 FOR UPDATE", [room]);
    check(g, "unavailable");
    return g;
  }

  // Apply one epoch transition. `add`/`remove` list device ids whose
  // roster membership changes in this commit. The opaque commit blob
  // is produced by the client's MLS library; we validate coordination
  // invariants only.
  async function commit(access, data) {
    // B66-C: commit/queueWelcome/add-entries were the
    // exact-shape holdouts (B65-C): enumerable, non-
    // enumerable and symbol extras (e.g. plaintext) were
    // silently dropped and the op reached the transaction.
    data = snapshotData(data,
      ["room", "commitId", "epoch", "commit", "add", "remove"],
      ["room", "commitId", "epoch", "commit", "add", "remove"]);
    if (data) {
      // Add/remove lists (and each add entry) snapshotted
      // once: authority checks and member inserts must name
      // the same devices the epoch check validated.
      if (data.add !== undefined)
        data.add = snapshotList(data.add, (d) => {
          const entry = snapshotData(d, ["deviceId", "accountId"],
            ["deviceId", "accountId"]);
          if (!entry) throw new Error("unreadable add entry");
          return entry;
        });
      if (data.remove !== undefined)
        data.remove = snapshotList(data.remove, (d) => d);
      if (data.add === null || data.remove === null) data = null;
    }
    // B30-B AZ3: epoch was any non-negative integer; >2^31-1
    // reached the integer epoch columns as an opaque driver
    // error instead of invalid_request (same bound in
    // queueWelcome/fetchCommits below).
    // B67-C: a commit AT the integer bound advances to
    // 2147483648 (next = epoch + 1 below), overflowing the
    // integer epoch columns as an opaque driver error.
    // Advancing TO the bound (epoch 2147483646) stays valid;
    // queueWelcome/assertSendAllowed at the bound are
    // unaffected (no advance there).
    check(data && uuidOk(data.room) && uuidOk(data.commitId) &&
      Number.isInteger(data.epoch) && data.epoch >= 0 &&
      data.epoch <= 2147483646 && blobOk(data.commit) &&
      Array.isArray(data.add ?? []) && Array.isArray(data.remove ?? []) &&
      (data.add ?? []).every((d) => d && uuidOk(d.deviceId) && uuidOk(d.accountId)) &&
      (data.remove ?? []).every(uuidOk));
    const changes = [...(data.add ?? []).map(d => d.deviceId), ...(data.remove ?? [])];
    check(changes.length <= 256 && new Set(changes).size === changes.length);
    nowMs(); // AR1
    return transact(async (db) => {
      const p = await principal(db, access);
      await roomMember(db, p, data.room);
      // B16-B AL1: commit was not desired-state -- an exact
      // lost-response retry failed cursor_ahead (the commit
      // itself advanced the epoch), indistinguishable from a
      // genuinely stale/forked commit, pushing clients to
      // re-commit under a fresh id. A stored commit with the
      // same id, room, epoch_from, sender device and blob hash
      // is that retry: return current group state as duplicate,
      // applying nothing again (add/remove lists are not
      // re-applied or re-verified; the blob is the commit).
      // Same id with anything different is id_conflict, as the
      // insert path already reported at the current epoch.
      const prior = await one(db,
        `SELECT room_id,epoch_from,sender_device,commit_hash
         FROM orbit_mls_commits WHERE id=$1`, [data.commitId]);
      if (prior) {
        check(prior.room_id === data.room &&
          prior.epoch_from === data.epoch &&
          prior.sender_device === p.deviceId &&
          prior.commit_hash === hash(data.commit), "id_conflict");
        const g = await one(db,
          `SELECT epoch,roster_hash,suspended FROM orbit_mls_groups
           WHERE room_id=$1`, [data.room]);
        check(g, "unavailable");
        return { room: data.room, epoch: g.epoch,
          rosterHash: g.roster_hash, suspended: g.suspended,
          duplicate: true };
      }
      // B83-C: the identical commit blob under a fresh
      // commit id (another room, or a later epoch) is a
      // replay -- a real MLS commit is bound to its
      // group/epoch and cannot be valid twice. The
      // exact same-id retry returned above; any stored
      // row with this hash now is a different commit.
      check(!await one(db,
        `SELECT 1 FROM orbit_mls_commits WHERE commit_hash=$1`,
        [hash(data.commit)]), "id_conflict");
      // Lock devices before groups, matching revocation lock order.
      for (const d of [...(data.add ?? [])].sort((a, b) => a.deviceId.localeCompare(b.deviceId))) {
        check(await one(db,
          `SELECT 1 FROM orbit_devices dv JOIN orbit_members m
             ON m.room_id=$1 AND m.account_id=dv.account_id AND m.active
           WHERE dv.id=$2 AND dv.account_id=$3 AND dv.revoked_at IS NULL FOR SHARE OF dv`,
          [data.room, d.deviceId, d.accountId]), "unavailable");
      }
      const g = await groupState(db, data.room);
      check(data.epoch === g.epoch, "cursor_ahead"); // stale/future epoch
      // C-F2: while suspended (rekey pending after removal/revoke)
      // only a removal commit covering every pending-rekey device
      // may advance the epoch. Adds during suspension strand a
      // roster device that can never receive a welcome yet passes
      // the send gate; empty commits cannot clear suspension.
      if (g.suspended) {
        const { rows: pendingRows } = await db.query(
          `SELECT device_id FROM orbit_mls_rekey_queue
           WHERE room_id=$1 AND status='pending'`, [data.room]);
        const removes = new Set(data.remove ?? []);
        check((data.add ?? []).length === 0 &&
          pendingRows.every((r) => removes.has(r.device_id)),
          "unavailable");
      }
      // C-F2: bound commit rate per sender device (blob storage).
      // B11-B AG2: the window was open-ended above, so commits
      // stamped while the DB clock was stepped forward counted
      // as "recent" for years after correction -- 60 such rows
      // rate-limited the device indefinitely (verified; AE2
      // bounded claim-audit stamps, not this ledger). A stamp
      // beyond the window (+60 s skew) is a broken clock.
      const commitNow = tick();
      const { n: recentCommits } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_mls_commits
         WHERE sender_device=$1 AND created_at > $2
           AND created_at <= $3`,
        [p.deviceId, new Date(commitNow - 3600_000),
         new Date(commitNow + 60_000)]);
      check(recentCommits < 60, "rate_limited");
      const sender = await one(db,
        `SELECT 1 FROM orbit_mls_members WHERE room_id=$1 AND device_id=$2
         AND removed_epoch IS NULL
         AND EXISTS (SELECT 1 FROM orbit_devices d
           WHERE d.id=orbit_mls_members.device_id
             AND d.revoked_at IS NULL)`,
        [data.room, p.deviceId]);
      check(sender, "unavailable");
      // B68-C: coordination roster grew without bound
      // across commits (256 changes each) past the
      // adapter's 257 roster cap (B39-A create/add/
      // processWelcome), minting a group no adapter
      // state can hold. Refuse a resulting roster over
      // the cap before any mutation; adds of existing /
      // removes of absent devices still fail their own
      // checks below, so this count is exact for valid
      // transitions and only over-counts invalid ones.
      const { n: rosterNow } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_mls_members
         WHERE room_id=$1 AND removed_epoch IS NULL`,
        [data.room]);
      check(rosterNow + (data.add ?? []).length -
        (data.remove ?? []).length <= 257);
      // C-F1 (REV-03 review): add authority. Previously any roster
      // member could add (or re-add after owner removal) any active
      // member's device, defeating REV-02 removal authority. Now
      // adding another account's device requires the room owner or
      // a roster device of that same account. Self-device adds and
      // owner adds are unaffected. Consent/key-package proof inside
      // the opaque commit remains a CP02 library gate.
      if ((data.add ?? []).length) {
        const roomRow = await one(db,
          "SELECT owner FROM orbit_rooms WHERE id=$1", [data.room]);
        if (roomRow.owner !== p.accountId)
          for (const d of data.add)
            check(d.accountId === p.accountId, "unavailable");
      }
      // REV-02 roster client-assertion mitigation: the add/remove
      // lists are client-asserted until a reviewed MLS library can
      // verify them against the opaque commit. Until then a member
      // may remove only their own account's devices; removing
      // another account's device requires the room owner.
      if ((data.remove ?? []).length) {
        const roomRow = await one(db,
          "SELECT owner FROM orbit_rooms WHERE id=$1", [data.room]);
        if (roomRow.owner !== p.accountId) {
          const { rows: foreign } = await db.query(
            `SELECT device_id FROM orbit_mls_members WHERE room_id=$1
               AND device_id = ANY($2::uuid[]) AND account_id <> $3
               AND removed_epoch IS NULL`,
            [data.room, data.remove, p.accountId]);
          check(foreign.length === 0, "unavailable");
        }
      }
      try {
        await db.query(
          `INSERT INTO orbit_mls_commits
             (id,room_id,epoch_from,sender_device,commit_hash,commit)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [data.commitId, data.room, data.epoch, p.deviceId,
            hash(data.commit), data.commit]);
      } catch (e) {
        // Replay (same commit id) or concurrent commit for this epoch.
        if (e.code === "23505") check(false, "id_conflict");
        throw e;
      }
      const next = g.epoch + 1;
      for (const d of data.add ?? []) {
        check(!await one(db,
          `SELECT 1 FROM orbit_mls_members WHERE room_id=$1 AND device_id=$2
           AND removed_epoch IS NULL`, [data.room, d.deviceId]), "id_conflict");
        await db.query(
          `INSERT INTO orbit_mls_members
             (room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,$4)
           ON CONFLICT (room_id,device_id)
           DO UPDATE SET removed_epoch=NULL,added_epoch=$4`,
          [data.room, d.accountId, d.deviceId, next]);
      }
      for (const deviceId of data.remove ?? []) {
        check(await one(db,
          `UPDATE orbit_mls_members SET removed_epoch=$3
           WHERE room_id=$1 AND device_id=$2 AND removed_epoch IS NULL RETURNING device_id`,
          [data.room, deviceId, next]), "unavailable");
      }
      const { rows } = await db.query(
        `SELECT device_id FROM orbit_mls_members
         WHERE room_id=$1 AND removed_epoch IS NULL`, [data.room]);
      check(rows.length > 0);
      const rh = rosterHash(rows.map((r) => r.device_id));
      // A removal commit completes pending rekeys for removed devices;
      // group stays suspended while any rekey remains pending.
      if ((data.remove ?? []).length)
        await db.query(
          `UPDATE orbit_mls_rekey_queue SET status='done',completed_epoch=$2
           WHERE room_id=$1 AND status='pending'
             AND device_id = ANY($3::uuid[])`,
          [data.room, next, data.remove]);
      const pending = await one(db,
        `SELECT count(*)::int AS n FROM orbit_mls_rekey_queue
         WHERE room_id=$1 AND status='pending'`, [data.room]);
      const suspended = pending.n > 0;
      await db.query(
        `UPDATE orbit_mls_groups SET epoch=$2,roster_hash=$3,suspended=$4,
           updated_at=clock_timestamp() WHERE room_id=$1`,
        [data.room, next, rh, suspended]);
      return { room: data.room, epoch: next, rosterHash: rh, suspended };
    });
  }

  // C2 (REV-03 review): fail-closed send gate, sender-bound and
  // atomic. Callers MUST pass their open transaction `db` so the
  // roster/revocation check and the event insert serialize against
  // concurrent revocation/removal (the old (room, epoch) form in
  // its own transaction authorized nobody and raced revocation).
  // Checks: group exists, epoch current, not suspended, sender is
  // a current roster device of an active member with a non-revoked
  // device, and no roster device is revoked/inactive.
  async function assertSendAllowed(db, room, epoch, accountId, deviceId) {
    db = pinnedQuery(db);
    check(uuidOk(room) && uuidOk(accountId) && uuidOk(deviceId) &&
      Number.isInteger(epoch) && epoch >= 0 && epoch <= 2147483647);
    const g = await one(db,
      `SELECT g.epoch,g.suspended FROM orbit_mls_groups g
       JOIN orbit_rooms r ON r.id=g.room_id
       WHERE g.room_id=$1 AND NOT r.closed FOR SHARE OF g, r`, [room]);
    check(g && !g.suspended && g.epoch === epoch, "unavailable");
    check(await one(db,
      `SELECT 1 FROM orbit_mls_members m
       JOIN orbit_members a ON a.room_id=m.room_id AND a.account_id=m.account_id
       JOIN orbit_devices d ON d.id=m.device_id
       WHERE m.room_id=$1 AND m.account_id=$2 AND m.device_id=$3
         AND m.removed_epoch IS NULL AND a.active
         AND d.revoked_at IS NULL`,
      [room, accountId, deviceId]), "unavailable");
    check(!await one(db,
      `SELECT 1 FROM orbit_mls_members m
       JOIN orbit_devices d ON d.id=m.device_id
       LEFT JOIN orbit_members a ON a.room_id=m.room_id AND a.account_id=m.account_id
       WHERE m.room_id=$1 AND m.removed_epoch IS NULL
         AND (d.revoked_at IS NOT NULL OR a.active IS NOT TRUE)`,
      [room]), "unavailable");
    return { epoch: g.epoch };
  }

  async function state(access, data) {
    data = snapshotData(data, ["room"], ["room"]);
    check(data && uuidOk(data.room) && Object.keys(data).length === 1);
    return transact(async (db) => {
      const p = await principal(db, access);
      await roomMember(db, p, data.room);
      const g = await one(db,
        "SELECT epoch,roster_hash,suspended FROM orbit_mls_groups WHERE room_id=$1",
        [data.room]);
      check(g, "unavailable");
      const { rows } = await db.query(
        `SELECT account_id,device_id FROM orbit_mls_members
         WHERE room_id=$1 AND removed_epoch IS NULL ORDER BY device_id`,
        [data.room]);
      const pending = await one(db,
        `SELECT count(*)::int AS n FROM orbit_mls_rekey_queue
         WHERE room_id=$1 AND status='pending'`, [data.room]);
      // C-F4: full roster only for a current roster device. Other
      // room members (incl. roster-removed) get epoch/suspension
      // only, matching fetchCommits' roster requirement.
      const onRoster = rows.some((r) => r.device_id === p.deviceId);
      return { room: data.room, epoch: g.epoch, rosterHash: g.roster_hash,
        suspended: g.suspended,
        members: onRoster ? rows.map((r) => ({
          accountId: r.account_id, deviceId: r.device_id })) : [],
        pendingRekeys: onRoster ? pending.n : 0 };
    });
  }

  // Durable welcome delivery: a roster member queues an opaque
  // welcome for a newly added device; only that device can claim it,
  // exactly once, before expiry.
  async function queueWelcome(access, data) {
    data = snapshotData(data, ["room", "deviceId", "epoch", "welcome"],
      ["room", "deviceId", "epoch", "welcome"]);
    check(data && uuidOk(data.room) && uuidOk(data.deviceId) &&
      Number.isInteger(data.epoch) && data.epoch >= 0 &&
      data.epoch <= 2147483647 && blobOk(data.welcome));
    nowMs(); // AR1
    return transact(async (db) => {
      const p = await principal(db, access);
      await roomMember(db, p, data.room);
      check(data.deviceId !== p.deviceId);
      // B17-B AM1: queueWelcome was not desired-state -- an
      // exact lost-response retry hit UNIQUE(room,device,epoch)
      // as id_conflict, and after the group advanced (or
      // suspended) the epoch check failed it unavailable,
      // although the welcome was stored. A stored welcome for
      // this slot with the identical blob, replayed by the
      // commit sender who queued it (epoch-1 commit proof,
      // same as the fresh path), returns its id duplicate and
      // queues nothing again. A different blob for the slot is
      // id_conflict; anyone else gets unavailable, so the slot
      // cannot be probed/replayed by other members. Claim
      // rules (suspension, expiry, roster) are unchanged.
      const priorWelcome = await one(db,
        `SELECT id,welcome FROM orbit_mls_welcomes
         WHERE room_id=$1 AND device_id=$2 AND epoch=$3`,
        [data.room, data.deviceId, data.epoch]);
      if (priorWelcome) {
        check(data.epoch > 0 && await one(db,
          `SELECT 1 FROM orbit_mls_commits WHERE room_id=$1
             AND sender_device=$2 AND epoch_from=$3`,
          [data.room, p.deviceId, data.epoch - 1]), "unavailable");
        check(priorWelcome.welcome === data.welcome, "id_conflict");
        return { id: priorWelcome.id, duplicate: true };
      }
      // B83-C: the identical Welcome blob for a
      // different admission slot (later re-add, another
      // room/device) is a replay; the exact same-slot
      // retry returned above.
      check(!await one(db,
        `SELECT 1 FROM orbit_mls_welcomes WHERE welcome=$1`,
        [data.welcome]), "id_conflict");
      const group = await groupState(db, data.room);
      check(!group.suspended && group.epoch === data.epoch && data.epoch > 0, "unavailable");
      // B83-C: the admission-commit sender must still
      // be a current, non-revoked roster device (a
      // sender who removed themselves in that commit
      // could otherwise queue the Welcome after exit).
      check(await one(db,
        `SELECT 1 FROM orbit_mls_commits WHERE room_id=$1 AND sender_device=$2
         AND epoch_from=$3
         AND EXISTS (SELECT 1 FROM orbit_mls_members sm
           JOIN orbit_devices sd ON sd.id=sm.device_id
           WHERE sm.room_id=$1 AND sm.device_id=$2
             AND sm.removed_epoch IS NULL
             AND sd.revoked_at IS NULL)`,
        [data.room, p.deviceId, data.epoch - 1]), "unavailable");
      check(await one(db,
        `SELECT 1 FROM orbit_mls_members m
         JOIN orbit_members a ON a.room_id=m.room_id AND a.account_id=m.account_id
         JOIN orbit_devices d ON d.id=m.device_id
         WHERE m.room_id=$1 AND m.device_id=$2 AND m.added_epoch=$3
           AND m.removed_epoch IS NULL AND a.active AND d.revoked_at IS NULL`,
        [data.room, data.deviceId, data.epoch]), "unavailable");
      const id = randomUUID();
      try {
        await db.query(
          `INSERT INTO orbit_mls_welcomes
             (id,room_id,device_id,epoch,welcome,expires_at)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [id, data.room, data.deviceId, data.epoch, data.welcome,
            new Date(tick() + 7 * 24 * 3600_000)]);
      } catch (e) {
        if (e.code === "23505") check(false, "id_conflict");
        throw e;
      }
      return { id };
    });
  }

  async function claimWelcomes(access) {
    nowMs(); // AR1
    return transact(async (db) => {
      const p = await principal(db, access);
      // REV-02 claim grace: redeliver for 10 minutes after first
      // claim so a client crash between claim and durable local
      // storage does not lose the welcome. Clients dedupe by id.
      // B7-B AC2: this returned EVERY claimable welcome in one
      // response -- up to the 500-membership cap x 64 KiB
      // blobs (~32 MiB) for a device added to many groups
      // while offline (verified 60/60 returned). Bound one
      // claim to 50 like fetchCommits; the client claims again
      // for the rest. Unclaimed welcomes sort first so the
      // grace redeliveries below can never starve unclaimed
      // ones behind the cap (clients dedupe by id).
      const { rows } = await db.query(
        `UPDATE orbit_mls_welcomes w
           SET claimed_at=COALESCE(claimed_at,$2)
         WHERE device_id=$1 AND expires_at>$2
           AND expires_at <= $2 + interval '7 days 60 seconds'
           AND (claimed_at IS NULL OR (claimed_at > $2 - interval '10 minutes'
             AND claimed_at <= $2 + interval '60 seconds'))
           AND w.id IN (SELECT w2.id FROM orbit_mls_welcomes w2
             WHERE w2.device_id=$1 AND w2.expires_at>$2
               AND w2.expires_at <= $2 + interval '7 days 60 seconds'
               AND (w2.claimed_at IS NULL
                 OR (w2.claimed_at > $2 - interval '10 minutes'
                   AND w2.claimed_at <= $2 + interval '60 seconds'))
               AND EXISTS (SELECT 1 FROM orbit_mls_members m
                 JOIN orbit_rooms r ON r.id=m.room_id
                 JOIN orbit_members a ON a.room_id=m.room_id AND a.account_id=m.account_id
                 JOIN orbit_mls_groups g ON g.room_id=m.room_id
                 WHERE m.room_id=w2.room_id AND m.device_id=w2.device_id
                   AND m.removed_epoch IS NULL AND m.added_epoch=w2.epoch
                   AND NOT r.closed AND a.active AND NOT g.suspended)
             ORDER BY w2.claimed_at NULLS FIRST, w2.expires_at, w2.id
             LIMIT 50)
           AND EXISTS (SELECT 1 FROM orbit_mls_members m
             JOIN orbit_rooms r ON r.id=m.room_id
             JOIN orbit_members a ON a.room_id=m.room_id AND a.account_id=m.account_id
             JOIN orbit_mls_groups g ON g.room_id=m.room_id
             WHERE m.room_id=w.room_id AND m.device_id=w.device_id
               AND m.removed_epoch IS NULL AND m.added_epoch=w.epoch
               AND NOT r.closed AND a.active AND NOT g.suspended
             FOR SHARE OF r, g, m, a)
         RETURNING id,room_id,epoch,welcome`,
        [p.deviceId, new Date(tick())]);
      return rows.map((r) => ({ id: r.id, room: r.room_id,
        epoch: r.epoch, welcome: r.welcome }));
    });
  }

  // Offline members fetch the exact opaque commits that advanced
  // each epoch after their cursor. Room members only; blobs are
  // client ciphertext, never plaintext.
  async function fetchCommits(access, data) {
    data = snapshotData(data, ["room", "afterEpoch", "limit"],
      ["room", "afterEpoch", "limit"]);
    check(data && uuidOk(data.room) &&
      Number.isInteger(data.afterEpoch) && data.afterEpoch >= -1 &&
      data.afterEpoch <= 2147483647 &&
      (data.limit === undefined ||
        (Number.isInteger(data.limit) && data.limit >= 1 && data.limit <= 50)) &&
      Object.keys(data).every(k => ["room","afterEpoch","limit"].includes(k)));
    return transact(async (db) => {
      const p = await principal(db, access);
      await roomMember(db, p, data.room);
      // Room membership alone is insufficient: only a current MLS roster
      // device may fetch commits, and never before its admission transition.
      const group = await groupState(db, data.room);
      // B13-B AI3: afterEpoch beyond the group epoch returned
      // {commits:[], next:afterEpoch}, so a cursor ahead of the
      // ledger (restored backup, wrong room) stuck forever --
      // every future commit has epoch_from <= afterEpoch and
      // was never fetched. Delivery sync already fails this
      // cursor_ahead; do the same so the client resyncs.
      check(data.afterEpoch <= group.epoch, "cursor_ahead");
      const member = await one(db,
        `SELECT added_epoch FROM orbit_mls_members WHERE room_id=$1
         AND account_id=$2 AND device_id=$3 AND removed_epoch IS NULL`,
        [data.room, p.accountId, p.deviceId]);
      check(member, "unavailable");
      const { rows } = await db.query(
        `SELECT id,epoch_from AS "epochFrom",sender_device AS "senderDevice",
           commit,created_at AS "at" FROM orbit_mls_commits
         WHERE room_id=$1 AND epoch_from>$2 AND epoch_from >= $4
           AND commit IS NOT NULL ORDER BY epoch_from LIMIT $3`,
        [data.room, data.afterEpoch, data.limit ?? 50, Math.max(0, member.added_epoch - 1)]);
      // B83-C: a NULL-blob (legacy) or missing commit
      // row was silently skipped and `next` advanced
      // past the gap, forking the fetching client from
      // the ledger. The page must start exactly at the
      // first expected epoch_from and be contiguous;
      // an empty page is only valid when no commit is
      // owed between the cursor and the group epoch.
      const firstExpected = Math.max(data.afterEpoch + 1,
        member.added_epoch - 1);
      check(rows.every((r, i) =>
          r.epochFrom === firstExpected + i) &&
        (rows.length > 0 || firstExpected > group.epoch - 1),
        "unavailable");
      return { commits: rows,
        next: rows.at(-1)?.epochFrom ?? data.afterEpoch };
    });
  }

  return { registerKeyPackage, claimKeyPackage, keyPackageStatus,
    createGroup, commit, fetchCommits,
    assertSendAllowed, state, queueWelcome, claimWelcomes };
}
