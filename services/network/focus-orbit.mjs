// B47-B F47 Focus Orbit: own-account server-timed focus
// session, behind flag f47_focus_orbit (default OFF in every
// mode incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-refused
// in config.mjs). Contract b6-c-contracts section 1. 0/56
// promoted.
//
// v1 is own-only: no label/title/note field (nothing to leak,
// nothing to moderate), no friend-visible "in focus" state
// (a later separately-consented increment), no app-usage
// sensing, no scores/streaks. The server clock is truth: a
// client clock change cannot extend a session past its server
// end or mint a second daily slot. Daily limits are
// server-counted at start per Asia/Dhaka day (a session
// crossing midnight counts to its start day): <=6 sessions
// and <=480 focus-minutes; breach is rate_limited with no
// partial session. Rows retained <=90 days (cleanup.mjs focus
// section), counted in privacy previews.
//
// Notification honouring: quietInfo() below is the internal
// dispatch seam sessions.mjs composes into quietCheck (focus
// OR quiet OR mute suppresses; suppression does not burn
// dedup keys and senders are never told focus was the reason).
// It is wired only under the exact-true f47FocusOrbit option;
// lab dispatch is synthetic, never an OS/push claim, and
// safety-critical account/security notices are not routed
// through this seam. Session metadata is server-readable
// plaintext until P01 + P06.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { parseIsoInstantMs } from "./time.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) { if (e?.code) throw e; check(false); }
};
export const FOCUS_DAILY_LIMIT = Object.freeze(
  { sessions: 6, minutes: 480 });
const STALE_MS = 15 * 60000;
const FUTURE_MS = 5 * 60000;
// Asia/Dhaka is UTC+6 with no DST: Dhaka midnight in epoch ms
// (home-circle dhakaDayStartMs parity).
function dhakaDayStartMs(now) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit",
    day: "2-digit" }).formatToParts(new Date(now));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return Date.UTC(get("year"), get("month") - 1, get("day")) -
    6 * 3600_000;
}
// B48-A BA48-3: a future-started row (server clock stepped
// back after the write) is not active yet -- started_at must
// be <= now + 60 s skew (home-circle BA47-4 parity) wherever
// active/quiet is decided, or it suppresses notifications
// for a session that has not begun.
const START_SKEW_MS = 60000;
const pub = (row, now) => ({
  id: row.id, minutes: row.minutes,
  startedAt: new Date(row.started_at).toISOString(),
  endsAt: new Date(row.ends_at).toISOString(),
  endedAt: row.ended_at
    ? new Date(row.ended_at).toISOString() : null,
  active: !row.ended_at &&
    +new Date(row.started_at) <= now + START_SKEW_MS &&
    +new Date(row.ends_at) > now,
});

export function focusOrbitService(database, resolve, clock = Date.now) {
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
    // B48-A BA48-4: an absurd finite clock must fail closed
    // unavailable, not reach Date/pg/Intl as Invalid Date.
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15,
      "unavailable");
    return now;
  };
  // Lock order: resolve -> 120 (namespace 246187120, new; no
  // other path takes it) serializes one account's focus
  // mutations so one-active and the daily limits are exact
  // under concurrent devices.
  const lock = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187120, hashtext($1))",
    [accountId]);

  // {clientId, minutes, clientAt?} -> {session, duplicate}.
  // Same-clientId replay returns the original session (even
  // after it ended; never resurrects it); same clientId with
  // different minutes is id_conflict; a second start while one
  // is active is id_conflict. A queued start whose clientAt
  // is >15 min old at receipt is refused id_conflict rather
  // than back-dated (visible failure, never silent shift);
  // the replay check runs first so a lost-response retry of
  // an already-created session still returns it.
  async function start(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).every((k) =>
        ["clientId", "minutes", "clientAt"].includes(k)));
      return { clientId: data.clientId, minutes: data.minutes,
        clientAt: data.clientAt ?? null };
    });
    check(uuid(input.clientId));
    check(Number.isInteger(input.minutes) &&
      input.minutes >= 5 && input.minutes <= 240);
    let clientMs = null;
    if (input.clientAt !== null) {
      clientMs = parseIsoInstantMs(input.clientAt);
      check(clientMs !== null);
    }
    return transact(async (db) => {
      const principal = await resolve(db, access);
      await lock(db, principal.accountId);
      // B48-A BA48-2: server time is captured at processing
      // (after resolve + lock), never at receipt -- a receipt
      // stamp back-dated sessions under auth/lock delay,
      // shortened them, miscounted the Dhaka day at midnight
      // and let a queued start pass the stale check at receipt
      // while being >15 min old at creation.
      const now = nowMs();
      if (clientMs !== null)
        check(clientMs <= now + FUTURE_MS);
      const replay = await one(db,
        `SELECT * FROM orbit_focus_sessions
         WHERE account_id=$1 AND client_id=$2`,
        [principal.accountId, input.clientId]);
      if (replay) {
        check(replay.minutes === input.minutes, "id_conflict");
        return { session: pub(replay, now), duplicate: true };
      }
      if (clientMs !== null)
        check(now - clientMs <= STALE_MS, "id_conflict");
      const active = await one(db,
        `SELECT id FROM orbit_focus_sessions
         WHERE account_id=$1 AND ended_at IS NULL AND ends_at>$2
           AND started_at<=$3`,
        [principal.accountId, new Date(now),
          new Date(now + START_SKEW_MS)]);
      check(!active, "id_conflict");
      const dayStart = dhakaDayStartMs(now);
      const today = await one(db,
        `SELECT count(*)::int AS n,
                COALESCE(sum(minutes),0)::int AS mins
         FROM orbit_focus_sessions
         WHERE account_id=$1 AND started_at>=$2 AND started_at<$3`,
        [principal.accountId, new Date(dayStart),
          new Date(dayStart + 86400_000)]);
      check(today.n < FOCUS_DAILY_LIMIT.sessions &&
        today.mins + input.minutes <= FOCUS_DAILY_LIMIT.minutes,
        "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_focus_sessions
           (id, account_id, client_id, minutes, started_at, ends_at)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [randomUUID(), principal.accountId, input.clientId,
          input.minutes, new Date(now),
          new Date(now + input.minutes * 60000)]);
      return { session: pub(row, now), duplicate: false };
    });
  }

  // {session} own only; another account's (or unknown) session
  // collapses to unavailable. Idempotent: ending an ended
  // session returns it unchanged; ending an expired one stamps
  // endedAt at its planned end, never past it.
  async function end(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).length === 1 &&
        Object.hasOwn(data, "session"));
      return { session: data.session };
    });
    check(uuid(input.session));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      await lock(db, principal.accountId);
      // B48-A BA48-5: stamp at processing time, not receipt,
      // so an end processed after natural expiry still stamps
      // the planned end.
      const now = nowMs();
      const row = await one(db,
        `SELECT * FROM orbit_focus_sessions
         WHERE id=$1 AND account_id=$2 FOR UPDATE`,
        [input.session, principal.accountId]);
      check(row, "unavailable");
      if (row.ended_at) return pub(row, now);
      // B48-A BA48-3: never stamp endedAt before startedAt
      // (future-started row / clock stepped back).
      const endedAt = new Date(Math.max(
        +new Date(row.started_at),
        Math.min(now, +new Date(row.ends_at))));
      const updated = await one(db,
        `UPDATE orbit_focus_sessions SET ended_at=$2
         WHERE id=$1 RETURNING *`,
        [row.id, endedAt]);
      return pub(updated, now);
    });
  }

  // Own state only: {active, session, endsAt, todayCount,
  // todayMinutes, dailyLimit}. session is the active session
  // id (null when inactive) so a second device can end it;
  // today counters are the Dhaka-day server counts.
  async function state(access) {
    return transact(async (db) => {
      const principal = await resolve(db, access);
      // Same lock as mutations so active + counters are one
      // consistent read, and B48-A BA48-6: now is processing
      // time, so a session expiring during resolve/lock wait
      // does not come back active with a past endsAt.
      await lock(db, principal.accountId);
      const now = nowMs();
      const active = await one(db,
        `SELECT * FROM orbit_focus_sessions
         WHERE account_id=$1 AND ended_at IS NULL AND ends_at>$2
           AND started_at<=$3
         ORDER BY started_at DESC LIMIT 1`,
        [principal.accountId, new Date(now),
          new Date(now + START_SKEW_MS)]);
      const dayStart = dhakaDayStartMs(now);
      const today = await one(db,
        `SELECT count(*)::int AS n,
                COALESCE(sum(minutes),0)::int AS mins
         FROM orbit_focus_sessions
         WHERE account_id=$1 AND started_at>=$2 AND started_at<$3`,
        [principal.accountId, new Date(dayStart),
          new Date(dayStart + 86400_000)]);
      return {
        active: !!active,
        session: active?.id ?? null,
        endsAt: active
          ? new Date(active.ends_at).toISOString() : null,
        todayCount: today.n, todayMinutes: today.mins,
        dailyLimit: { ...FOCUS_DAILY_LIMIT },
      };
    });
  }

  // Internal dispatch seam (availability quietInfo parity):
  // is this account in focus right now, and until when? No
  // auth -- internal callers only, never an RPC op; a
  // malformed account id or broken clock fails closed quiet.
  async function quietInfo(accountId, now) {
    // B65-A BA65-2b: the default parameter invoked a
    // shapeless/throwing clock raw into dispatch before
    // the fail-closed check below could run.
    if (now === undefined) {
      try { now = clock(); } catch { now = NaN; }
    }
    // B48-A BA48-4: absurd finite clocks fail closed quiet
    // like non-finite ones, instead of throwing Invalid Date
    // into dispatch.
    if (!uuid(accountId) || !Number.isFinite(now) ||
        Math.abs(now) > 8.64e15)
      return { quiet: true, until: null };
    // B64-B: shapeless/unreadable tx wiring likewise
    // stays fail-closed quiet (durable-availability
    // parity), never a raw throw into dispatch; this
    // internal seam needs no resolve, so it uses the
    // pinned tx directly, not transact's sign_in gate.
    if (pinnedTx === null)
      return { quiet: true, until: null };
    const row = await pinnedTx((db) => one(db,
      `SELECT ends_at FROM orbit_focus_sessions
       WHERE account_id=$1 AND ended_at IS NULL AND ends_at>$2
         AND started_at<=$3
       ORDER BY ends_at DESC LIMIT 1`,
      [accountId, new Date(now),
        new Date(now + START_SKEW_MS)]));
    return row
      ? { quiet: true, until: +new Date(row.ends_at) }
      : { quiet: false, until: null };
  }

  return { start, end, state, quietInfo };
}
