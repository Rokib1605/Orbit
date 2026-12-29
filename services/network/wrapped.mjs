// B49-B F15 Friendship Wrapped: consent + deletion contract
// only, behind the registered synthetic-only p3_memory flag
// (default OFF in every mode incl. lab, staging synthetic-ack
// opt-in only, production/unknown forced off in flags.mjs;
// startup-refused via the existing p3_memory config lists).
// Contract b6-c-contracts section 5. 0/56 promoted.
//
// v1 is metadata-only and on-device-preferred: the wrapped is
// generated ON THE CLIENT from data the client already holds
// (own synced history); the server stores no wrapped artefact,
// aggregates nothing, and never reads envelope content for
// F15 (today it could in lab plaintext, which is exactly why
// server aggregation is refused by construction -- there is
// no aggregation code path here). No cloud AI/summarisation
// (#11 not invoked). The server contract is per-source
// consent (closed list below, default all off, monotonic
// clientAt guard so an offline replay cannot resurrect a
// revoked source; B50-A BA50-4 discounts a still-future
// stored stamp by the skew window, sky BA48-1 parity, so a
// fast-clock opt-in cannot block a correct-clock revoke),
// own consent readback, and the consented-
// friends list a client needs to honour "a friend appears
// only if that friend consented to the relevant source and
// friendship is current and unblocked": only such friends are
// listed, everyone else is omitted entirely (no placeholder
// that leaks existence/count, no ranking/comparison/top-friend
// ordering, no public/share card in v1, no streaks). Revoke
// is instant for the next generation; client caches of prior
// wrapped purge on revoke/next sync and deleted originals
// remove their items on regeneration (source-link rule,
// client acceptance). Consent metadata is server-readable
// plaintext until CP14-15/P02+P03 + P01 promotion.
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
// Closed source list (contract example, pinned reversible).
// own_counts: counts derived from the viewer's own synced
// history in which the friend appears; meetups_attended /
// polls_joined: that friend's participation the viewer
// already shares. No message-content source exists.
export const WRAPPED_SOURCES = Object.freeze(
  ["own_counts", "meetups_attended", "polls_joined"]);
const FUTURE_MS = 5 * 60000;

export function wrappedService(database, resolve, clock = Date.now) {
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
    // B50-A BA50-5 (sky BA48-4 parity): a throwing/absurd
    // clock fails closed unavailable, never a raw throw or
    // an Invalid Date reaching pg.
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15,
      "unavailable");
    return now;
  };
  // B50-A BA50-5 (pulse BA49-3 parity): snapshot the
  // principal once; a shapeless principal is sign_in,
  // never a raw pg error.
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId;
    try { accountId = raw?.accountId; } catch { accountId = null; }
    check(uuid(accountId), "sign_in");
    return { accountId };
  };
  const consentsOf = async (db, accountId) => {
    const { rows } = await db.query(
      `SELECT source, enabled, version, client_at
       FROM orbit_wrapped_consents WHERE account_id=$1`,
      [accountId]);
    const bySource = new Map(rows.map((r) => [r.source, r]));
    return WRAPPED_SOURCES.map((source) => {
      const row = bySource.get(source);
      return row
        ? { source, enabled: row.enabled, version: row.version,
            clientAt: new Date(row.client_at).toISOString() }
        : { source, enabled: false, version: 0, clientAt: null };
    });
  };

  // {sources, clientAt} -> {consents, duplicate}. sources is
  // the full desired enabled set (subset of the closed list,
  // [] = revoke all). Monotonic guard: clientAt older than
  // the newest stored stamp, or equal with a different set, is
  // id_conflict (stale offline replay); equal with the same
  // set is an idempotent duplicate. Version moves only on an
  // enabled flip. >5 min future clientAt is invalid.
  async function consentSet(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).length === 2 &&
        Object.hasOwn(data, "sources") &&
        Object.hasOwn(data, "clientAt"));
      // Snapshot the array contents once (getter-flip safe).
      const sources = data.sources;
      return { sources: Array.isArray(sources) ? [...sources]
          : sources,
        clientAt: data.clientAt };
    });
    check(Array.isArray(input.sources) &&
      input.sources.length <= WRAPPED_SOURCES.length &&
      input.sources.every((s) => WRAPPED_SOURCES.includes(s)) &&
      new Set(input.sources).size === input.sources.length);
    const clientMs = parseIsoInstantMs(input.clientAt);
    check(clientMs !== null);
    const desired = new Set(input.sources);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const me = principal.accountId;
      // Lock order: resolve -> 123 (namespace 246187123, new;
      // no other path takes it) serializes this account's
      // consent writes so the monotonic guard is exact under
      // concurrent devices.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187123, hashtext($1))",
        [me]);
      // B50-A BA50-5: futurity and updated_at are judged/
      // stamped at processing (after resolve + lock), not
      // receipt (sky BA48-1/2 parity).
      const now = nowMs();
      check(clientMs <= now + FUTURE_MS);
      const current = await consentsOf(db, me);
      const newest = Math.max(...current.map((c) =>
        c.clientAt === null ? -Infinity : Date.parse(c.clientAt)));
      const sameSet = current.every((c) =>
        c.enabled === desired.has(c.source));
      if (clientMs < newest) {
        // B50-A BA50-4 (sky BA48-1 parity): a stored stamp
        // inside the +5 min future skew must not poison the
        // guard -- verbatim comparison id_conflicted every
        // correct-clock set, including a revoke, for up to
        // 5 minutes. While the newest stamp is still future
        // the stale threshold is discounted by the skew
        // window (newest - 5 min, no later than its receipt),
        // so a later correct-clock set wins; exact
        // same-clientAt replay/conflict rules are unchanged.
        const threshold = newest > now
          ? newest - FUTURE_MS : newest;
        check(clientMs > threshold, "id_conflict");
      }
      if (clientMs === newest) {
        check(sameSet, "id_conflict");
        return { consents: current, duplicate: true };
      }
      // Every set writes all three source rows (full desired
      // state): the newest clientAt must be stored even for a
      // no-op or revoke-all-first set, or an older offline
      // replay arriving later could resurrect a source against
      // the newer intent. Version moves only on an enabled
      // flip (first write is version 1).
      for (const consent of current) {
        const enabled = desired.has(consent.source);
        await db.query(
          `INSERT INTO orbit_wrapped_consents
             (account_id, source, enabled, version, client_at,
              updated_at)
           VALUES($1,$2,$3,1,$4,$5)
           ON CONFLICT(account_id, source) DO UPDATE SET
             enabled=EXCLUDED.enabled,
             version=orbit_wrapped_consents.version +
               CASE WHEN orbit_wrapped_consents.enabled <>
                 EXCLUDED.enabled THEN 1 ELSE 0 END,
             client_at=EXCLUDED.client_at,
             updated_at=EXCLUDED.updated_at`,
          [me, consent.source, enabled, new Date(clientMs),
            new Date(now)]);
      }
      return { consents: await consentsOf(db, me),
        duplicate: false };
    });
  }

  // Own-only readback: who opted out is never disclosed to
  // anyone else (consentedFriends below lists only opt-ins).
  async function consentGet(access) {
    // BA50-5: reads need no clock (sky get parity); a broken
    // clock must not gratuitously fail consent readback.
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      return { consents: await consentsOf(db, principal.accountId) };
    });
  }

  // {} -> {friends:[{account, sources}]}: current, unblocked
  // friends with at least one enabled source, account-id order
  // (presentation order only, never a ranking). Everyone else
  // is absent, indistinguishable by cause.
  async function consentedFriends(access) {
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const me = principal.accountId;
      const { rows } = await db.query(
        `SELECT c.account_id AS account, c.source
         FROM orbit_wrapped_consents c
         JOIN orbit_friends fr
           ON (fr.a=$1 AND fr.b=c.account_id)
           OR (fr.b=$1 AND fr.a=c.account_id)
         WHERE c.enabled
           AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
             WHERE (bl.actor=$1 AND bl.target=c.account_id)
                OR (bl.target=$1 AND bl.actor=c.account_id))
         ORDER BY c.account_id`,
        [me]);
      const byAccount = new Map();
      for (const row of rows) {
        if (!byAccount.has(row.account))
          byAccount.set(row.account, []);
        byAccount.get(row.account).push(row.source);
      }
      // Sources in closed-list order, not row order.
      const friends = [...byAccount.entries()].map(
        ([account, sources]) => ({ account,
          sources: WRAPPED_SOURCES.filter((s) =>
            sources.includes(s)) }));
      return { friends };
    });
  }

  return { consentSet, consentGet, consentedFriends };
}
