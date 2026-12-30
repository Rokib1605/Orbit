// B48-B F55 Pulse: opt-in once-per-Asia/Dhaka-day self-declared
// tap, behind flag f55_pulse (default OFF in every mode incl.
// lab, staging synthetic-ack opt-in only, production/unknown
// forced off in flags.mjs + startup-refused in config.mjs).
// Contract b6-c-contracts section 3. 0/56 promoted.
//
// v1 is pinned minimal: closed kind enum, no free text, no
// emoji payload, no numeric score, no streaks, no count of who
// did not pulse, no "last pulsed" timestamps beyond today, and
// no biometrics/honesty/mood/health inference -- a pulse is a
// tap the user chose, never a sensed or derived state. Sending
// requires explicit opt-in (default off); revoke is instant and
// retroactive for receivers (today's pulse disappears from
// their next fetch; the sender's own view still shows it).
// A receiver sees a pulse only while friendship is current,
// neither side blocks the other, the sender is still opted in,
// and the receiver is opted in too (pinned reading: opt-in is
// participation, so received pulses are not served to accounts
// that never joined). Non-friend/blocked/opted-out collapse to
// absence, never an error oracle. There is no history API:
// receivers get today only. Rows retained 30 days (cleanup.mjs
// pulse section), counted in privacy previews. Who/when/kind
// is server-readable plaintext metadata until P01 + P03 + P06.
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
  // B51-A BA51-2: only this service's own NetworkFailure
  // propagates; a getter throwing a fake {code} must not
  // choose the caller's error code.
  catch (e) { if (e instanceof NetworkFailure) throw e; check(false); }
};
// Closed, non-health, non-mood-inference enum (contract pin;
// final BN+EN wording is a copy decision, the enum is closed).
export const PULSE_KINDS = Object.freeze(
  ["here", "thinking_of_you", "busy_today"]);
const FUTURE_MS = 5 * 60000;
// Asia/Dhaka calendar date (YYYY-MM-DD) of an epoch-ms instant;
// the server clock is truth, a client clock cannot mint
// tomorrow's slot.
function dhakaDate(ms) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit",
    day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function pulseService(database, resolve, clock = Date.now) {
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
    // B49-A BA49-2: a throwing/absurd clock (or one outside
    // the YYYY-MM-DD Dhaka range the wire/pg date shape pins)
    // fails closed unavailable, never a raw Intl RangeError
    // or a non-canonical date string reaching ::date.
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      /^\d{4}-\d{2}-\d{2}$/.test(dhakaDate(now)), "unavailable");
    return now;
  };
  // B49-A BA49-3: snapshot the principal once -- a flipping
  // accountId getter must not lock one account and then
  // read/write another's opt-in/pulse rows; a shapeless
  // principal is sign_in, never a raw pg error.
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId;
    try { accountId = raw?.accountId; } catch { accountId = null; }
    check(uuid(accountId), "sign_in");
    return { accountId };
  };
  // Lock order: resolve -> 121 (namespace 246187121, new; no
  // other path takes it) serializes one account's opt-in/send
  // mutations so one-per-day and revoke-vs-send are exact
  // under concurrent devices.
  const lock = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187121, hashtext($1))",
    [accountId]);

  // {on} -> {optedIn}. Desired-state: setting the current
  // state again returns it unchanged.
  async function optInSet(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).length === 1 &&
        Object.hasOwn(data, "on"));
      return { on: data.on };
    });
    check(typeof input.on === "boolean");
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      await lock(db, principal.accountId);
      // B49-A BA49-1: processing time, not receipt (focus
      // BA48-2 parity) -- auth/lock delay must not back-date
      // the opt-in stamp or the pulse day at Dhaka midnight.
      const now = nowMs();
      const row = await one(db,
        `INSERT INTO orbit_pulse_optins(account_id, opted_in, updated_at)
         VALUES($1,$2,$3)
         ON CONFLICT(account_id) DO UPDATE
           SET opted_in=EXCLUDED.opted_in,
               updated_at=EXCLUDED.updated_at
         RETURNING opted_in`,
        [principal.accountId, input.on, new Date(now)]);
      return { optedIn: row.opted_in };
    });
  }

  // {clientId, kind, clientAt?} -> {date, kind, clientId,
  // duplicate}. Same-clientId replay returns the original
  // (even after revoke or Dhaka midnight; never re-counts,
  // never back-dates, never re-notifies -- there is no push
  // in v1); same clientId with a different kind is
  // id_conflict. Opt-in off is unavailable. A queued send
  // whose clientAt falls on an earlier Dhaka date than the
  // server's today is refused id_conflict visibly, never
  // silently counted as today's (clientAt is the pinned
  // optional field that makes that contract rule decidable,
  // focus_start parity); >5 min future clientAt is
  // invalid_request. A second distinct send the same Dhaka
  // day is rate_limited.
  async function send(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).every((k) =>
        ["clientId", "kind", "clientAt"].includes(k)));
      return { clientId: data.clientId, kind: data.kind,
        clientAt: data.clientAt ?? null };
    });
    check(uuid(input.clientId));
    check(PULSE_KINDS.includes(input.kind));
    let clientMs = null;
    if (input.clientAt !== null) {
      clientMs = parseIsoInstantMs(input.clientAt);
      check(clientMs !== null);
    }
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      await lock(db, principal.accountId);
      const now = nowMs();
      if (clientMs !== null) check(clientMs <= now + FUTURE_MS);
      const today = dhakaDate(now);
      const replay = await one(db,
        `SELECT kind, pulse_date::text AS date
         FROM orbit_pulses
         WHERE account_id=$1 AND client_id=$2`,
        [principal.accountId, input.clientId]);
      if (replay) {
        check(replay.kind === input.kind, "id_conflict");
        return { date: replay.date, kind: replay.kind,
          clientId: input.clientId, duplicate: true };
      }
      const optin = await one(db,
        `SELECT opted_in FROM orbit_pulse_optins
         WHERE account_id=$1`, [principal.accountId]);
      check(optin?.opted_in === true, "unavailable");
      if (clientMs !== null)
        check(dhakaDate(clientMs) === today, "id_conflict");
      const existing = await one(db,
        `SELECT id FROM orbit_pulses
         WHERE account_id=$1 AND pulse_date=$2::date`,
        [principal.accountId, today]);
      check(!existing, "rate_limited");
      await db.query(
        `INSERT INTO orbit_pulses
           (id, account_id, client_id, kind, pulse_date, created_at)
         VALUES($1,$2,$3,$4,$5::date,$6)`,
        [randomUUID(), principal.accountId, input.clientId,
          input.kind, today, new Date(now)]);
      return { date: today, kind: input.kind,
        clientId: input.clientId, duplicate: false };
    });
  }

  // Own pulse + received pulses from opted-in friends only:
  // {date, optedIn, own:{kind,clientId}|null,
  //  received:[{from,kind}]}. No timestamps, no counts of who
  // did not pulse, deterministic order by sender id (never
  // send-time order). Today only; there is no history API.
  async function today(access) {
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      // Same lock as mutations: own opt-in/send/revoke and
      // this read are one consistent view, dated at
      // processing (BA49-1), never a stale receipt-day page.
      await lock(db, principal.accountId);
      const date = dhakaDate(nowMs());
      const optin = await one(db,
        `SELECT opted_in FROM orbit_pulse_optins
         WHERE account_id=$1`, [principal.accountId]);
      const optedIn = optin?.opted_in === true;
      const own = await one(db,
        `SELECT kind, client_id AS "clientId" FROM orbit_pulses
         WHERE account_id=$1 AND pulse_date=$2::date`,
        [principal.accountId, date]);
      const received = optedIn ? (await db.query(
        `SELECT p.account_id AS "from", p.kind
         FROM orbit_pulses p
         JOIN orbit_pulse_optins o
           ON o.account_id=p.account_id AND o.opted_in
         JOIN orbit_friends fr
           ON (fr.a=$1 AND fr.b=p.account_id)
           OR (fr.b=$1 AND fr.a=p.account_id)
         WHERE p.pulse_date=$2::date
           AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
             WHERE (bl.actor=$1 AND bl.target=p.account_id)
                OR (bl.target=$1 AND bl.actor=p.account_id))
         ORDER BY p.account_id`,
        [principal.accountId, date])).rows : [];
      return { date, optedIn,
        own: own ? { kind: own.kind, clientId: own.clientId }
          : null,
        received };
    });
  }

  return { optInSet, send, today };
}
