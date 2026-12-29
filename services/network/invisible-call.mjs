// B52-B F02 Invisible Call: durable own-account preference
// behind flag f02_invisible_call (default OFF in every mode
// incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-
// refused in config.mjs). Queue pri 13. 0/56 promoted.
//
// invisible=true hides the account's online/typing presence
// from OTHER room members while it is in a live call
// (presence.mjs roomState consults this table + the call
// service's inCall, regardless of flag, so a flag flip
// mid-call never exposes someone who opted to hide; idle
// presence is unaffected). The call peer still knows via
// the call itself: this never hides caller identity from
// the callee, never suppresses decline/leave, and nothing
// is recorded. joinMuted (default true) is the client's
// join-muted default -- no surprise mic; the server has no
// media path to enforce it on yet (P05 gate).
// Own-account only, one row overwritten in place, monotonic
// clientAt guard with future-skew discount (sky-clock /
// BA48-1 parity). Pref is server-readable plaintext
// metadata until P01 + P05.
import { NetworkFailure } from "./delivery.mjs";
import { parseIsoInstantMs } from "./time.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
// Snapshot-once: a getter that flips/throws must not choose
// the stored value or the error code (BA51-2 parity: only a
// genuine NetworkFailure propagates).
const snap = (read) => {
  try { return read(); }
  catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
const FUTURE_MS = 5 * 60000;
const pub = (row) => row
  ? { invisible: row.invisible, joinMuted: row.join_muted,
      version: row.version,
      clientAt: new Date(row.client_at).toISOString() }
  : { invisible: false, joinMuted: true, version: 0,
      clientAt: null };

export function invisibleCallService(database, resolve,
  clock = Date.now) {
  // B55-C: database.transaction was re-read per op, so
  // swapping it after wiring retargeted set/get (verified
  // EVIL; sessions passes a frozen facade, direct
  // construction must pin too -- calls parity), and
  // shapeless wiring crashed raw. Pin transaction
  // (intrinsic bind) + resolve; shapeless refuses pinned.
  let pinnedTx = null;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    // B53-A BA53-4: |now| <= 8.64e15 alone (pre-BA52-1
    // bound) accepted a Date-maximum clock. Blind-typing
    // parity: only YYYY-range instants are usable.
    check(Number.isSafeInteger(now) &&
      Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now).getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  // B53-A BA53-6: snapshot the principal once (blind
  // parity): a flipping accountId/deviceId getter must
  // not lock/check one account and write another.
  const uuidOk = (v) => typeof v === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
  const resolveSnap = async (db, access) => {
    const raw = await resolveFn(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };

  // {invisible, joinMuted, clientAt} exact, both booleans.
  async function set(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" &&
        !Array.isArray(data));
      check(Object.keys(data).length === 3 &&
        ["invisible", "joinMuted", "clientAt"]
          .every((k) => Object.hasOwn(data, k)));
      return { invisible: data.invisible,
        joinMuted: data.joinMuted, clientAt: data.clientAt };
    });
    check(typeof input.invisible === "boolean" &&
      typeof input.joinMuted === "boolean");
    const clientMs = parseIsoInstantMs(input.clientAt);
    check(clientMs !== null);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      // Serialize this account's pref mutations (namespace
      // 246187126, new; lock order resolve -> 126 only).
      await db.query(
        "SELECT pg_advisory_xact_lock(246187126, hashtext($1))",
        [principal.accountId]);
      const now = nowMs();
      check(clientMs <= now + FUTURE_MS);
      const existing = await one(db,
        `SELECT invisible, join_muted, version, client_at
         FROM orbit_invisible_call_prefs
         WHERE account_id=$1 FOR UPDATE`,
        [principal.accountId]);
      if (existing) {
        const storedMs = +new Date(existing.client_at);
        if (clientMs === storedMs &&
            input.invisible === existing.invisible &&
            input.joinMuted === existing.join_muted)
          return pub(existing); // idempotent replay
        const threshold = storedMs > now
          ? storedMs - FUTURE_MS : storedMs;
        check(clientMs > threshold, "id_conflict");
      }
      const row = existing
        ? await one(db,
          `UPDATE orbit_invisible_call_prefs
           SET invisible=$2, join_muted=$3,
               version=version+1, client_at=$4,
               updated_at=clock_timestamp()
           WHERE account_id=$1
           RETURNING invisible, join_muted, version, client_at`,
          [principal.accountId, input.invisible,
            input.joinMuted, new Date(clientMs)])
        : await one(db,
          `INSERT INTO orbit_invisible_call_prefs
             (account_id, invisible, join_muted, version,
              client_at)
           VALUES($1,$2,$3,1,$4)
           RETURNING invisible, join_muted, version, client_at`,
          [principal.accountId, input.invisible,
            input.joinMuted, new Date(clientMs)]);
      return pub(row);
    });
  }

  async function get(access) {
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      return pub(await one(db,
        `SELECT invisible, join_muted, version, client_at
         FROM orbit_invisible_call_prefs WHERE account_id=$1`,
        [principal.accountId]));
    });
  }

  return { set, get };
}
