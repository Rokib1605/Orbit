// B38-B IQ-06/F09: durable Social Battery availability.
//
// Opt-in only: sessions.mjs constructs this path solely when the
// entrypoint passes durableAvailability exact-true (server.mjs:
// enabled("f09_durable_availability") && enabled("b05"); flag
// default OFF in every mode incl. lab, staging synthetic-ack
// only, production/unknown forced OFF + explicit ":on" startup-
// refused in config.mjs). Default remains the process-local
// prototype in availability.mjs, byte-for-byte in behaviour.
//
// Semantics mirror the process-local service exactly (same
// validation, clientAt replay guard, expiry materialization,
// future-dated-entry refusal, quiet masking, block filtering,
// logout tombstone, 24 h tombstone horizon), with entry +
// tombstone + monotonic version persisted atomically per account
// in orbit_availability (migration 033) so status, quiet
// suppression and replay protection survive restart and are
// visible to every instance sharing the database. Status is
// server-readable plaintext metadata (label preview/synthetic;
// never E2EE, no public scores, no pressure semantics).
// quietInfo/sweep/disconnect/versionOf are async on this path;
// every caller awaits (workers stage, notifications quietCheck,
// reminders validate, sessions logout/revoke/logout_all).
import { NetworkFailure } from "./delivery.mjs";
import { inQuietHours, quietWindowEndsAt } from "./availability.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const STATUSES = ["available", "busy", "quiet", "away"];
const TOMBSTONE_MS = 24 * 3600_000;
const CLIENT_AT_FUTURE_MS = 5 * 60_000;
const CLIENT_AT_PAST_MS = 30 * 86400_000;
const MAX_TTL_MS = 24 * 3600_000;
const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];

export function durableAvailabilityService(database, resolve,
  clock = Date.now) {
  // B54-C: database.transaction/resolve/clock were re-read /
  // invoked raw per op (swap retargeted quiet-suppression
  // writes, throwing clock crashed set raw -- both verified).
  // Pin exactly once; broken clock is NaN (every consumer
  // already fails closed), shapeless wiring is `unavailable`
  // (quietInfo stays fail-closed quiet), principal snapshotted
  // once (a flipping accountId getter locked/wrote different
  // accounts).
  let transact = null;
  try {
    // B63-C: array/function database pinned its transaction.
    const fn = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof fn === "function")
      transact = Function.prototype.bind.call(fn, database);
  } catch { transact = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const clockFn = typeof clock === "function" ? clock : null;
  clock = () => {
    if (!clockFn) return NaN;
    try { const v = clockFn(); return typeof v === "number" ? v : NaN; }
    catch { return NaN; }
  };
  const principalId = async (db, access) => {
    const principal = await resolveFn(db, access);
    let accountId;
    // B63-C: array/function principal bound identity.
    try { accountId = principal &&
      typeof principal === "object" &&
      !Array.isArray(principal)
      ? principal.accountId : null; }
    catch { accountId = null; }
    check(uuid(accountId), "sign_in");
    return accountId;
  };
  const checkClientAt = (value, now) => {
    if (value === undefined) return null;
    check(Number.isSafeInteger(value) && value > 0 &&
      value <= now + CLIENT_AT_FUTURE_MS &&
      value >= now - CLIENT_AT_PAST_MS);
    return value;
  };
  // Advisory namespace 246187112 is new (101 migrate, 102 graph,
  // 103 account-device, 104 identity, 105 thumbprint, 106 device
  // activity, 107 scheduled, 108 poll create, 110 cleanup,
  // 111 meetup create). Keyed by account; taken after resolve()
  // (session/device SHARE locks) and before the availability row
  // lock. No other path takes 112, and availability never takes
  // room/member/session row locks, so no cycle forms. Hash
  // collisions only add harmless serialization.
  const lockAccount = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187112, hashtext($1))",
    [accountId]);
  const rowOf = (db, accountId) => one(db,
    "SELECT * FROM orbit_availability WHERE account_id=$1 FOR UPDATE",
    [accountId]);
  const entryOf = (row) => row?.status ? {
    status: row.status, expiresAt: +row.expires_at,
    quietStart: row.quiet_start, quietEnd: row.quiet_end,
    clientAt: row.client_at === null ? null : Number(row.client_at),
    version: Number(row.version),
  } : null;
  const entryDead = (entry, now) =>
    !Number.isFinite(entry.expiresAt) || entry.expiresAt <= now ||
    entry.expiresAt - now > MAX_TTL_MS;
  // Expired / future-dated entry becomes a tombstone at its
  // (clamped) expiry, version bumped once, so a queued set
  // created before expiry cannot resurrect it after a restart.
  async function materialize(db, row, now) {
    const entry = entryOf(row);
    if (!entry || !entryDead(entry, now)) return { row, entry };
    const at = Math.min(
      Number.isFinite(entry.expiresAt) ? entry.expiresAt : now, now);
    const tomb = row.tombstone_at === null
      ? null : Number(row.tombstone_at);
    const next = await one(db,
      `UPDATE orbit_availability SET status=NULL, expires_at=NULL,
         quiet_start=NULL, quiet_end=NULL, client_at=NULL,
         tombstone_at=$2, version=version+1, updated_at=now()
       WHERE account_id=$1 RETURNING *`,
      [row.account_id, Math.max(tomb ?? 0, at)]);
    return { row: next, entry: null };
  }
  const liveTombstone = (row, now) => {
    if (!row || row.tombstone_at === null) return null;
    const at = Number(row.tombstone_at);
    // Stepped-clock tombstone (see availability.mjs): not a
    // replay guard; ignore it (sweep reclaims the row).
    if (!Number.isFinite(at) || at - now > CLIENT_AT_FUTURE_MS)
      return null;
    return at;
  };
  async function upsert(db, accountId, fields) {
    return one(db,
      `INSERT INTO orbit_availability(account_id,status,expires_at,
         quiet_start,quiet_end,client_at,tombstone_at,version)
       VALUES($1,$2,$3,$4,$5,$6,$7,1)
       ON CONFLICT(account_id) DO UPDATE SET status=$2,
         expires_at=$3, quiet_start=$4, quiet_end=$5, client_at=$6,
         tombstone_at=$7,
         version=orbit_availability.version+1, updated_at=now()
       RETURNING *`,
      [accountId, fields.status, fields.expiresAt, fields.quietStart,
       fields.quietEnd, fields.clientAt, fields.tombstoneAt]);
  }

  async function set(access, data) {
    // B39-A adversarial (process-local parity): snapshot once
    // before validation; the transaction re-read data.* after
    // the resolve await, so caller mutation bypassed the
    // ttl/status/quiet-window validation.
    try {
      data = data && { status: data.status,
        ttlMinutes: data.ttlMinutes, quietStart: data.quietStart,
        quietEnd: data.quietEnd, clientAt: data.clientAt };
    } catch { check(false); }
    check(data && STATUSES.includes(data.status));
    check(Number.isInteger(data.ttlMinutes) &&
      data.ttlMinutes >= 5 && data.ttlMinutes <= 24 * 60);
    for (const key of ["quietStart", "quietEnd"])
      check(data[key] === undefined ||
        (Number.isInteger(data[key]) && data[key] >= 0 &&
         data[key] < 1440));
    check((data.quietStart === undefined) ===
      (data.quietEnd === undefined));
    check(data.quietStart === undefined ||
      data.quietStart !== data.quietEnd);
    const now = clock();
    check(Number.isFinite(now), "unavailable");
    const clientAt = checkClientAt(data.clientAt, now);
    check(transact && resolveFn, "unavailable");
    return transact(async (db) => {
      const principal = { accountId: await principalId(db, access) };
      await lockAccount(db, principal.accountId);
      let row = await rowOf(db, principal.accountId);
      let entry = null;
      if (row) ({ row, entry } = await materialize(db, row, now));
      // Desired-state retry (AL3 mirror): same clientAt + same
      // status/window returns the stored entry, expiry and
      // version untouched.
      if (clientAt !== null && entry && entry.clientAt === clientAt &&
          entry.status === data.status &&
          entry.quietStart === (data.quietStart ?? null) &&
          entry.quietEnd === (data.quietEnd ?? null))
        return { status: entry.status,
          expiresAt: new Date(entry.expiresAt),
          version: entry.version };
      if (clientAt !== null) {
        const tomb = liveTombstone(row, now);
        check(tomb === null || clientAt > tomb, "id_conflict");
        check(!entry || entry.clientAt === null ||
          clientAt > entry.clientAt, "id_conflict");
      }
      const expiresAt = now + data.ttlMinutes * 60000;
      const saved = await upsert(db, principal.accountId, {
        status: data.status, expiresAt: new Date(expiresAt),
        quietStart: data.quietStart ?? null,
        quietEnd: data.quietEnd ?? null, clientAt,
        tombstoneAt: row?.tombstone_at ?? null,
      });
      return { status: data.status, expiresAt: new Date(expiresAt),
        version: Number(saved.version) };
    });
  }

  async function clear(access, data = {}) {
    let clientAtRaw;
    try {
      check(data && typeof data === "object" && !Array.isArray(data) &&
        Object.keys(data).every((k) => k === "clientAt"));
      clientAtRaw = data.clientAt;
    } catch (e) {
      if (e?.code === "invalid_request") throw e;
      check(false);
    }
    const now = clock();
    check(Number.isFinite(now), "unavailable");
    const clientAt = checkClientAt(clientAtRaw, now);
    check(transact && resolveFn, "unavailable");
    return transact(async (db) => {
      const principal = { accountId: await principalId(db, access) };
      await lockAccount(db, principal.accountId);
      let row = await rowOf(db, principal.accountId);
      let entry = null;
      if (row) ({ row, entry } = await materialize(db, row, now));
      if (clientAt !== null && entry?.clientAt != null)
        check(clientAt > entry.clientAt, "id_conflict");
      // Superseded clear replay (AJ5 mirror): no-op, tombstone
      // and version untouched.
      if (clientAt !== null && !entry) {
        const tomb = liveTombstone(row, now);
        if (tomb !== null && clientAt <= tomb)
          return { version: Number(row.version) };
      }
      // B38-C adversarial: the tombstone could regress below
      // an existing future tombstone or the cleared entry's
      // future clientAt, letting a queued replay resurrect.
      const saved = await upsert(db, principal.accountId, {
        status: null, expiresAt: null, quietStart: null,
        quietEnd: null, clientAt: null,
        tombstoneAt: Math.max(clientAt ?? now,
          row?.tombstone_at === null || !row
            ? 0 : Number(row.tombstone_at) || 0,
          entry?.clientAt ?? 0),
      });
      return { version: Number(saved.version) };
    });
  }

  // Friends-only view; expired/future-dated entries vanish;
  // quiet hours mask status; blocks either direction hide it.
  // One query: no per-friend round trips, no version/clientAt/
  // quiet-window leakage to friends.
  async function friends(access) {
    check(transact && resolveFn, "unavailable");
    return transact(async (db) => {
      const principal = { accountId: await principalId(db, access) };
      const now = clock();
      check(Number.isFinite(now), "unavailable");
      const { rows } = await db.query(
        `SELECT f.id, a.status, a.expires_at, a.quiet_start,
                a.quiet_end
         FROM (SELECT CASE WHEN a=$1 THEN b ELSE a END AS id
               FROM orbit_friends WHERE a=$1 OR b=$1) f
         JOIN orbit_availability a ON a.account_id=f.id
         WHERE a.status IS NOT NULL AND a.expires_at>$2
           AND a.expires_at<=$3
           AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
             WHERE (bl.actor=$1 AND bl.target=f.id)
                OR (bl.target=$1 AND bl.actor=f.id))
         ORDER BY f.id`,
        [principal.accountId, new Date(now),
         new Date(now + MAX_TTL_MS)]);
      return rows.map((r) => {
        const quiet = r.quiet_start !== null &&
          r.quiet_end !== null &&
          inQuietHours(now, r.quiet_start, r.quiet_end);
        return { id: r.id, status: quiet ? "quiet" : r.status,
          expiresAt: r.expires_at };
      });
    });
  }

  // Internal dispatch view (F26 reminders / notifications).
  // Fail closed: broken clock or malformed account reads quiet.
  async function quietInfo(accountId, now) {
    if (now === undefined) now = clock();
    if (!Number.isFinite(now) || !uuid(accountId) || !transact)
      return { quiet: true, until: null };
    check(transact, "unavailable");
    return transact(async (db) => {
      await lockAccount(db, accountId);
      const row = await rowOf(db, accountId);
      if (!row) return { quiet: false, until: null };
      const { entry } = await materialize(db, row, now);
      if (!entry) return { quiet: false, until: null };
      let until = null;
      if (entry.status === "quiet") until = entry.expiresAt;
      const windowEnd = quietWindowEndsAt(now, entry.quietStart,
        entry.quietEnd);
      if (windowEnd !== null)
        until = Math.max(until ?? 0,
          Math.min(windowEnd, entry.expiresAt));
      return { quiet: until !== null, until };
    });
  }

  async function sweep(now) {
    if (now === undefined) now = clock();
    if (!Number.isFinite(now)) return 0;
    check(transact, "unavailable");
    return transact(async (db) => {
      const { rows } = await db.query(
        `UPDATE orbit_availability SET status=NULL, expires_at=NULL,
           quiet_start=NULL, quiet_end=NULL, client_at=NULL,
           tombstone_at=GREATEST(COALESCE(tombstone_at,0),
             LEAST(EXTRACT(EPOCH FROM expires_at)*1000,$1)),
           version=version+1, updated_at=now()
         WHERE status IS NOT NULL
           AND (expires_at<=$2 OR expires_at>$3)
         RETURNING account_id`,
        [now, new Date(now), new Date(now + MAX_TTL_MS)]);
      // Replay guard lapses after the documented 24 h horizon;
      // stepped-clock tombstones are reclaimed too. Deleting the
      // row resets version, exactly like the local sweep.
      await db.query(
        `DELETE FROM orbit_availability WHERE status IS NULL
           AND (tombstone_at IS NULL OR tombstone_at+$1<=$2
                OR tombstone_at-$2>$3)`,
        [TOMBSTONE_MS, now, CLIENT_AT_FUTURE_MS]);
      return rows.length;
    });
  }

  return { set, clear, friends, sweep, quietInfo,
    processLocal: false, durable: true,
    versionOf: async (accountId) => {
      if (!uuid(accountId)) return 0;
      check(transact, "unavailable");
      const row = await transact((db) => one(db,
        "SELECT version FROM orbit_availability WHERE account_id=$1",
        [accountId]));
      return row ? Number(row.version) : 0;
    },
    // Account-wide clear with tombstone (sessions decides when
    // a single-device logout/revoke reaches here).
    disconnect: async (accountId) => {
      if (!uuid(accountId)) return false;
      const now = clock();
      check(transact, "unavailable");
    return transact(async (db) => {
        await lockAccount(db, accountId);
        const row = await rowOf(db, accountId);
        // B38-C adversarial: disconnecting an account that no
        // longer exists inserted a tombstone row and threw on
        // the FK instead of the process-local no-op false.
        if (!row && !(await one(db,
            "SELECT 1 AS ok FROM orbit_accounts WHERE id=$1",
            [accountId])))
          return false;
        const entry = entryOf(row);
        const had = entry !== null &&
          Number.isFinite(now) && !entryDead(entry, now);
        // B38-C adversarial: tombstone stamped `now` regressed
        // below a future clientAt/tombstone (client clocks may
        // be up to 5 min ahead), so the queued pre-logout set
        // replayed after logout and resurrected the status.
        const tomb = Math.max(
          Number.isFinite(now) ? now : 0,
          row?.tombstone_at === null || !row
            ? 0 : Number(row.tombstone_at) || 0,
          entry?.clientAt ?? 0,
          !Number.isFinite(now) && entry &&
            Number.isFinite(entry.expiresAt)
            ? entry.expiresAt : 0);
        await upsert(db, accountId, {
          status: null, expiresAt: null, quietStart: null,
          quietEnd: null, clientAt: null, tombstoneAt: tomb,
        });
        return had;
      });
    } };
}
