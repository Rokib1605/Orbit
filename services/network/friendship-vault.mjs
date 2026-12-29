// B63-B F24 Friendship Vault (CP16-17) coordination
// backend behind the registered flag p3_vault (default OFF
// in every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). 0/56 promoted.
//
// COORDINATION ONLY, honestly labelled: this records a
// room's recovery quorum policy (threshold >= 2, the
// two-key floor) plus every member's consent and fresh
// recovery approvals, so a future reviewed recovery flow
// has an agreed policy to bind to. It stores NO vault
// item, NO key/share and NO plaintext, and executes NO
// recovery: encrypted-at-rest items (attachment transfer +
// MLS group keys), two-key recovery execution and its
// audit remain blocked on CP02 + P01 + owner promotion.
// recoveryReady is a policy signal only, never proof that
// anything can or should be decrypted. Clients must never
// sell this state as a protected vault (BN+EN).
//
// Rules: one policy per room; it activates only when
// EVERY active member (>= 2) has consented at the current
// roster revision; a roster change resets the policy.
// Recovery readiness needs `threshold` fresh approvals
// (<= 5 min old) and opens a 15-min window; any member may
// cancel it early, and any consent revocation clears it
// and drops to pending (last revoke deletes the policy).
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
const RECOVERY_MS = 15 * 60_000;

export function friendshipVaultService(database, resolve,
    clock = Date.now) {
  // Pin transaction exactly once (double-lock parity):
  // swapping database.transaction after wiring is inert,
  // shapeless wiring refuses unavailable.
  let transact = null;
  try {
    // B64-A BA64-1: transaction was read twice (typeof,
    // then bind), so a flipping getter validated one
    // function and pinned a substitute (BA63-1 pattern
    // copied into the B63-B modules). Snapshot once.
    const tx = plain(database) ? database.transaction : null;
    if (typeof tx === "function")
      transact = Function.prototype.bind.call(tx, database);
  } catch { transact = null; }
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + RECOVERY_MS).getUTCFullYear() <= 9999,
      "unavailable");
    return now;
  };
  const exact = (data, keys) => {
    // B64-A BA64-1: a throwing input getter escaped raw;
    // snapshot-once pins invalid_request (BA63-1 parity).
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
      // B64-A BA64-1: accountId was read twice (validated,
      // then acted on), so a flipping principal getter
      // acted as the second-read account. Snapshot once.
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
  // Lock order: resolve -> room FOR UPDATE -> 159 keyed
  // by room (namespace 246187159, new; 158 layers).
  async function context(db, accountId, room) {
    const r = await one(db,
      `SELECT kind, revision FROM orbit_rooms
       WHERE id=$1 AND NOT closed FOR UPDATE`, [room]);
    check(r, "unavailable");
    await db.query(
      "SELECT pg_advisory_xact_lock(246187159, hashtext($1))",
      [room]);
    const { rows } = await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`,
      [room]);
    const members = rows.map((m) => m.account_id);
    check(members.includes(accountId), "unavailable");
    // B64-A BA64-2: the block check was keyed on exactly
    // two members, so a direct room with a third active
    // member skipped it (BA63-2 pattern). A direct room
    // is exactly two members or unavailable.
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
    // Roster change resets the policy wholesale.
    let policy = await one(db,
      `SELECT proposer, threshold, revision, recovery_until
       FROM orbit_vault_policies WHERE room_id=$1 FOR UPDATE`,
      [room]);
    if (policy && policy.revision !== r.revision) {
      await db.query(
        "DELETE FROM orbit_vault_policies WHERE room_id=$1",
        [room]);
      policy = null;
    }
    return { revision: r.revision, members, policy };
  }
  async function view(db, accountId, room, ctx, now) {
    const { rows } = ctx.policy ? await db.query(
      `SELECT account_id, approved_at FROM orbit_vault_consents
       WHERE room_id=$1`, [room]) : { rows: [] };
    const consents = rows.filter(
      (c) => ctx.members.includes(c.account_id));
    const consentCount = consents.length;
    const active = ctx.members.length >= 2 &&
      consentCount === ctx.members.length;
    const untilMs = ctx.policy?.recovery_until
      ? +new Date(ctx.policy.recovery_until) : null;
    const recoveryReady = active && untilMs !== null &&
      untilMs > now;
    const approvals = consents.filter((c) => c.approved_at &&
      now - +new Date(c.approved_at) <= APPROVAL_MS &&
      +new Date(c.approved_at) <= now).length;
    return {
      room,
      state: !ctx.policy || consentCount === 0 ? "none"
        : active ? "active" : "pending",
      threshold: ctx.policy && consentCount > 0
        ? ctx.policy.threshold : null,
      consentCount,
      memberCount: ctx.members.length,
      ownConsent: consents.some(
        (c) => c.account_id === accountId),
      recoveryApprovals: recoveryReady
        ? ctx.policy.threshold : approvals,
      recoveryReady,
      recoveryUntil: recoveryReady
        ? new Date(untilMs).toISOString() : null,
      revision: ctx.revision,
    };
  }
  const touch = (db, room, now) => db.query(
    `UPDATE orbit_vault_policies SET updated_at=$2
     WHERE room_id=$1`, [room, new Date(now)]);

  async function propose(access, data) {
    const input = exact(data, ["room", "rev", "threshold"]);
    check(uuidOk(input.room) &&
      Number.isSafeInteger(input.rev) && input.rev > 0 &&
      Number.isSafeInteger(input.threshold) &&
      input.threshold >= 2);
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      check(input.rev === ctx.revision, "roster_changed");
      check(ctx.members.length >= 2, "unavailable");
      check(input.threshold <= ctx.members.length);
      const now = nowMs();
      let inserted = false;
      if (ctx.policy) {
        // Identical re-propose by the proposer is
        // idempotent; any other proposal conflicts.
        check(ctx.policy.proposer === accountId &&
          ctx.policy.threshold === input.threshold,
          "unavailable");
      } else {
        inserted = !!(await db.query(
          `INSERT INTO orbit_vault_policies
             (room_id, proposer, threshold, revision,
              recovery_until, created_at, updated_at)
           VALUES($1,$2,$3,$4,NULL,$5,$5)
           ON CONFLICT (room_id) DO NOTHING`,
          [input.room, accountId, input.threshold,
            ctx.revision, new Date(now)])).rowCount;
        ctx.policy = { proposer: accountId,
          threshold: input.threshold, revision: ctx.revision,
          recovery_until: null };
      }
      const consentInserted = !!(await db.query(
        `INSERT INTO orbit_vault_consents
           (room_id, account_id, consented_at, approved_at)
         VALUES($1,$2,$3,NULL)
         ON CONFLICT (room_id, account_id) DO NOTHING`,
        [input.room, accountId, new Date(now)])).rowCount;
      // B64-A BA64-4: idempotent re-propose touched
      // updated_at, defeating the stale-pending reap.
      if (inserted || consentInserted)
        await touch(db, input.room, now);
      return view(db, accountId, input.room, ctx, now);
    });
  }

  async function consent(access, data) {
    const input = exact(data, ["room", "rev"]);
    check(uuidOk(input.room) &&
      Number.isSafeInteger(input.rev) && input.rev > 0);
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      check(input.rev === ctx.revision, "roster_changed");
      check(ctx.policy, "unavailable");
      const now = nowMs();
      const inserted = !!(await db.query(
        `INSERT INTO orbit_vault_consents
           (room_id, account_id, consented_at, approved_at)
         VALUES($1,$2,$3,NULL)
         ON CONFLICT (room_id, account_id) DO NOTHING`,
        [input.room, accountId, new Date(now)])).rowCount;
      if (inserted) await touch(db, input.room, now);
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

  async function recoveryApprove(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const now = nowMs();
      const before = await view(db, accountId, input.room,
        ctx, now);
      check(before.state === "active", "unavailable");
      check(before.ownConsent, "unavailable");
      if (before.recoveryReady) return before;
      await db.query(
        `UPDATE orbit_vault_consents SET approved_at=$3
         WHERE room_id=$1 AND account_id=$2`,
        [input.room, accountId, new Date(now)]);
      const after = await view(db, accountId, input.room,
        ctx, now);
      if (after.recoveryApprovals >= ctx.policy.threshold) {
        const until = new Date(now + RECOVERY_MS);
        await db.query(
          `UPDATE orbit_vault_policies
           SET recovery_until=$2, updated_at=$3
           WHERE room_id=$1`,
          [input.room, until, new Date(now)]);
        ctx.policy.recovery_until = until;
        return view(db, accountId, input.room, ctx, now);
      }
      await touch(db, input.room, now);
      return after;
    });
  }

  async function recoveryCancel(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const now = nowMs();
      let inserted = false;
      if (ctx.policy) {
        // B64-A BA64-4: cancelling a recovery that was not
        // open touched updated_at, so any member could
        // keep a stale pending policy un-reaped forever.
        const clearedWindow = !!(await db.query(
          `UPDATE orbit_vault_policies
           SET recovery_until=NULL, updated_at=$2
           WHERE room_id=$1 AND recovery_until IS NOT NULL`,
          [input.room, new Date(now)])).rowCount;
        const clearedApprovals = !!(await db.query(
          `UPDATE orbit_vault_consents SET approved_at=NULL
           WHERE room_id=$1 AND approved_at IS NOT NULL`,
          [input.room])).rowCount;
        if (clearedApprovals && !clearedWindow)
          await touch(db, input.room, now);
        ctx.policy.recovery_until = null;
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
      let inserted = false;
      if (ctx.policy) {
        const removed = !!(await db.query(
          `DELETE FROM orbit_vault_consents
           WHERE room_id=$1 AND account_id=$2`,
          [input.room, accountId])).rowCount;
        // B64-A BA64-4: a member who never consented could
        // void recovery/approvals and touch updated_at by
        // "revoking" nothing. No consent, no effect.
        if (!removed) return view(db, accountId, input.room,
          ctx, now);
        // One-side revoke voids recovery + approvals.
        await db.query(
          `UPDATE orbit_vault_policies
           SET recovery_until=NULL, updated_at=$2
           WHERE room_id=$1`,
          [input.room, new Date(now)]);
        await db.query(
          `UPDATE orbit_vault_consents SET approved_at=NULL
           WHERE room_id=$1`, [input.room]);
        ctx.policy.recovery_until = null;
        const left = await one(db,
          `SELECT count(*)::int AS n FROM orbit_vault_consents
           WHERE room_id=$1`, [input.room]);
        if (left.n === 0) {
          await db.query(
            "DELETE FROM orbit_vault_policies WHERE room_id=$1",
            [input.room]);
          ctx.policy = null;
        }
      }
      return view(db, accountId, input.room, ctx, now);
    });
  }

  return { propose, consent, state, recoveryApprove,
    recoveryCancel, revoke };
}
