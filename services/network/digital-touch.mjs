// B53-B F16 Digital Touch: mutual-opt-in ephemeral touch
// signals between friends, behind flag f16_digital_touch
// (default OFF in every mode incl. lab, staging synthetic-
// ack opt-in only, production/unknown forced off in
// flags.mjs + startup-refused in config.mjs). Queue pri
// 15. 0/56 promoted.
//
// A touch is a kind (tap/hold/pulse/wave) + intensity
// 1..5, no free text and no media. Both sides must have
// opted in, be friends and not blocked either way; every
// refusal is uniform `unavailable` (no oracle for opt-in,
// friendship or block state), except shape errors and
// same-clientId-different-payload `id_conflict`. Touches
// live 5 minutes in the recipient inbox until acked;
// cleanup deletes expired rows. Opt-in/touch metadata is
// server-readable plaintext until P01 + P02; a touch is
// a signal, never proof the peer felt/saw anything, and
// no haptic delivery is claimed (client renders it).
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
export const TOUCH_TTL_MS = 5 * 60000;
export const TOUCH_KINDS = Object.freeze(
  ["tap", "hold", "pulse", "wave"]);

export function digitalTouchService(database, resolve,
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
      new Date(now + TOUCH_TTL_MS).getUTCFullYear() <= 9999,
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
  // Lock order: resolve -> 128 keyed by account
  // (namespace 246187128, new; 127 teleport). Send locks
  // BOTH accounts in sorted order (B54-A BA54-7): the
  // recipient pending cap was counted under the sender
  // lock only, so concurrent senders could each pass the
  // <100 check and jointly exceed it. Sorted pair order
  // cannot deadlock against optInSet's single lock.
  const lock = (db, account) => db.query(
    "SELECT pg_advisory_xact_lock(246187128, hashtext($1))",
    [account]);
  const lockPair = async (db, x, y) => {
    const [lo, hi] = x < y ? [x, y] : [y, x];
    await lock(db, lo);
    await lock(db, hi);
  };

  async function optInSet(access, data) {
    const input = exact(data, ["on"]);
    check(typeof input.on === "boolean");
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      await lock(db, principal.accountId);
      const now = nowMs();
      await db.query(
        `INSERT INTO orbit_touch_optins(account_id, on_flag,
           updated_at) VALUES($1,$2,$3)
         ON CONFLICT(account_id) DO UPDATE
           SET on_flag=EXCLUDED.on_flag,
               updated_at=EXCLUDED.updated_at`,
        [principal.accountId, input.on, new Date(now)]);
      return { on: input.on };
    });
  }

  async function send(access, data) {
    const input = exact(data,
      ["to", "kind", "intensity", "clientId"]);
    check(uuidOk(input.to) && uuidOk(input.clientId) &&
      TOUCH_KINDS.includes(input.kind) &&
      Number.isSafeInteger(input.intensity) &&
      input.intensity >= 1 && input.intensity <= 5);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      check(input.to !== principal.accountId);
      await lockPair(db, principal.accountId, input.to);
      const prior = await one(db,
        `SELECT id, recipient, kind, intensity, expires_at
         FROM orbit_touches
         WHERE sender=$1 AND client_id=$2 FOR UPDATE`,
        [principal.accountId, input.clientId]);
      if (prior) {
        check(prior.recipient === input.to &&
          prior.kind === input.kind &&
          prior.intensity === input.intensity, "id_conflict");
        return { id: prior.id, to: prior.recipient,
          kind: prior.kind, intensity: prior.intensity,
          expiresAt: new Date(prior.expires_at).toISOString(),
          duplicate: true };
      }
      const [lo, hi] = principal.accountId < input.to
        ? [principal.accountId, input.to]
        : [input.to, principal.accountId];
      const ok = await one(db,
        `SELECT 1 FROM orbit_friends WHERE a=$1 AND b=$2
         AND EXISTS (SELECT 1 FROM orbit_touch_optins
           WHERE account_id=$3 AND on_flag)
         AND EXISTS (SELECT 1 FROM orbit_touch_optins
           WHERE account_id=$4 AND on_flag)
         AND NOT EXISTS (SELECT 1 FROM orbit_blocks
           WHERE (actor=$3 AND target=$4)
              OR (actor=$4 AND target=$3))`,
        [lo, hi, principal.accountId, input.to]);
      check(ok, "unavailable");
      const now = nowMs();
      const pending = await one(db,
        `SELECT count(*)::int AS n FROM orbit_touches
         WHERE recipient=$1 AND acked_at IS NULL
           AND expires_at>$2`,
        [input.to, new Date(now)]);
      check(pending.n < 100, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_touches
           (id, sender, recipient, kind, intensity, client_id,
            created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id, expires_at`,
        [randomUUID(), principal.accountId, input.to,
          input.kind, input.intensity, input.clientId,
          new Date(now), new Date(now + TOUCH_TTL_MS)]);
      return { id: row.id, to: input.to, kind: input.kind,
        intensity: input.intensity,
        expiresAt: new Date(row.expires_at).toISOString(),
        duplicate: false };
    });
  }

  async function inbox(access) {
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const now = nowMs();
      // B54-A BA54-1: opting out withdraws receiving and
      // block means hide (delivery/inbox parity) -- pending
      // touches must not keep surfacing after either. Ack
      // by id stays available as the exit.
      const { rows } = await db.query(
        `SELECT id, sender, kind, intensity, created_at,
                expires_at FROM orbit_touches t
         WHERE t.recipient=$1 AND t.acked_at IS NULL
           AND t.expires_at>$2
           AND EXISTS (SELECT 1 FROM orbit_touch_optins
             WHERE account_id=$1 AND on_flag)
           AND NOT EXISTS (SELECT 1 FROM orbit_blocks
             WHERE (actor=$1 AND target=t.sender)
                OR (actor=t.sender AND target=$1))
         ORDER BY t.created_at, t.id LIMIT 50`,
        [principal.accountId, new Date(now)]);
      return { touches: rows.map((r) => ({
        id: r.id, from: r.sender, kind: r.kind,
        intensity: r.intensity,
        createdAt: new Date(r.created_at).toISOString(),
        expiresAt: new Date(r.expires_at).toISOString(),
      })) };
    });
  }

  async function ack(access, data) {
    const input = exact(data, ["id"]);
    check(uuidOk(input.id));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const row = await one(db,
        `SELECT recipient FROM orbit_touches
         WHERE id=$1 FOR UPDATE`, [input.id]);
      check(row && row.recipient === principal.accountId,
        "unavailable");
      await db.query(
        `UPDATE orbit_touches
         SET acked_at=COALESCE(acked_at, $2) WHERE id=$1`,
        [input.id, new Date(nowMs())]);
      return { id: input.id, acked: true };
    });
  }

  return { optInSet, send, inbox, ack };
}
