// B53-B F18 Secret Mutual Wishes: private wish toward a
// friend, revealed only on mutual same-kind match, behind
// flag f18_mutual_wishes (default OFF in every mode incl.
// lab, staging synthetic-ack opt-in only, production/
// unknown forced off in flags.mjs + startup-refused in
// config.mjs). Queue pri 18. 0/56 promoted.
//
// Each side privately picks one catalogue kind (meet/
// call/play/talk/help/celebrate; no free text) toward a
// friend. Neither side learns anything about the other's
// wish -- not existence, not kind -- unless BOTH active
// wishes match, when both see the matched kind. Mismatch
// and absence return the identical shape/values. To stop
// catalogue probing (cycle kinds until reveal), a wish
// is locked for 7 days from set: changing is refused,
// and clearing does not unlock -- the next set toward
// the same peer waits out the 7-day cooldown. Residual:
// one guess per 7 days per peer is inherent to mutual
// reveal over a small catalogue; clients must not claim
// stronger secrecy. The server stores wishes as readable
// PLAINTEXT (not secret from the server, no crypto claim)
// until P01 + P02 + a reviewed private-matching design.
// Wishes expire after 30 days; clear is immediate and
// ends any reveal for both sides.
import { randomUUID } from "node:crypto";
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
export const WISH_KINDS = Object.freeze(
  ["meet", "call", "play", "talk", "help", "celebrate"]);
export const WISH_LOCK_MS = 7 * 86400_000;
export const WISH_TTL_MS = 30 * 86400_000;

export function mutualWishesService(database, resolve,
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
      new Date(now + WISH_TTL_MS).getUTCFullYear() <= 9999,
      "unavailable");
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
  // Lock order: resolve -> 131 keyed by the unordered
  // pair (namespace 246187131, new; 130 ghost), so both
  // sides' set/clear/state serialize on the same lock.
  const lock = (db, a, b) => db.query(
    "SELECT pg_advisory_xact_lock(246187131, hashtext($1))",
    [a < b ? `${a}:${b}` : `${b}:${a}`]);

  async function friendOk(db, me, peer) {
    const [lo, hi] = me < peer ? [me, peer] : [peer, me];
    const ok = await one(db,
      `SELECT 1 FROM orbit_friends WHERE a=$1 AND b=$2
       AND NOT EXISTS (SELECT 1 FROM orbit_blocks
         WHERE (actor=$3 AND target=$4)
            OR (actor=$4 AND target=$3))`,
      [lo, hi, me, peer]);
    check(ok, "unavailable");
  }
  const active = (row, now) => row && row.state === "active" &&
    +new Date(row.expires_at) > now ? row : null;
  async function shape(db, me, peer, now, duplicate) {
    const mine = active(await one(db,
      `SELECT wish, state, expires_at FROM orbit_mutual_wishes
       WHERE account_id=$1 AND peer_id=$2`, [me, peer]), now);
    const theirs = active(await one(db,
      `SELECT wish, state, expires_at FROM orbit_mutual_wishes
       WHERE account_id=$1 AND peer_id=$2`, [peer, me]), now);
    const revealed = !!(mine && theirs &&
      mine.wish === theirs.wish);
    return { to: peer, myWish: mine ? mine.wish : null,
      revealed, wish: revealed ? mine.wish : null,
      ...(duplicate === undefined ? {} : { duplicate }) };
  }

  async function set(access, data) {
    const input = exact(data, ["to", "wish", "clientId"]);
    check(uuidOk(input.to) && uuidOk(input.clientId) &&
      WISH_KINDS.includes(input.wish));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      check(input.to !== principal.accountId);
      await lock(db, principal.accountId, input.to);
      await friendOk(db, principal.accountId, input.to);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_mutual_wishes
         WHERE account_id=$1 AND peer_id=$2 FOR UPDATE`,
        [principal.accountId, input.to]);
      if (prior && prior.client_id === input.clientId &&
          active(prior, now)) {
        check(prior.wish === input.wish, "id_conflict");
        return shape(db, principal.accountId, input.to, now,
          true);
      }
      // Locked/cooldown: an active wish cannot change, and
      // a cleared wish cannot be replaced until 7 days
      // after it was set (probing guard).
      if (prior && +new Date(prior.cooldown_until) > now)
        check(false, "id_conflict");
      await db.query(
        `INSERT INTO orbit_mutual_wishes
           (id, account_id, peer_id, wish, client_id, state,
            created_at, cooldown_until, expires_at)
         VALUES($1,$2,$3,$4,$5,'active',$6,$7,$8)
         ON CONFLICT(account_id, peer_id) DO UPDATE
           SET wish=EXCLUDED.wish,
               client_id=EXCLUDED.client_id, state='active',
               created_at=EXCLUDED.created_at,
               cooldown_until=EXCLUDED.cooldown_until,
               expires_at=EXCLUDED.expires_at`,
        [randomUUID(), principal.accountId, input.to,
          input.wish, input.clientId, new Date(now),
          new Date(now + WISH_LOCK_MS),
          new Date(now + WISH_TTL_MS)]);
      return shape(db, principal.accountId, input.to, now,
        false);
    });
  }

  async function state(access, data) {
    const input = exact(data, ["to"]);
    check(uuidOk(input.to));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      check(input.to !== principal.accountId);
      await lock(db, principal.accountId, input.to);
      await friendOk(db, principal.accountId, input.to);
      return shape(db, principal.accountId, input.to,
        nowMs());
    });
  }

  async function clear(access, data) {
    const input = exact(data, ["to"]);
    check(uuidOk(input.to));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      check(input.to !== principal.accountId);
      await lock(db, principal.accountId, input.to);
      // B54-A BA54-2: clear is an exit, not a social op --
      // no friendOk. Blocking deletes the friendship, so
      // requiring it stranded the wish and a later
      // unblock/re-friend resurrected the reveal the user
      // tried to end. Cooldown tombstone is untouched.
      const now = nowMs();
      const row = await one(db,
        `UPDATE orbit_mutual_wishes SET state='cleared'
         WHERE account_id=$1 AND peer_id=$2
           AND state='active' AND expires_at>$3
         RETURNING id`,
        [principal.accountId, input.to, new Date(now)]);
      return { to: input.to, cleared: !!row };
    });
  }

  return { set, state, clear };
}
