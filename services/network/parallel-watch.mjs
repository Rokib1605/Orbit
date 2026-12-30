// B53-B F17 Parallel Watching: synchronized playback
// state for a room, behind flag f17_parallel_watching
// (default OFF in every mode incl. lab, staging synthetic-
// ack opt-in only, production/unknown forced off in
// flags.mjs + startup-refused in config.mjs). Queue pri
// 16. 0/56 promoted.
//
// The host starts one live session per room naming an
// opaque client-supplied mediaRef (a label/id, never a
// URL the server fetches, never media bytes). Members
// join; only the host controls {playing, positionMs,
// ratePermille} under an expectedVersion guard, members
// poll watch_state and play their OWN lawful copy in
// sync. No streaming, hosting, DRM or rights claim: the
// server cannot supply or verify the media. Session is
// bound to the room roster revision at start (roster
// change retires it), expires after 4 h, host leave ends
// it. mediaRef/playback metadata is server-readable
// plaintext until P01 + P02 (+ P05 if beside a call).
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
export const WATCH_TTL_MS = 4 * 3600000;
// B54-A BA54-4: label parity (fairmeet/datekeeper) --
// isWellFormed (a lone surrogate reached pg as a raw
// encoding error, not invalid_request) and code-point
// length (200 emoji are 200 DB chars, not 400).
const mediaRefOk = (v) => typeof v === "string" &&
  v.isWellFormed() && [...v].length >= 1 &&
  [...v].length <= 200 && v.trim() === v &&
  !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v);

export function parallelWatchService(database, resolve,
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
      new Date(now + WATCH_TTL_MS).getUTCFullYear() <= 9999,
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
  // Lock order: resolve -> room FOR UPDATE -> 129 keyed
  // by room (namespace 246187129, new; 128 touch).
  const lock = (db, room) => db.query(
    "SELECT pg_advisory_xact_lock(246187129, hashtext($1))",
    [room]);

  // B54-A BA54-3: leave is an exit -- it must work after a
  // block closed the direct room (and bumped revision), or
  // the host cannot end the session and it stays live
  // until expiry. Every other op keeps the closed-room
  // refusal and, direct-room, the block refusal (ghost
  // parity; block normally closes the room first).
  async function context(db, principal, room, leave = false) {
    const r = await one(db,
      `SELECT kind, revision FROM orbit_rooms
       WHERE id=$1 ${leave ? "" : "AND NOT closed"}
       FOR UPDATE`, [room]);
    check(r, "unavailable");
    const member = await one(db,
      `SELECT 1 FROM orbit_members
       WHERE room_id=$1 AND account_id=$2 AND active`,
      [room, principal.accountId]);
    check(member, "unavailable");
    if (!leave && r.kind === "direct") {
      const peer = await one(db,
        `SELECT account_id FROM orbit_members
         WHERE room_id=$1 AND active AND account_id<>$2
         LIMIT 1`, [room, principal.accountId]);
      if (peer) {
        const blocked = await one(db,
          `SELECT 1 FROM orbit_blocks
           WHERE (actor=$1 AND target=$2)
              OR (actor=$2 AND target=$1)`,
          [principal.accountId, peer.account_id]);
        check(!blocked, "unavailable");
      }
    }
    return { revision: r.revision };
  }
  // Latest session, lazily ended on expiry/roster change.
  async function live(db, room, revision, now) {
    const row = await one(db,
      `SELECT * FROM orbit_watch_sessions
       WHERE room_id=$1 AND state='live'
       ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      [room]);
    if (!row) return null;
    if (+new Date(row.expires_at) <= now ||
        row.revision !== revision) {
      await db.query(
        `UPDATE orbit_watch_sessions
         SET state='ended', terminal_at=$2
         WHERE id=$1 AND state='live'`,
        [row.id, new Date(now)]);
      return null;
    }
    return row;
  }
  async function shape(db, room, row, duplicate) {
    if (!row) return { room, session: null, host: null,
      mediaRef: null, playing: false, positionMs: 0,
      ratePermille: 1000, version: 0, participants: [],
      expiresAt: null, updatedAt: null,
      ...(duplicate === undefined ? {} : { duplicate }) };
    const { rows } = await db.query(
      `SELECT account_id FROM orbit_watch_participants
       WHERE session_id=$1 ORDER BY joined_at, account_id`,
      [row.id]);
    return { room, session: row.id, host: row.host,
      mediaRef: row.media_ref, playing: row.playing,
      positionMs: Number(row.position_ms),
      ratePermille: row.rate_permille, version: row.version,
      participants: rows.map((r) => r.account_id),
      expiresAt: new Date(row.expires_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      ...(duplicate === undefined ? {} : { duplicate }) };
  }

  async function start(access, data) {
    const input = exact(data,
      ["room", "rev", "clientId", "mediaRef"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      Number.isSafeInteger(input.rev) && input.rev > 0 &&
      mediaRefOk(input.mediaRef));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_watch_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [principal.accountId, input.clientId]);
      if (prior) {
        check(prior.room_id === input.room &&
          prior.revision === input.rev &&
          prior.media_ref === input.mediaRef, "id_conflict");
        const current = await live(db, input.room,
          ctx.revision, now);
        check(current && current.id === prior.id,
          "unavailable");
        return shape(db, input.room, current, true);
      }
      check(input.rev === ctx.revision, "roster_changed");
      check(!(await live(db, input.room, ctx.revision, now)),
        "id_conflict");
      const row = await one(db,
        `INSERT INTO orbit_watch_sessions
           (id, room_id, revision, host, client_id, media_ref,
            playing, position_ms, rate_permille, version,
            state, created_at, expires_at, updated_at)
         VALUES($1,$2,$3,$4,$5,$6,false,0,1000,1,'live',$7,$8,$7)
         RETURNING *`,
        [randomUUID(), input.room, input.rev,
          principal.accountId, input.clientId, input.mediaRef,
          new Date(now), new Date(now + WATCH_TTL_MS)]);
      await db.query(
        `INSERT INTO orbit_watch_participants
           (session_id, account_id, joined_at)
         VALUES($1,$2,$3)`,
        [row.id, principal.accountId, new Date(now)]);
      return shape(db, input.room, row, false);
    });
  }

  async function join(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      // B54-A BA54-5: one clock reading per op -- a second
      // reading let a flipping clock stamp joined_at /
      // updated_at past the session expiry.
      const now = nowMs();
      const row = await live(db, input.room, ctx.revision, now);
      check(row, "unavailable");
      await db.query(
        `INSERT INTO orbit_watch_participants
           (session_id, account_id, joined_at)
         VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
        [row.id, principal.accountId, new Date(now)]);
      return shape(db, input.room, row);
    });
  }

  async function control(access, data) {
    const input = exact(data, ["room", "playing",
      "positionMs", "ratePermille", "expectedVersion"]);
    check(uuidOk(input.room) &&
      typeof input.playing === "boolean" &&
      Number.isSafeInteger(input.positionMs) &&
      input.positionMs >= 0 &&
      input.positionMs <= 12 * 3600000 &&
      Number.isSafeInteger(input.ratePermille) &&
      input.ratePermille >= 250 &&
      input.ratePermille <= 2000 &&
      Number.isSafeInteger(input.expectedVersion) &&
      input.expectedVersion > 0);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const now = nowMs();
      const row = await live(db, input.room, ctx.revision, now);
      check(row && row.host === principal.accountId,
        "unavailable");
      check(row.version === input.expectedVersion,
        "id_conflict");
      const updated = await one(db,
        `UPDATE orbit_watch_sessions
         SET playing=$2, position_ms=$3, rate_permille=$4,
             version=version+1, updated_at=$5
         WHERE id=$1 RETURNING *`,
        [row.id, input.playing, input.positionMs,
          input.ratePermille, new Date(now)]);
      return shape(db, input.room, updated);
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const row = await live(db, input.room, ctx.revision,
        nowMs());
      return shape(db, input.room, row);
    });
  }

  async function leave(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room, true);
      await lock(db, input.room);
      const now = nowMs();
      const peek = await one(db,
        `SELECT id FROM orbit_watch_sessions
         WHERE room_id=$1 AND state='live'
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [input.room]);
      const row = await live(db, input.room, ctx.revision, now);
      if (!row) {
        if (!peek) return { room: input.room, left: false,
          ended: false };
        // live() just retired it (expiry / roster change /
        // block-close): report the ending truthfully and
        // drop the caller's participant row.
        const removed = await one(db,
          `DELETE FROM orbit_watch_participants
           WHERE session_id=$1 AND account_id=$2
           RETURNING account_id`,
          [peek.id, principal.accountId]);
        return { room: input.room, left: !!removed,
          ended: true };
      }
      const removed = await one(db,
        `DELETE FROM orbit_watch_participants
         WHERE session_id=$1 AND account_id=$2
         RETURNING account_id`,
        [row.id, principal.accountId]);
      let ended = false;
      if (row.host === principal.accountId) {
        await db.query(
          `UPDATE orbit_watch_sessions
           SET state='ended', terminal_at=$2
           WHERE id=$1 AND state='live'`,
          [row.id, new Date(now)]);
        ended = true;
      }
      return { room: input.room, left: !!removed, ended };
    });
  }

  return { start, join, control, state, leave };
}
