// B54-B F23 Personalized AI Memory Search: keyword
// search over the owner's own F05 memory entries plus
// saved searches, behind flag f23_memory_search
// (default OFF every mode incl. lab, staging synthetic-
// ack opt-in only, production/unknown forced off in
// flags.mjs + startup-refused in config.mjs). Queue
// pri 32. 0/56 promoted. HONEST LABELLING: this is NOT
// AI -- exact case-insensitive substring matching over
// entries the owner curated and opted into (F05 opt-in
// required); no embeddings, ranking model, inference or
// cloud processing, and no other account's entries are
// ever searched. Queries/saved searches are server-
// readable PLAINTEXT until P01 + P02 + owner AI choice.
// Deleted saved searches null the query at rest (hash
// kept for replay conflicts); tombstones reaped 30 d.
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
// B55-A BB55-1/BB55-4: isWellFormed + code-point length
// (BA54-4 parity), and the same tab/newline/CR textOk
// allows in F05 title/note -- a multiline entry could
// not be searched by its own text. Other controls/Cf
// stay refused.
const queryOk = (v) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= 1 && [...v].length <= 100 &&
  v.trim() === v &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const SAVED_SEARCH_CAP = 50;
const hashOf = (q) => createHash("sha256")
  .update(q).digest("base64url");

export function memorySearchService(database, resolve,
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
  // Lock order: resolve -> 132 keyed by account, the
  // SAME namespace as memory-engine (B55-A BB55-2):
  // search/save read the F05 opt-in + entries tables, so
  // a separate 133 namespace left opt-out/delete
  // unserialized against concurrent search/save on real
  // PG. Namespace 246187133 is retired unused.
  const lock = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187132, hashtext($1))",
    [accountId]);
  const optedIn = async (db, accountId) => {
    const row = await one(db,
      `SELECT on_flag FROM orbit_memory_optins
       WHERE account_id=$1`, [accountId]);
    check(row?.on_flag === true, "unavailable");
  };
  const savedShape = (row, duplicate) => ({
    id: row.id, query: row.query, state: row.state,
    createdAt: new Date(row.created_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function search(access, data) {
    const input = exact(data, ["query", "limit"]);
    check(queryOk(input.query) &&
      Number.isInteger(input.limit) &&
      input.limit >= 1 && input.limit <= 50);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      await optedIn(db, p.accountId);
      const needle = "%" + input.query
        .replace(/[\\%_]/g, "\\$&") + "%";
      const rows = (await db.query(
        `SELECT id, kind, title, note, source_ref,
                created_at
         FROM orbit_memory_entries
         WHERE account_id=$1 AND state='active'
           AND (title ILIKE $2 ESCAPE '\\'
             OR note ILIKE $2 ESCAPE '\\')
         ORDER BY created_at DESC, id DESC LIMIT $3`,
        [p.accountId, needle, input.limit])).rows;
      return { method: "keyword", results: rows.map((r) => ({
        id: r.id, kind: r.kind, title: r.title,
        note: r.note, sourceRef: r.source_ref,
        createdAt: new Date(r.created_at).toISOString(),
      })) };
    });
  }

  async function save(access, data) {
    const input = exact(data, ["clientId", "query"]);
    check(uuidOk(input.clientId) && queryOk(input.query));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      await optedIn(db, p.accountId);
      const prior = await one(db,
        `SELECT * FROM orbit_memory_searches
         WHERE account_id=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.query_hash === hashOf(input.query),
          "id_conflict");
        return savedShape(prior, true);
      }
      const n = await one(db,
        `SELECT count(*)::int AS n FROM orbit_memory_searches
         WHERE account_id=$1 AND state='active'`,
        [p.accountId]);
      check(n.n < SAVED_SEARCH_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_memory_searches
           (id, account_id, client_id, query, query_hash,
            state, created_at)
         VALUES($1,$2,$3,$4,$5,'active',$6) RETURNING *`,
        [randomUUID(), p.accountId, input.clientId,
          input.query, hashOf(input.query),
          new Date(nowMs())]);
      return savedShape(row, false);
    });
  }

  async function list(access, data) {
    exact(data ?? {}, []);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      await optedIn(db, p.accountId);
      const rows = (await db.query(
        `SELECT * FROM orbit_memory_searches
         WHERE account_id=$1 AND state='active'
         ORDER BY created_at DESC, id DESC LIMIT $2`,
        [p.accountId, SAVED_SEARCH_CAP])).rows;
      return { searches: rows.map((r) => savedShape(r)) };
    });
  }

  async function remove(access, data) {
    const input = exact(data, ["id"]);
    check(uuidOk(input.id));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const row = await one(db,
        `UPDATE orbit_memory_searches
         SET state='deleted', query=NULL, deleted_at=$3
         WHERE id=$1 AND account_id=$2 AND state='active'
         RETURNING id`,
        [input.id, p.accountId, new Date(nowMs())]);
      if (!row) {
        const own = await one(db,
          `SELECT id FROM orbit_memory_searches
           WHERE id=$1 AND account_id=$2`,
          [input.id, p.accountId]);
        check(own, "unavailable");
        return { id: input.id, deleted: false };
      }
      return { id: input.id, deleted: true };
    });
  }

  return { search, save, list, remove };
}
