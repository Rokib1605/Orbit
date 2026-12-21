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

export function mlsService(database, resolve, clock = Date.now) {
  async function registerKeyPackage(access, data) {
    check(data && blobOk(data.package) &&
      Number.isInteger(data.ttlMinutes) &&
      data.ttlMinutes >= 5 && data.ttlMinutes <= 30 * 24 * 60 &&
      Object.keys(data).length === 2);
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      const id = randomUUID();
      const expiresAt = new Date(clock() + data.ttlMinutes * 60000);
      try {
        await db.query(
          `INSERT INTO orbit_mls_key_packages
             (id,account_id,device_id,package_hash,package,expires_at)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [id, p.accountId, p.deviceId, hash(data.package), data.package,
            expiresAt]);
      } catch (e) {
        if (e.code === "23505") check(false, "id_conflict");
        throw e;
      }
      return { id, expiresAt };
    });
  }

  // Consume one unexpired package for a target device (exactly once).
  async function claimKeyPackage(access, data) {
    check(data && uuidOk(data.deviceId) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      await resolve(db, access);
      const row = await one(db,
        `UPDATE orbit_mls_key_packages SET consumed_at=$2
         WHERE id=(SELECT id FROM orbit_mls_key_packages
                   WHERE device_id=$1 AND consumed_at IS NULL
                     AND expires_at>$2 ORDER BY created_at LIMIT 1
                   FOR UPDATE SKIP LOCKED)
         RETURNING id,package,expires_at`,
        [data.deviceId, new Date(clock())]);
      check(row, "unavailable");
      return { id: row.id, package: row.package, expiresAt: row.expires_at };
    });
  }

  async function roomMember(db, principal, room) {
    check(uuidOk(room));
    const r = await one(db,
      "SELECT kind FROM orbit_rooms WHERE id=$1 AND NOT closed FOR SHARE",
      [room]);
    check(r, "unavailable");
    check(await one(db,
      `SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2
       AND active`, [room, principal.accountId]), "unavailable");
  }

  // Create group state at epoch 0 with the creator device as sole member.
  async function createGroup(access, data) {
    check(data && uuidOk(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      await roomMember(db, p, data.room);
      const rh = rosterHash([p.deviceId]);
      try {
        await db.query(
          "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,0,$2)",
          [data.room, rh]);
      } catch (e) {
        if (e.code === "23505") check(false, "room_conflict");
        throw e;
      }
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
      (data.add ?? []).every((d) => uuidOk(d.deviceId) && uuidOk(d.accountId)) &&
      (data.remove ?? []).every(uuidOk));
    return database.transaction(async (db) => {
      const p = await resolve(db, access);
      await roomMember(db, p, data.room);
      const g = await groupState(db, data.room);
      check(data.epoch === g.epoch, "cursor_ahead"); // stale/future epoch
      const sender = await one(db,
        `SELECT 1 FROM orbit_mls_members WHERE room_id=$1 AND device_id=$2
         AND removed_epoch IS NULL`, [data.room, p.deviceId]);
      check(sender, "unavailable");
      try {
        await db.query(
          `INSERT INTO orbit_mls_commits
             (id,room_id,epoch_from,sender_device,commit_hash)
           VALUES($1,$2,$3,$4,$5)`,
          [data.commitId, data.room, data.epoch, p.deviceId,
            hash(data.commit)]);
      } catch (e) {
        // Replay (same commit id) or concurrent commit for this epoch.
        if (e.code === "23505") check(false, "id_conflict");
        throw e;
      }
      const next = g.epoch + 1;
      for (const d of data.add ?? []) {
        // Added device must be active and belong to a room member.
        check(await one(db,
          `SELECT 1 FROM orbit_devices dv JOIN orbit_members m
             ON m.room_id=$1 AND m.account_id=dv.account_id AND m.active
           WHERE dv.id=$2 AND dv.account_id=$3 AND dv.revoked_at IS NULL`,
          [data.room, d.deviceId, d.accountId]), "unavailable");
        await db.query(
          `INSERT INTO orbit_mls_members
             (room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,$4)
           ON CONFLICT (room_id,device_id)
           DO UPDATE SET removed_epoch=NULL,added_epoch=$4`,
          [data.room, d.accountId, d.deviceId, next]);
      }
      for (const deviceId of data.remove ?? []) {
        await db.query(
          `UPDATE orbit_mls_members SET removed_epoch=$3
           WHERE room_id=$1 AND device_id=$2 AND removed_epoch IS NULL`,
          [data.room, deviceId, next]);
        await db.query(
          `INSERT INTO orbit_mls_rekey_queue(id,room_id,device_id,reason)
           VALUES($1,$2,$3,'device_removed')
           ON CONFLICT (room_id,device_id,reason,status) DO NOTHING`,
          [randomUUID(), data.room, deviceId]);
      }
      const { rows } = await db.query(
        `SELECT device_id FROM orbit_mls_members
         WHERE room_id=$1 AND removed_epoch IS NULL`, [data.room]);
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

  // Device revocation/removal outside a commit: suspend + queue rekey.
  // Internal: called by device management with account/device ids.
  async function queueRevocation(accountId, deviceId) {
    return database.transaction(async (db) => {
      const { rows } = await db.query(
        `SELECT room_id FROM orbit_mls_members
         WHERE account_id=$1 AND device_id=$2 AND removed_epoch IS NULL`,
        [accountId, deviceId]);
      for (const { room_id } of rows) {
        await db.query(
          `INSERT INTO orbit_mls_rekey_queue(id,room_id,device_id,reason)
           VALUES($1,$2,$3,'device_revoked')
           ON CONFLICT (room_id,device_id,reason,status) DO NOTHING`,
          [randomUUID(), room_id, deviceId]);
        await db.query(
          "UPDATE orbit_mls_groups SET suspended=true WHERE room_id=$1",
          [room_id]);
      }
      return { groups: rows.length };
    });
  }

  // Fail-closed send gate for the future encrypted send path.
  async function assertSendAllowed(room, epoch) {
    return database.transaction(async (db) => {
      const g = await one(db,
        "SELECT epoch,suspended FROM orbit_mls_groups WHERE room_id=$1",
        [room]);
      check(g && !g.suspended && g.epoch === epoch, "unavailable");
      return { epoch: g.epoch };
    });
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
      return { room: data.room, epoch: g.epoch, rosterHash: g.roster_hash,
        suspended: g.suspended, members: rows.map((r) => ({
          accountId: r.account_id, deviceId: r.device_id })),
        pendingRekeys: pending.n };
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
      check(await one(db,
        `SELECT 1 FROM orbit_mls_members WHERE room_id=$1 AND device_id=$2
         AND removed_epoch IS NULL`, [data.room, p.deviceId]), "unavailable");
      check(await one(db,
        `SELECT 1 FROM orbit_mls_members WHERE room_id=$1 AND device_id=$2
         AND removed_epoch IS NULL`, [data.room, data.deviceId]), "unavailable");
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
      const { rows } = await db.query(
        `UPDATE orbit_mls_welcomes SET claimed_at=$2
         WHERE device_id=$1 AND claimed_at IS NULL AND expires_at>$2
         RETURNING id,room_id,epoch,welcome`,
        [p.deviceId, new Date(clock())]);
      return rows.map((r) => ({ id: r.id, room: r.room_id,
        epoch: r.epoch, welcome: r.welcome }));
    });
  }

  return { registerKeyPackage, claimKeyPackage, createGroup, commit,
    queueRevocation, assertSendAllowed, state, queueWelcome, claimWelcomes };
}
