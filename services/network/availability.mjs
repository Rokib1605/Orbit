// B05 Social Battery / quiet hours prototype (isolated).
// Temporary availability with automatic expiry; no public scores,
// no pressure to respond. Quiet hours evaluated in Asia/Dhaka.
//
// B1-A: PROCESS-LOCAL, explicitly. Entries, tombstones and version
// counters live in this process only (lost on restart, invisible to
// other instances); `processLocal: true` / `durable: false` on the
// service say so in code, and no caller may claim durable or
// multi-instance availability. The optional `store` seam (Map-like
// get/set/delete/entries) is persistence PREP only: a future durable
// store must persist the full entry shape below plus tombstones and
// versions atomically per account; injecting a shared Map does not
// make it durable. Entry shape (future table columns):
// {status, expiresAt, quietStart, quietEnd, clientAt, version} and
// tombstone {at, version} per account.
//
// Offline-replay resurrection fix (monotonic client timestamp):
// clients SHOULD send `clientAt` (epoch ms when the user made the
// change, not when it replayed) on availability_set/clear. A set
// whose clientAt is <= the account's tombstone time (clear /
// logout-all / expiry) or <= the live entry's clientAt is a stale
// replay and is rejected `id_conflict` without applying; a stale
// clear likewise cannot delete a newer set. Legacy ops without
// clientAt keep last-writer-wins receipt order and CAN still
// resurrect a cleared status -- the guarantee requires clientAt
// (Muse 2 contract note in REPORT-B1-A.md). Clock skew: clientAt
// more than 5 min ahead of server time is invalid_request; a
// slow-clock device's legit set right after a clear may need one
// retry with a fresh clientAt.
import { NetworkFailure } from "./delivery.mjs";
import { durableAvailabilityService } from "./availability-durable.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const STATUSES = ["available", "busy", "quiet", "away"];
export const AVAILABILITY_PROCESS_LOCAL = true;
const TOMBSTONE_MS = 24 * 3600_000; // replay guard horizon (sweep)
const CLIENT_AT_FUTURE_MS = 5 * 60_000;
const CLIENT_AT_PAST_MS = 30 * 86400_000;

// B23-B AS4: the pure quiet-hours helpers threw an opaque
// RangeError on a NaN/out-of-Date-range clock and accepted
// out-of-range minutes (quietWindowEndsAt(+100000) returned an
// end ~69 days out). Fail closed: dhakaMinutes returns null,
// inQuietHours false, quietWindowEndsAt null on any invalid
// clock or non-integer/out-of-range minute.
const minuteOk = (v) => Number.isInteger(v) && v >= 0 && v < 1440;
export function dhakaMinutes(nowMs) {
  if (!Number.isFinite(nowMs) || Math.abs(nowMs) > 8.64e15) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const hour = Number(parts.find((p) => p.type === "hour").value);
  const minute = Number(parts.find((p) => p.type === "minute").value);
  return hour * 60 + minute;
}

export function inQuietHours(nowMs, startMin, endMin) {
  const now = dhakaMinutes(nowMs);
  if (now === null || !minuteOk(startMin) || !minuteOk(endMin))
    return false;
  if (startMin === endMin) return false;
  return startMin < endMin
    ? now >= startMin && now < endMin
    : now >= startMin || now < endMin; // wraps midnight
}

// Epoch ms when the current quiet window ends (minute granularity:
// Dhaka has no DST, so the boundary is the next whole minute at
// quietEnd). Null when not currently in the window.
export function quietWindowEndsAt(nowMs, startMin, endMin) {
  if (startMin == null || endMin == null ||
      !inQuietHours(nowMs, startMin, endMin)) return null;
  const nowMin = dhakaMinutes(nowMs);
  if (nowMin === null) return null;
  let waitMin = endMin - nowMin;
  if (waitMin <= 0) waitMin += 1440;
  return Math.floor(nowMs / 60000) * 60000 + waitMin * 60000;
}

export function availabilityService(database, resolve, clock = Date.now,
  options = {}) {
  // B54-C: options were destructured in the signature, so a
  // throwing durable/store getter crashed construction raw;
  // database.transaction/resolve/clock and the store methods
  // were re-read per op, so swapping any of them after wiring
  // retargeted quiet-suppression reads/writes (verified), and
  // a throwing/non-function clock crashed set/quietInfo raw
  // instead of the pinned broken-clock denial. Snapshot +
  // pin exactly once (intrinsic bind); unreadable options are
  // refused, never a silent durable->local downgrade.
  let store = null, durable = false;
  try {
    check(options && typeof options === "object" &&
      !Array.isArray(options));
    store = options.store ?? null;
    durable = options.durable ?? false;
  } catch (e) {
    if (e?.code === "invalid_request") throw e;
    check(false);
  }
  const clockFn = typeof clock === "function" ? clock : null;
  clock = () => {
    if (!clockFn) return NaN;
    try { const v = clockFn(); return typeof v === "number" ? v : NaN; }
    catch { return NaN; }
  };
  // B38-B IQ-06/F09: exact-true durable opt-in (flag-gated by
  // the entrypoint, default OFF) delegates to the DB-backed
  // service with identical semantics; anything else keeps the
  // process-local prototype below unchanged.
  if (durable === true)
    return durableAvailabilityService(database, resolve, clock);
  let transact = null;
  try {
    // B63-C: array/function database pinned its transaction.
    const fn = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof fn === "function")
      transact = Function.prototype.bind.call(fn, database);
  } catch { transact = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const principalId = async (db, access) => {
    check(transact && resolveFn, "unavailable");
    const principal = await resolveFn(db, access);
    let accountId;
    // B63-C: array/function principal bound identity.
    try { accountId = principal &&
      typeof principal === "object" &&
      !Array.isArray(principal)
      ? principal.accountId : null; }
    catch { accountId = null; }
    check(typeof accountId === "string" && accountId.length >= 1 &&
      accountId.length <= 128, "sign_in");
    return accountId;
  };
  let entries;
  if (store === null) entries = new Map();
  else {
    try {
      // B63-C: array/function store pinned its methods.
      check(typeof store === "object" && !Array.isArray(store));
      const methods = {};
      for (const k of ["get", "set", "delete", "entries"]) {
        const fn = store[k];
        check(typeof fn === "function");
        methods[k] = Function.prototype.bind.call(fn, store);
      }
      entries = { get: methods.get, set: methods.set,
        delete: methods.delete,
        has: (k) => methods.get(k) !== undefined,
        [Symbol.iterator]: () => methods.entries() };
    } catch (e) {
      if (e?.code === "invalid_request") throw e;
      check(false);
    }
  }
  const tombstones = new Map(); // account -> {at, version}
  const versions = new Map(); // account -> monotonic mutation count
  const bump = (accountId) => {
    const version = (versions.get(accountId) ?? 0) + 1;
    versions.set(accountId, version);
    return version;
  };
  // B38-C adversarial (durable parity): a tombstone stamp
  // must never regress below the existing one, or a queued
  // replay stamped between the two resurrects a cleared /
  // logged-out status.
  const tombstone = (accountId, at) =>
    tombstones.set(accountId, {
      at: Math.max(at, tombstones.get(accountId)?.at ?? 0),
      version: bump(accountId) });
  const checkClientAt = (value, now) => {
    if (value === undefined) return null;
    check(Number.isSafeInteger(value) && value > 0 &&
      value <= now + CLIENT_AT_FUTURE_MS &&
      value >= now - CLIENT_AT_PAST_MS);
    return value;
  };
  // B8-B AD1: an entry set while the clock was stepped forward
  // kept a far-future expiry after correction -- quiet status
  // suppressed dispatch (and friends saw it) for years, and
  // sweep removed 0 (verified +10y, ttlMinutes 5). No entry can
  // legitimately live longer than the 24 h ttl cap, so a stamp
  // further out (or non-finite) is a broken clock: expire it
  // now, tombstoning at `now`, never at the future stamp (a
  // future tombstone would brick every later clientAt set).
  const MAX_TTL_MS = 24 * 3600_000;
  const entryDead = (entry, now) =>
    !Number.isFinite(entry.expiresAt) || entry.expiresAt <= now ||
    entry.expiresAt - now > MAX_TTL_MS;
  // A tombstone stamped further ahead than the clientAt skew
  // allowance is likewise a stepped clock, not a replay guard:
  // it previously blocked every set for years and sweep could
  // not reclaim it. Drop it (the entry it guarded is gone).
  const liveTombstone = (accountId, now) => {
    const tomb = tombstones.get(accountId);
    if (tomb && (!Number.isFinite(tomb.at) ||
        tomb.at - now > CLIENT_AT_FUTURE_MS)) {
      tombstones.delete(accountId);
      return null;
    }
    return tomb ?? null;
  };
  // Expired live entry becomes a tombstone at its expiry so a
  // queued set created before expiry cannot resurrect it after.
  const liveEntry = (accountId, now) => {
    const entry = entries.get(accountId);
    if (!entry) return null;
    if (entryDead(entry, now)) {
      entries.delete(accountId);
      const at = Math.min(
        Number.isFinite(entry.expiresAt) ? entry.expiresAt : now, now);
      if ((liveTombstone(accountId, now)?.at ?? 0) < at)
        tombstone(accountId, at);
      return null;
    }
    return entry;
  };

  async function set(access, data) {
    // B39-A adversarial: fields were validated up front then
    // re-read inside the transaction after the resolve await,
    // so caller mutation during that await bypassed validation
    // (unbounded ttl, invalid status/quiet window). Snapshot
    // once, validate and store only the snapshot.
    try {
      data = data && { status: data.status,
        ttlMinutes: data.ttlMinutes, quietStart: data.quietStart,
        quietEnd: data.quietEnd, clientAt: data.clientAt };
    } catch { check(false); }
    check(data && STATUSES.includes(data.status));
    check(Number.isInteger(data.ttlMinutes) &&
      data.ttlMinutes >= 5 && data.ttlMinutes <= 24 * 60);
    for (const key of ["quietStart", "quietEnd"]) {
      check(data[key] === undefined ||
        (Number.isInteger(data[key]) && data[key] >= 0 && data[key] < 1440));
    }
    check((data.quietStart === undefined) === (data.quietEnd === undefined));
    // B30-B AZ4: an empty window (start === end) was stored
    // but inQuietHours reads it as never-quiet, so the set
    // succeeded while masking/suppression silently never
    // applied. Refuse it; omit both for no quiet window.
    check(data.quietStart === undefined ||
      data.quietStart !== data.quietEnd);
    const now = clock();
    check(Number.isFinite(now), "unavailable"); // B2-B W6
    const clientAt = checkClientAt(data.clientAt, now);
    check(transact && resolveFn, "unavailable");
    return transact(async (db) => {
      const accountId = await principalId(db, access);
      const principal = { accountId };
      // B2-B W1: materialize an expired entry into its expiry
      // tombstone BEFORE the tombstone check. Previously the
      // tombstone was read first, so a queued set created before
      // expiry (clientAt < expiresAt) replayed after expiry --
      // with nobody having called liveEntry since -- passed the
      // stale tombstone and resurrected the status.
      const live = liveEntry(principal.accountId, now);
      // B16-B AL3: set was not desired-state -- an exact
      // lost-response retry carrying its original clientAt
      // failed id_conflict against its own stored entry
      // (strictly-greater check below), indistinguishable from
      // a stale replay. Same clientAt + same status/quiet
      // window is that retry: return the stored entry without
      // extending its expiry or bumping the version. (ttl is
      // not stored; a same-clientAt retry with a different ttl
      // still replays the original expiry.) Same clientAt with
      // a different state stays id_conflict below.
      if (clientAt !== null && live && live.clientAt === clientAt &&
          live.status === data.status &&
          live.quietStart === (data.quietStart ?? null) &&
          live.quietEnd === (data.quietEnd ?? null))
        return { status: live.status,
          expiresAt: new Date(live.expiresAt) };
      if (clientAt !== null) {
        const tomb = liveTombstone(principal.accountId, now);
        check(!tomb || clientAt > tomb.at, "id_conflict");
        check(!live || live.clientAt == null || clientAt > live.clientAt,
          "id_conflict");
      }
      const entry = {
        status: data.status,
        expiresAt: now + data.ttlMinutes * 60000,
        quietStart: data.quietStart ?? null,
        quietEnd: data.quietEnd ?? null,
        clientAt,
        version: bump(principal.accountId),
      };
      entries.set(principal.accountId, entry);
      return { status: entry.status, expiresAt: new Date(entry.expiresAt) };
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
    check(Number.isFinite(now), "unavailable"); // B2-B W6
    const clientAt = checkClientAt(clientAtRaw, now);
    check(transact && resolveFn, "unavailable");
    return transact(async (db) => {
      const principal = { accountId: await principalId(db, access) };
      const live = liveEntry(principal.accountId, now);
      // A stale queued clear must not delete a newer set.
      if (clientAt !== null && live?.clientAt != null)
        check(clientAt > live.clientAt, "id_conflict");
      // B14-B AJ5: a replayed/stale clear (clientAt at or
      // before the existing tombstone, no live entry it could
      // delete) used to refresh the tombstone to receipt
      // time, so a set the user made after the original clear
      // but delivered after the retry failed id_conflict --
      // the retry moved the replay guard past legit changes.
      // It is already superseded: no-op, tombstone untouched.
      if (clientAt !== null && !live) {
        const tomb = liveTombstone(principal.accountId, now);
        if (tomb && clientAt <= tomb.at) return {};
      }
      entries.delete(principal.accountId);
      // Tombstone even when nothing was set: a queued set created
      // before this clear must not resurrect afterwards. AJ5:
      // stamp at the clear's own clientAt when given (not
      // receipt time), so clientAt ordering -- not delivery
      // order -- decides which queued sets the clear blocks.
      tombstone(principal.accountId,
        Math.max(clientAt ?? now, live?.clientAt ?? 0));
      return {};
    });
  }

  // Friends-only view; expired entries vanish; quiet hours mask status.
  async function friends(access) {
    check(transact && resolveFn, "unavailable");
    return transact(async (db) => {
      const principal = { accountId: await principalId(db, access) };
      const { rows } = await db.query(
        `SELECT CASE WHEN a=$1 THEN b ELSE a END AS id FROM orbit_friends
         WHERE a=$1 OR b=$1`,
        [principal.accountId],
      );
      const now = clock();
      // B5-B AA3: friends() was the one availability read with
      // no finite-clock guard (set/clear/quietInfo/sweep all
      // have one): a NaN clock read expired entries as live
      // (expiresAt <= NaN is false) and, for an entry with a
      // quiet window, crashed in inQuietHours with an opaque
      // RangeError (verified both). Fail closed like set/clear.
      check(Number.isFinite(now), "unavailable");
      // B18-B AN3: received blocks are unbounded (see
      // presence.mjs); only blocks against friends can hide a
      // status here, so scope the load to the friend list.
      const { rows: blocks } = rows.length ? await db.query(
        `SELECT actor,target FROM orbit_blocks
         WHERE (actor=$1 AND target=ANY($2::uuid[]))
            OR (target=$1 AND actor=ANY($2::uuid[]))`,
        [principal.accountId, rows.map((r) => r.id)]) : { rows: [] };
      const blockedIds = new Set(blocks.map((b) =>
        b.actor === principal.accountId ? b.target : b.actor));
      const result = [];
      for (const { id } of rows) {
        if (blockedIds.has(id)) continue;
        const entry = liveEntry(id, now);
        if (!entry) continue;
        const quiet = entry.quietStart !== null && entry.quietEnd !== null &&
          inQuietHours(now, entry.quietStart, entry.quietEnd);
        result.push({
          id,
          status: quiet ? "quiet" : entry.status,
          expiresAt: new Date(entry.expiresAt),
        });
      }
      return result.sort((x, y) => x.id.localeCompare(y.id));
    });
  }

  // Internal dispatch view (F26 reminders / notifications): is this
  // account quiet right now, and until when? Quiet = status "quiet"
  // (until expiry) or inside the Dhaka quiet window (until window
  // end, capped by expiry). busy/away do not suppress dispatch.
  function quietInfo(accountId, now) {
    if (now === undefined) now = clock();
    // B2-B W6: a non-finite clock must not read as "not quiet"
    // (fail-open dispatch) or keep an entry live forever.
    if (!Number.isFinite(now)) return { quiet: true, until: null };
    const entry = liveEntry(accountId, now);
    if (!entry) return { quiet: false, until: null };
    let until = null;
    if (entry.status === "quiet") until = entry.expiresAt;
    const windowEnd = quietWindowEndsAt(now, entry.quietStart,
      entry.quietEnd);
    if (windowEnd !== null)
      until = Math.max(until ?? 0, Math.min(windowEnd, entry.expiresAt));
    return { quiet: until !== null, until };
  }

  function sweep(now) {
    if (now === undefined) now = clock();
    if (!Number.isFinite(now)) return 0; // B2-B W6
    let removed = 0;
    for (const [accountId, entry] of entries)
      if (entryDead(entry, now)) {
        entries.delete(accountId);
        const at = Math.min(
          Number.isFinite(entry.expiresAt) ? entry.expiresAt : now, now);
        if ((liveTombstone(accountId, now)?.at ?? 0) < at)
          tombstone(accountId, at);
        removed++;
      }
    // Bound tombstone/version memory: the replay guard lapses
    // after TOMBSTONE_MS (documented horizon, not silent forever).
    for (const [accountId, tomb] of tombstones)
      if (!entries.has(accountId) &&
          (tomb.at + TOMBSTONE_MS <= now ||
           !Number.isFinite(tomb.at) ||
           tomb.at - now > CLIENT_AT_FUTURE_MS)) {
        tombstones.delete(accountId);
        versions.delete(accountId);
      }
    return removed;
  }
  return { set, clear, friends, sweep, quietInfo,
    processLocal: AVAILABILITY_PROCESS_LOCAL, durable: false,
    versionOf: (accountId) => versions.get(accountId) ?? 0,
    // Account-wide clear with tombstone. sessions.mjs decides
    // whether a single-device logout/revoke reaches here at all
    // (only when no other live session remains; logout_all always).
    disconnect: (accountId) => {
      // B27-B AW6: whatever id was handed in was tombstoned, so
      // a broken caller retaining 100k-char/object ids grew the
      // tombstone/version maps until sweep. Real ids are uuids;
      // a malformed id has no entry to clear and retains nothing.
      if (typeof accountId !== "string" || accountId.length < 1 ||
          accountId.length > 128) return false;
      const entry = entries.get(accountId);
      const had = entries.delete(accountId);
      // B5-B AA3: a non-finite clock minted a NaN tombstone --
      // every later clientAt set failed id_conflict (clientAt >
      // NaN is false) and sweep could never reclaim it
      // (NaN + TOMBSTONE_MS <= now is false), permanently
      // bricking availability for the account (verified). Fall
      // back to the latest finite stamp already known (entry
      // expiry / prior tombstone), which still blocks replays
      // created before it and remains sweepable.
      const now = clock();
      tombstone(accountId, Math.max(
        Number.isFinite(now) ? now : 0,
        entry?.clientAt ?? 0,
        tombstones.get(accountId)?.at ?? 0,
        !Number.isFinite(now) &&
          Number.isFinite(entry?.expiresAt) ? entry.expiresAt : 0));
      return had;
    } };
}
