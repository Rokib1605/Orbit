// B62-B F03 Double Lock (CP07-08) coordination backend
// behind the registered flag p3_double_lock (default OFF
// in every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). 0/56 promoted.
//
// COORDINATION ONLY, honestly labelled: this records
// mutual opt-in and time-boxed unlock approvals for a
// room so clients can present a mutually-agreed lock.
// It performs NO encryption, gates NO content op, and
// is NOT a plaintext fallback or a security boundary:
// server-readable lab content stays exactly as exposed
// as before until P01 + P02 (audited MLS, per-room key
// separation, no plaintext fallback) + owner promotion.
// Clients must never sell this state as cryptographic
// protection (BN+EN).
//
// Rules: a lock activates only when EVERY active member
// (>= 2) has opted in at the current roster revision;
// a roster change resets all consent (a new member never
// inherits it). Unlock needs a fresh approval (<= 5 min
// old) from every consenting member and opens a 15-min
// window; any member may relock early, and any consent
// revocation relocks immediately and drops to pending.
// Direct-room block either way refuses uniformly.
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const plain = (v) => {
  if (!v || typeof v !== "object" || Array.isArray(v))
    return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const APPROVAL_MS = 5 * 60_000;
const UNLOCK_MS = 15 * 60_000;

export function doubleLockService(database, resolve,
    clock = Date.now) {
  // Pin transaction exactly once (B61-A x-gates parity):
  // swapping database.transaction after wiring is inert,
  // shapeless wiring refuses unavailable.
  let transact = null;
  try {
    // B63-A BA63-1: transaction was read twice (typeof
    // check, then bind), so a flipping getter validated
    // one function and pinned a substitute. Snapshot once.
    const tx = plain(database) ? database.transaction : null;
    if (typeof tx === "function")
      transact = Function.prototype.bind.call(tx, database);
  } catch { transact = null; }
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + UNLOCK_MS).getUTCFullYear() <= 9999,
      "unavailable");
    return now;
  };
  const exact = (data, keys) => {
    // B63-A BA63-1: a throwing input getter/Proxy escaped
    // raw (rpc internal_error); snapshot-once parity with
    // the other feature services pins invalid_request.
    try {
      check(plain(data) &&
        Object.getOwnPropertySymbols(data).length === 0 &&
        Object.keys(data).length === keys.length &&
        keys.every((k) => Object.hasOwn(data, k)));
      return Object.fromEntries(keys.map((k) => [k, data[k]]));
    } catch (e) {
      if (e instanceof NetworkFailure) throw e;
      check(false);
    }
  };
  async function run(access, work) {
    check(transact, "unavailable");
    check(typeof resolve === "function", "unavailable");
    return transact(async (db) => {
      const raw = await resolve(db, access);
      // B63-A BA63-1: accountId was read twice (validated,
      // then acted on), so a flipping principal getter
      // consented as the second-read account. Snapshot
      // the principal exactly once (x-gates parity).
      let accountId = null, deviceId = null;
      try {
        if (plain(raw)) {
          accountId = raw.accountId; deviceId = raw.deviceId;
        }
      } catch { accountId = null; deviceId = null; }
      check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
      return work(db, accountId);
    });
  }
  // Lock order: resolve -> room FOR UPDATE -> 157 keyed
  // by room (namespace 246187157, new; 156 x-gates).
  async function context(db, accountId, room) {
    const r = await one(db,
      `SELECT kind, revision FROM orbit_rooms
       WHERE id=$1 AND NOT closed FOR UPDATE`, [room]);
    check(r, "unavailable");
    await db.query(
      "SELECT pg_advisory_xact_lock(246187157, hashtext($1))",
      [room]);
    const { rows } = await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`,
      [room]);
    const members = rows.map((m) => m.account_id);
    check(members.includes(accountId), "unavailable");
    // B63-A BA63-2: the block check was keyed on exactly
    // two members, so a direct room with a third active
    // member skipped it and a blocked pair could opt in.
    // A direct room is exactly two members or unavailable.
    if (r.kind === "direct") check(members.length === 2,
      "unavailable");
    if (r.kind === "direct") {
      const peer = members.find((id) => id !== accountId);
      const blocked = await one(db,
        `SELECT 1 FROM orbit_blocks
         WHERE (actor=$1 AND target=$2)
            OR (actor=$2 AND target=$1)`,
        [accountId, peer]);
      check(!blocked, "unavailable");
    }
    // Roster change resets consent wholesale.
    let lock = await one(db,
      `SELECT revision, unlock_until FROM orbit_double_locks
       WHERE room_id=$1 FOR UPDATE`, [room]);
    if (lock && lock.revision !== r.revision) {
      await db.query(
        "DELETE FROM orbit_double_locks WHERE room_id=$1",
        [room]);
      lock = null;
    }
    return { revision: r.revision, members, lock };
  }
  async function view(db, accountId, room, ctx, now) {
    const { rows } = ctx.lock ? await db.query(
      `SELECT account_id, approved_at
       FROM orbit_double_lock_consents WHERE room_id=$1`,
      [room]) : { rows: [] };
    const consents = rows.filter(
      (c) => ctx.members.includes(c.account_id));
    const consentCount = consents.length;
    const locked = ctx.members.length >= 2 &&
      consentCount === ctx.members.length;
    const unlockUntilMs = ctx.lock?.unlock_until
      ? +new Date(ctx.lock.unlock_until) : null;
    const unlocked = locked && unlockUntilMs !== null &&
      unlockUntilMs > now;
    const approvals = consents.filter((c) => c.approved_at &&
      now - +new Date(c.approved_at) <= APPROVAL_MS &&
      +new Date(c.approved_at) <= now).length;
    return {
      room,
      state: !ctx.lock || consentCount === 0 ? "none"
        : unlocked ? "unlocked"
        : locked ? "locked" : "pending",
      consentCount,
      memberCount: ctx.members.length,
      ownConsent: consents.some(
        (c) => c.account_id === accountId),
      unlockApprovals: unlocked ? consentCount : approvals,
      unlockUntil: unlocked
        ? new Date(unlockUntilMs).toISOString() : null,
      revision: ctx.revision,
    };
  }
  const touch = (db, room, now) => db.query(
    `UPDATE orbit_double_locks SET updated_at=$2
     WHERE room_id=$1`, [room, new Date(now)]);

  async function optIn(access, data) {
    const input = exact(data, ["room", "rev"]);
    check(uuidOk(input.room) &&
      Number.isSafeInteger(input.rev) && input.rev > 0);
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      check(input.rev === ctx.revision, "roster_changed");
      check(ctx.members.length >= 2, "unavailable");
      const now = nowMs();
      if (!ctx.lock) {
        await db.query(
          `INSERT INTO orbit_double_locks
             (room_id, revision, unlock_until, created_at,
              updated_at)
           VALUES($1,$2,NULL,$3,$3)
           ON CONFLICT (room_id) DO NOTHING`,
          [input.room, ctx.revision, new Date(now)]);
        ctx.lock = { revision: ctx.revision,
          unlock_until: null };
      }
      await db.query(
        `INSERT INTO orbit_double_lock_consents
           (room_id, account_id, opted_at, approved_at)
         VALUES($1,$2,$3,NULL)
         ON CONFLICT (room_id, account_id) DO NOTHING`,
        [input.room, accountId, new Date(now)]);
      await touch(db, input.room, now);
      return view(db, accountId, input.room, ctx, now);
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      return view(db, accountId, input.room, ctx, nowMs());
    });
  }

  async function unlock(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const now = nowMs();
      const before = await view(db, accountId, input.room,
        ctx, now);
      check(before.state === "locked" ||
        before.state === "unlocked", "unavailable");
      check(before.ownConsent, "unavailable");
      if (before.state === "unlocked") return before;
      await db.query(
        `UPDATE orbit_double_lock_consents
         SET approved_at=$3
         WHERE room_id=$1 AND account_id=$2`,
        [input.room, accountId, new Date(now)]);
      const after = await view(db, accountId, input.room,
        ctx, now);
      if (after.unlockApprovals === after.consentCount &&
          after.consentCount >= 2) {
        const until = new Date(now + UNLOCK_MS);
        await db.query(
          `UPDATE orbit_double_locks
           SET unlock_until=$2, updated_at=$3
           WHERE room_id=$1`,
          [input.room, until, new Date(now)]);
        ctx.lock.unlock_until = until;
        return view(db, accountId, input.room, ctx, now);
      }
      await touch(db, input.room, now);
      return after;
    });
  }

  async function relock(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const now = nowMs();
      if (ctx.lock) {
        await db.query(
          `UPDATE orbit_double_locks
           SET unlock_until=NULL, updated_at=$2
           WHERE room_id=$1`,
          [input.room, new Date(now)]);
        await db.query(
          `UPDATE orbit_double_lock_consents
           SET approved_at=NULL WHERE room_id=$1`,
          [input.room]);
        ctx.lock.unlock_until = null;
      }
      return view(db, accountId, input.room, ctx, now);
    });
  }

  async function revoke(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const now = nowMs();
      if (ctx.lock) {
        await db.query(
          `DELETE FROM orbit_double_lock_consents
           WHERE room_id=$1 AND account_id=$2`,
          [input.room, accountId]);
        // One-side revoke relocks and voids approvals.
        await db.query(
          `UPDATE orbit_double_locks
           SET unlock_until=NULL, updated_at=$2
           WHERE room_id=$1`,
          [input.room, new Date(now)]);
        await db.query(
          `UPDATE orbit_double_lock_consents
           SET approved_at=NULL WHERE room_id=$1`,
          [input.room]);
        ctx.lock.unlock_until = null;
        const left = await one(db,
          `SELECT count(*)::int AS n
           FROM orbit_double_lock_consents
           WHERE room_id=$1`, [input.room]);
        if (left.n === 0) {
          await db.query(
            "DELETE FROM orbit_double_locks WHERE room_id=$1",
            [input.room]);
          ctx.lock = null;
        }
      }
      return view(db, accountId, input.room, ctx, now);
    });
  }

  return { optIn, state, unlock, relock, revoke };
}
