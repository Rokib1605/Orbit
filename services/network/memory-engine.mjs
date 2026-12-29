// B54-B F05 Friendship Memory Engine: opt-in, user-
// curated memory entries with opaque source labels,
// behind flag f05_memory_engine (default OFF every mode
// incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-
// refused in config.mjs). Queue pri 31 (pri 19-30 already
// implemented B39-B53; F03/F13/F24 blocked design-only).
// 0/56 promoted. NO AI/ML indexing, summarisation or
// inference: entries are exactly what the owner typed,
// stored server-readable PLAINTEXT until P01 + P02 +
// owner AI/processing decision. Opt-in required to add
// or list; delete works while opted out. Delete nulls
// title/note/source at rest (payload hash kept only for
// idempotent-replay conflict detection); tombstones
// reaped 30 d by cleanup memory section.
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
// B55-A BB55-1: isWellFormed + code-point length
// (BA54-4 parity) -- a lone surrogate was stored as a
// replacement character, and 120 emoji (120 DB chars)
// were refused by UTF-16 length.
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const MEMORY_KINDS = Object.freeze(
  ["moment", "plan", "quote", "note"]);
export const MEMORY_CAP = 200;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function memoryEngineService(database, resolve,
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
      new Date(now).getUTCFullYear() <= 9999, "unavailable");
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
  // Lock order: resolve -> 132 keyed by account
  // (namespace 246187132, new; 131 wishes).
  const lock = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187132, hashtext($1))",
    [accountId]);
  const optedIn = async (db, accountId) => {
    const row = await one(db,
      `SELECT on_flag FROM orbit_memory_optins
       WHERE account_id=$1`, [accountId]);
    check(row?.on_flag === true, "unavailable");
  };
  const shape = (row, duplicate) => ({
    id: row.id, kind: row.kind, title: row.title,
    note: row.note, sourceRef: row.source_ref,
    state: row.state,
    createdAt: new Date(row.created_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function optInSet(access, data) {
    const input = exact(data, ["on"]);
    check(typeof input.on === "boolean");
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      await db.query(
        `INSERT INTO orbit_memory_optins
           (account_id, on_flag, updated_at) VALUES($1,$2,$3)
         ON CONFLICT(account_id) DO UPDATE
           SET on_flag=EXCLUDED.on_flag,
               updated_at=EXCLUDED.updated_at`,
        [p.accountId, input.on, new Date(nowMs())]);
      return { on: input.on };
    });
  }

  async function add(access, data) {
    const input = exact(data,
      ["clientId", "kind", "title", "note", "sourceRef"]);
    check(uuidOk(input.clientId) &&
      MEMORY_KINDS.includes(input.kind) &&
      textOk(input.title, 1, 120) &&
      textOk(input.note, 0, 1000) &&
      textOk(input.sourceRef, 0, 200) &&
      input.sourceRef.trim() === input.sourceRef);
    const payloadHash = hashOf([input.kind, input.title,
      input.note, input.sourceRef]);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      await optedIn(db, p.accountId);
      const prior = await one(db,
        `SELECT * FROM orbit_memory_entries
         WHERE account_id=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(prior, true);
      }
      const n = await one(db,
        `SELECT count(*)::int AS n FROM orbit_memory_entries
         WHERE account_id=$1 AND state='active'`,
        [p.accountId]);
      check(n.n < MEMORY_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_memory_entries
           (id, account_id, client_id, kind, title, note,
            source_ref, payload_hash, state, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',$9)
         RETURNING *`,
        [randomUUID(), p.accountId, input.clientId,
          input.kind, input.title, input.note,
          input.sourceRef, payloadHash, new Date(nowMs())]);
      return shape(row, false);
    });
  }

  async function list(access, data) {
    exact(data ?? {}, []);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      await optedIn(db, p.accountId);
      const rows = (await db.query(
        `SELECT * FROM orbit_memory_entries
         WHERE account_id=$1 AND state='active'
         ORDER BY created_at DESC, id DESC LIMIT $2`,
        [p.accountId, MEMORY_CAP])).rows;
      return { entries: rows.map((r) => shape(r)) };
    });
  }

  async function remove(access, data) {
    const input = exact(data, ["id"]);
    check(uuidOk(input.id));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const row = await one(db,
        `UPDATE orbit_memory_entries
         SET state='deleted', title=NULL, note=NULL,
             source_ref=NULL, deleted_at=$3
         WHERE id=$1 AND account_id=$2 AND state='active'
         RETURNING id`,
        [input.id, p.accountId, new Date(nowMs())]);
      if (!row) {
        // Already-deleted own entry is idempotent; a
        // foreign/absent id is uniform unavailable.
        const own = await one(db,
          `SELECT id FROM orbit_memory_entries
           WHERE id=$1 AND account_id=$2`,
          [input.id, p.accountId]);
        check(own, "unavailable");
        return { id: input.id, deleted: false };
      }
      return { id: input.id, deleted: true };
    });
  }

  return { optInSet, add, list, remove };
}
