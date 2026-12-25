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
//   (replay rejected); one commit per epoch transition, so concurrent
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
export const rosterHash = (deviceIds) =>
  hash([...deviceIds].sort().join(","));

// Run inside the very same transaction that invalidates this device.
export async function queueDeviceRevocation(db, accountId, deviceId) {
  const { rows } = await db.query(
    `SELECT m.room_id FROM orbit_mls_members m
     JOIN orbit_mls_groups g ON g.room_id=m.room_id
     WHERE m.account_id=$1 AND m.device_id=$2 AND m.removed_epoch IS NULL
     ORDER BY m.room_id FOR UPDATE OF g, m`,
    [accountId, deviceId]);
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

export function mlsService(database, resolve, clock = Date.now) {
  async function registerKeyPackage(access, data) {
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
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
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
           AND (expires_at <= $2
             OR (consumed_at IS NOT NULL AND consumed_at < $2 - interval '7 days'))`,
        [p.deviceId, new Date(clock())]);
      const held = await one(db,
        `SELECT count(*) FILTER (WHERE NOT last_resort)::int AS regular,
           count(*) FILTER (WHERE last_resort)::int AS "lastResort"
         FROM orbit_mls_key_packages WHERE device_id=$1
           AND consumed_at IS NULL AND expires_at>$2`,
        [p.deviceId, new Date(clock())]);
      check(data.lastResort ? held.lastResort < 5 : held.regular < 100,
        "rate_limited");
      {
        const key = await one(db,
          "SELECT thumbprint FROM orbit_device_keys WHERE device_id=$1",
          [p.deviceId]);
        check(key && key.thumbprint === data.credentialThumbprint,
          "unavailable");
      }
      const id = randomUUID();
      const expiresAt = new Date(clock() + data.ttlMinutes * 60000);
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
           AND NOT last_resort`, [p.deviceId, new Date(clock())]);
      return { id, expiresAt, stock: stock.n, replenish: stock.n < 5 };
    });
  }

  async function keyPackageStatus(access) {
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      const row = await one(db,
        `SELECT count(*) FILTER (WHERE NOT last_resort)::int AS stock,
           count(*) FILTER (WHERE last_resort)::int AS "lastResort",
           min(expires_at) AS "nextExpiry"
         FROM orbit_mls_key_packages WHERE device_id=$1
           AND consumed_at IS NULL AND expires_at>$2`,
        [p.deviceId, new Date(clock())]);
      return { ...row, replenish: row.stock < 5 };
    });
  }

  // Consume one unexpired package for a target device (exactly once).
  async function claimKeyPackage(access, data) {
    check(data && uuidOk(data.deviceId) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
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
      const now = new Date(clock());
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
               AND target_device=$2)
           + (SELECT count(*) FROM orbit_mls_key_packages kp
               WHERE kp.claimed_by_account=$1 AND kp.consumed_at > $3
                 AND kp.device_id=$2
                 AND NOT EXISTS (SELECT 1 FROM orbit_mls_claim_audit a
                   WHERE a.package_id=kp.id)) AS target,
           (SELECT count(*) FROM orbit_mls_claim_audit
             WHERE claimer_account=$1 AND claimed_at > $3)
           + (SELECT count(*) FROM orbit_mls_key_packages kp
               WHERE kp.claimed_by_account=$1 AND kp.consumed_at > $3
                 AND NOT EXISTS (SELECT 1 FROM orbit_mls_claim_audit a
                   WHERE a.package_id=kp.id)) AS total`,
        [p.accountId, data.deviceId, new Date(clock() - 24 * 3600_000)]);
      drain.target = Number(drain.target); drain.total = Number(drain.total);
      check(drain.target < 10 && drain.total < 50, "rate_limited");
      const audit = (packageId, lastResort) => db.query(
        `INSERT INTO orbit_mls_claim_audit
           (id,claimer_account,claimer_device,target_device,package_id,
            last_resort,claimed_at) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), p.accountId, p.deviceId, data.deviceId,
         packageId, lastResort, now]);
      const row = await one(db,
        `UPDATE orbit_mls_key_packages
           SET consumed_at=$2, claimed_by_account=$3, claimed_by_device=$4
         WHERE id=(SELECT id FROM orbit_mls_key_packages
                   WHERE device_id=$1 AND consumed_at IS NULL
                     AND expires_at>$2 AND NOT last_resort
                   ORDER BY created_at LIMIT 1
                   FOR UPDATE SKIP LOCKED)
         RETURNING id,package,expires_at,credential_thumbprint,ciphersuite`,
        [data.deviceId, now, p.accountId, p.deviceId]);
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
           AND last_resort ORDER BY created_at LIMIT 1`,
        [data.deviceId, now]);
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
    check(data && uuidOk(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      const room = await roomMember(db, p, data.room);
      // Group rooms: only the room owner may create MLS state, so a
      // member cannot squat the group as sole roster member.
      check(room.kind !== "group" || room.owner === p.accountId, "unavailable");
      const rh = rosterHash([p.deviceId]);
      const existing = await one(db,
        "SELECT epoch FROM orbit_mls_groups WHERE room_id=$1 FOR UPDATE",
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
        check(room.kind === "direct" && existing.epoch === 0 &&
          roster.length === 1 && roster[0].account_id !== p.accountId &&
          commits.n === 0, "room_conflict");
        await db.query(
          "DELETE FROM orbit_mls_members WHERE room_id=$1", [data.room]);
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
    check(data && uuidOk(data.room) && uuidOk(data.commitId) &&
      Number.isInteger(data.epoch) && data.epoch >= 0 &&
      blobOk(data.commit) &&
      Array.isArray(data.add ?? []) && Array.isArray(data.remove ?? []) &&
      (data.add ?? []).every((d) => d && uuidOk(d.deviceId) && uuidOk(d.accountId)) &&
      (data.remove ?? []).every(uuidOk));
    const changes = [...(data.add ?? []).map(d => d.deviceId), ...(data.remove ?? [])];
    check(changes.length <= 256 && new Set(changes).size === changes.length);
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      await roomMember(db, p, data.room);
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
      const { n: recentCommits } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_mls_commits
         WHERE sender_device=$1 AND created_at > $2`,
        [p.deviceId, new Date(clock() - 3600_000)]);
      check(recentCommits < 60, "rate_limited");
      const sender = await one(db,
        `SELECT 1 FROM orbit_mls_members WHERE room_id=$1 AND device_id=$2
         AND removed_epoch IS NULL`, [data.room, p.deviceId]);
      check(sender, "unavailable");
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
    check(db && typeof db.query === "function" && uuidOk(room) &&
      uuidOk(accountId) && uuidOk(deviceId) && Number.isInteger(epoch));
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
    check(data && uuidOk(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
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
    check(data && uuidOk(data.room) && uuidOk(data.deviceId) &&
      Number.isInteger(data.epoch) && data.epoch >= 0 && blobOk(data.welcome));
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      await roomMember(db, p, data.room);
      check(data.deviceId !== p.deviceId);
      const group = await groupState(db, data.room);
      check(!group.suspended && group.epoch === data.epoch && data.epoch > 0, "unavailable");
      check(await one(db,
        `SELECT 1 FROM orbit_mls_commits WHERE room_id=$1 AND sender_device=$2
         AND epoch_from=$3`, [data.room, p.deviceId, data.epoch - 1]), "unavailable");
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
            new Date(clock() + 7 * 24 * 3600_000)]);
      } catch (e) {
        if (e.code === "23505") check(false, "id_conflict");
        throw e;
      }
      return { id };
    });
  }

  async function claimWelcomes(access) {
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      // REV-02 claim grace: redeliver for 10 minutes after first
      // claim so a client crash between claim and durable local
      // storage does not lose the welcome. Clients dedupe by id.
      const { rows } = await db.query(
        `UPDATE orbit_mls_welcomes w
           SET claimed_at=COALESCE(claimed_at,$2)
         WHERE device_id=$1 AND expires_at>$2
           AND (claimed_at IS NULL OR claimed_at > $2 - interval '10 minutes')
           AND EXISTS (SELECT 1 FROM orbit_mls_members m
             JOIN orbit_rooms r ON r.id=m.room_id
             JOIN orbit_members a ON a.room_id=m.room_id AND a.account_id=m.account_id
             JOIN orbit_mls_groups g ON g.room_id=m.room_id
             WHERE m.room_id=w.room_id AND m.device_id=w.device_id
               AND m.removed_epoch IS NULL AND m.added_epoch=w.epoch
               AND NOT r.closed AND a.active AND NOT g.suspended
             FOR SHARE OF r, g, m, a)
         RETURNING id,room_id,epoch,welcome`,
        [p.deviceId, new Date(clock())]);
      return rows.map((r) => ({ id: r.id, room: r.room_id,
        epoch: r.epoch, welcome: r.welcome }));
    });
  }

  // Offline members fetch the exact opaque commits that advanced
  // each epoch after their cursor. Room members only; blobs are
  // client ciphertext, never plaintext.
  async function fetchCommits(access, data) {
    check(data && uuidOk(data.room) &&
      Number.isInteger(data.afterEpoch) && data.afterEpoch >= -1 &&
      (data.limit === undefined ||
        (Number.isInteger(data.limit) && data.limit >= 1 && data.limit <= 50)) &&
      Object.keys(data).every(k => ["room","afterEpoch","limit"].includes(k)));
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      await roomMember(db, p, data.room);
      // Room membership alone is insufficient: only a current MLS roster
      // device may fetch commits, and never before its admission transition.
      await groupState(db, data.room);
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
      return { commits: rows,
        next: rows.at(-1)?.epochFrom ?? data.afterEpoch };
    });
  }

  return { registerKeyPackage, claimKeyPackage, keyPackageStatus,
    createGroup, commit, fetchCommits,
    assertSendAllowed, state, queueWelcome, claimWelcomes };
}
