// B47-B F51 Sky Clock: coarse-zone + manual-override
// preference sync, behind flag f51_sky_clock (default OFF in
// every mode incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-refused
// in config.mjs). Contract b6-c-contracts section 2 (build
// order first). 0/56 promoted.
//
// Sunset calculation is the client's (Muse 2 pins the named
// algorithm + Dhaka test vectors + tolerance); the server
// never computes, stores or "corrects" a sunset time, and no
// GPS/coordinate/precise-location field exists in any shape --
// zone is a closed division-level label chosen by the user,
// default the generic "Asia/Dhaka". Manual override
// (overrideMinutes, null = computed) always wins over the
// computed value, including across a zone change, until the
// user explicitly clears it to null; the server stores both
// fields verbatim so that rule is the client's render rule
// over synced state. Own-account only, no friend visibility
// (sky state is not presence). One row per account overwritten
// in place: no history of past overrides is retained.
// Sunset-anchored reminders are a later increment, not wired.
//
// Monotonic clientAt guard (availability parity, house ISO
// grammar): a stale replay is id_conflict, >5 min future is
// invalid_request, same clientAt + same value is an idempotent
// replay returning the stored version, same clientAt +
// different value is id_conflict. B48-A BA48-1: a stored
// clientAt inside the +5 min future skew must not poison
// the guard -- verbatim comparison id_conflicted every
// correct-clock set for up to 5 minutes. While the stored
// stamp is still future, the stale threshold is discounted
// by the skew window (stored - 5 min, i.e. no later than
// its receipt time), so a later correct-clock set wins;
// exact same-clientAt replay/conflict rules are unchanged.
// Zone/offset/clientAt are server-readable plaintext metadata
// until P01 + P06.
import { NetworkFailure } from "./delivery.mjs";
import { parseIsoInstantMs } from "./time.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) { if (e?.code) throw e; check(false); }
};
export const SKY_ZONES = Object.freeze(["Asia/Dhaka", "dhaka",
  "chattogram", "khulna", "rajshahi", "barishal", "sylhet",
  "rangpur", "mymensingh"]);
const FUTURE_MS = 5 * 60000;
const pub = (row) => row
  ? { zone: row.zone, overrideMinutes: row.override_minutes,
      version: row.version,
      clientAt: new Date(row.client_at).toISOString() }
  : { zone: "Asia/Dhaka", overrideMinutes: null, version: 0,
      clientAt: null };

export function skyClockService(database, resolve, clock = Date.now) {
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
    // B65-A BA65-2: shapeless/throwing clock wiring
    // crashed raw; broken clock is NaN -> unavailable
    // (parity with the other B64-B services).
    let now;
    try { now = clock(); } catch { now = NaN; }
    // B48-A BA48-4 parity: an absurd finite clock must fail
    // closed unavailable, not reach Date/pg as Invalid Date.
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15,
      "unavailable");
    return now;
  };

  // {zone, overrideMinutes, clientAt} exact; overrideMinutes
  // null (computed) or integer -120..+120. Returns the stored
  // pref {zone, overrideMinutes, version, clientAt}.
  async function set(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).length === 3 &&
        ["zone", "overrideMinutes", "clientAt"]
          .every((k) => Object.hasOwn(data, k)));
      return { zone: data.zone,
        overrideMinutes: data.overrideMinutes,
        clientAt: data.clientAt };
    });
    check(SKY_ZONES.includes(input.zone));
    check(input.overrideMinutes === null ||
      (Number.isInteger(input.overrideMinutes) &&
        input.overrideMinutes >= -120 &&
        input.overrideMinutes <= 120));
    const clientMs = parseIsoInstantMs(input.clientAt);
    check(clientMs !== null);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      // Serialize this account's pref mutations (namespace
      // 246187119, new; lock order resolve -> 119, no other
      // path takes 119) so first-row insert, the monotonic
      // guard and version are exact under concurrent devices.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187119, hashtext($1))",
        [principal.accountId]);
      // B48-A BA48-1/2 parity: judge futurity at processing
      // time (after resolve + lock), not receipt.
      const now = nowMs();
      check(clientMs <= now + FUTURE_MS);
      const existing = await one(db,
        `SELECT zone, override_minutes, version, client_at
         FROM orbit_sky_prefs WHERE account_id=$1 FOR UPDATE`,
        [principal.accountId]);
      if (existing) {
        const storedMs = +new Date(existing.client_at);
        if (clientMs === storedMs &&
            input.zone === existing.zone &&
            input.overrideMinutes === existing.override_minutes)
          return pub(existing); // idempotent replay, no bump
        // BA48-1: discount a still-future stored stamp by
        // the skew window so it cannot brick later sets.
        const threshold = storedMs > now
          ? storedMs - FUTURE_MS : storedMs;
        check(clientMs > threshold, "id_conflict");
      }
      const row = existing
        ? await one(db,
          `UPDATE orbit_sky_prefs
           SET zone=$2, override_minutes=$3, version=version+1,
               client_at=$4, updated_at=clock_timestamp()
           WHERE account_id=$1
           RETURNING zone, override_minutes, version, client_at`,
          [principal.accountId, input.zone, input.overrideMinutes,
            new Date(clientMs)])
        : await one(db,
          `INSERT INTO orbit_sky_prefs
             (account_id, zone, override_minutes, version, client_at)
           VALUES($1,$2,$3,1,$4)
           RETURNING zone, override_minutes, version, client_at`,
          [principal.accountId, input.zone, input.overrideMinutes,
            new Date(clientMs)]);
      return pub(row);
    });
  }

  // Own pref only; no row = the generic default, version 0.
  async function get(access) {
    return transact(async (db) => {
      const principal = await resolve(db, access);
      return pub(await one(db,
        `SELECT zone, override_minutes, version, client_at
         FROM orbit_sky_prefs WHERE account_id=$1`,
        [principal.accountId]));
    });
  }

  return { set, get };
}
