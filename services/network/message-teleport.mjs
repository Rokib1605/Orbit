// B54-B F22 Message Teleportation: draft handover
// between the owner's OWN devices, behind flag
// f22_message_teleport (default OFF every mode incl.
// lab, staging synthetic-ack opt-in only, production/
// unknown forced off in flags.mjs + startup-refused in
// config.mjs). Queue pri 34. 0/56 promoted. A draft
// envelope offered from one device can be claimed once
// by a DIFFERENT device of the same account within its
// TTL; claim/cancel/expiry null the envelope at rest
// and it is never served again. Envelope is server-
// readable PLAINTEXT-labelled (base64 is not
// encryption) until P01 + P02 + verified device
// pairing; no paired-web/laptop claim. Foreign,
// same-device, expired and already-claimed claims are
// uniform unavailable (no existence oracle).
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const envelopeOk = (v) => typeof v === "string" &&
  v.length > 0 && v.length <= 16384 &&
  /^[A-Za-z0-9_-]+$/.test(v) &&
  Buffer.from(v, "base64url").toString("base64url") === v;
// B55-A BB55-1: isWellFormed + code-point length
// (BA54-4 parity), as in memory-engine.
const labelOk = (v) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= 1 && [...v].length <= 80 &&
  v.trim() === v &&
  !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v);
export const DRAFT_CAP = 20;
export const DRAFT_TTL_MIN = 60;
export const DRAFT_TTL_MAX = 86400;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function messageTeleportService(database, resolve,
    clock = Date.now) {
  // B64-B: database.transaction was re-read per op, so
  // swapping it after wiring -- or a getter/proxy flip
  // after the first read -- retargeted every op to a
  // substitute transaction, and shapeless/unreadable
  // wiring pinned it or crashed raw (B63-C residual).
  // Snapshot + pin it exactly once (intrinsic bind,
  // polls parity); plain-object database only, shapeless
  // wiring refuses unavailable, shapeless resolve
  // sign_in, before any query.
  let pinnedTx = null;
  try {
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function"
    ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + DRAFT_TTL_MAX * 1000)
        .getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  // Lock order: resolve -> 135 keyed by account
  // (namespace 246187135, new; 134 live translation).
  const lock = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187135, hashtext($1))",
    [accountId]);
  // B55-A BB55-3: expired live drafts kept the plaintext
  // envelope at rest until cleanup ran -- claim/cancel/
  // list/replay left state='live' + envelope in place.
  // Every own-account op lazily expires the caller's
  // drafts first (same transition cleanup makes); a
  // foreign claim sweeps only the caller's own rows, so
  // it neither mutates nor oracles the target row. The
  // sweep commits in its own transaction: inside the op
  // transaction a refusal (claim unavailable, offer
  // id_conflict) would roll the expiry back with it.
  const sweep = (access) => transact(
    async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      await db.query(
        `UPDATE orbit_draft_handovers
         SET state='expired', envelope=NULL, terminal_at=$2
         WHERE account_id=$1 AND state='live'
           AND expires_at<=$2`,
        [p.accountId, new Date(nowMs())]);
    });
  const shape = (row, duplicate) => ({
    id: row.id, label: row.label, state: row.state,
    fromDevice: row.from_device,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function offer(access, data) {
    const input = exact(data,
      ["clientId", "label", "envelope", "ttlSeconds"]);
    check(uuidOk(input.clientId) && labelOk(input.label) &&
      envelopeOk(input.envelope) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= DRAFT_TTL_MIN &&
      input.ttlSeconds <= DRAFT_TTL_MAX);
    const payloadHash = hashOf([input.label,
      input.envelope, input.ttlSeconds]);
    await sweep(access);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_draft_handovers
         WHERE account_id=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        // Replay returns the (possibly terminal)
        // tombstone; envelope is never resent. Expired
        // rows were transitioned by the sweep above.
        return shape(prior, true);
      }
      const n = await one(db,
        `SELECT count(*)::int AS n FROM orbit_draft_handovers
         WHERE account_id=$1 AND state='live'
           AND expires_at>$2`,
        [p.accountId, new Date(now)]);
      check(n.n < DRAFT_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_draft_handovers
           (id, account_id, from_device, client_id, label,
            envelope, payload_hash, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'live',$8,$9)
         RETURNING *`,
        [randomUUID(), p.accountId, p.deviceId,
          input.clientId, input.label, input.envelope,
          payloadHash, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return shape(row, false);
    });
  }

  async function list(access, data) {
    exact(data ?? {}, []);
    await sweep(access);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const now = nowMs();
      const rows = (await db.query(
        `SELECT * FROM orbit_draft_handovers
         WHERE account_id=$1 AND state='live'
           AND expires_at>$2
         ORDER BY created_at DESC, id DESC LIMIT $3`,
        [p.accountId, new Date(now), DRAFT_CAP])).rows;
      return { drafts: rows.map((r) => shape(r)) };
    });
  }

  async function claim(access, data) {
    const input = exact(data, ["id"]);
    check(uuidOk(input.id));
    await sweep(access);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const now = nowMs();
      const row = await one(db,
        `SELECT * FROM orbit_draft_handovers
         WHERE id=$1 AND account_id=$2 FOR UPDATE`,
        [input.id, p.accountId]);
      check(row && row.state === "live" &&
        +new Date(row.expires_at) > now &&
        row.from_device !== p.deviceId, "unavailable");
      await db.query(
        `UPDATE orbit_draft_handovers
         SET state='claimed', envelope=NULL,
             claimed_by=$2, terminal_at=$3
         WHERE id=$1`,
        [input.id, p.deviceId, new Date(now)]);
      return { id: row.id, label: row.label,
        envelope: row.envelope, claimed: true };
    });
  }

  async function cancel(access, data) {
    const input = exact(data, ["id"]);
    check(uuidOk(input.id));
    await sweep(access);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const now = nowMs();
      const row = await one(db,
        `UPDATE orbit_draft_handovers
         SET state='cancelled', envelope=NULL,
             terminal_at=$3
         WHERE id=$1 AND account_id=$2 AND state='live'
           AND expires_at>$3
         RETURNING id`,
        [input.id, p.accountId, new Date(now)]);
      if (!row) {
        const own = await one(db,
          `SELECT id FROM orbit_draft_handovers
           WHERE id=$1 AND account_id=$2`,
          [input.id, p.accountId]);
        check(own, "unavailable");
        return { id: input.id, cancelled: false };
      }
      return { id: input.id, cancelled: true };
    });
  }

  return { offer, list, claim, cancel };
}
