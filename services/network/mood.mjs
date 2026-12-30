// B39-B IQ-09/F20 Mood-Based Chat: durable user-chosen
// appearance preference sync, behind flag f20_mood (default OFF
// in every mode incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-refused
// in config.mjs). Contract: b3-c-contracts F20. 0/56 promoted.
//
// User-chosen only. No inference of any kind: no sentiment,
// typing, usage, or biometric signal is read here, and mood
// affects appearance only -- never content, ordering, delivery,
// notifications, or who can contact whom. It is NOT F09 Social
// Battery (availability.mjs) and must not be repurposed as one.
//
// Scopes: "self" = my appearance everywhere (one row per
// account); "chat" = my view of one room (one row per
// account+room), never imposed on or visible to other members
// (no room_state/presence exposure; mood_list returns only the
// caller's own rows). Precedence chat > self > "default" is
// resolved client-side from mood_list. Clearing = setting
// "default": the row is kept (version keeps advancing) so a
// stale device cannot resurrect a cleared mood by replaying an
// old expectedVersion against a deleted row.
//
// Server-visible metadata, named honestly: mood enum + scope +
// room + timestamps, plaintext-labelled until the P01 +
// metadata-leakage review gates pass. No history/analytics:
// overwrite in place, version counter only. A client-only
// (unsynced) mood remains the default until the user opts into
// sync (flag off = ops unavailable, no error wall client-side).
import { NetworkFailure } from "./delivery.mjs";

export const MOODS = Object.freeze(
  ["calm", "bright", "focus", "night", "default"]);
const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
// Chat-scope rows retained after leaving a room (b07 prefs
// parity) still count, so cap stored chat rows per account;
// re-setting an existing row stays allowed at cap.
export const MOOD_CHAT_CAP = 1000;

export function moodService(database, resolve) {
  // B57-C: database.transaction was re-read per op, so
  // swapping it after wiring retargeted every op (verified
  // EVIL; sessions passes a frozen facade, direct
  // construction must pin too -- delivery/invisible-call
  // parity), and shapeless database/resolve crashed raw.
  // Pin transaction (intrinsic bind) + resolve exactly
  // once; shapeless wiring refuses pinned.
  let pinnedTx = null;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  async function member(db, principal, room) {
    const row = await one(
      db,
      `SELECT 1 FROM orbit_members m JOIN orbit_rooms r ON r.id=m.room_id
       WHERE m.room_id=$1 AND m.account_id=$2 AND m.active AND NOT r.closed FOR UPDATE OF r`,
      [room, principal.accountId],
    );
    check(row, "unavailable");
  }

  // {scope:"self"|"chat", room?, mood, expectedVersion?}
  // room required iff scope "chat", forbidden iff "self".
  // Returns {scope, room, mood, version} (room null for self).
  async function set(access, data) {
    check(data && typeof data === "object" && !Array.isArray(data));
    check(data.scope === "self" || data.scope === "chat");
    check(MOODS.includes(data.mood));
    if (data.scope === "chat") check(uuid(data.room));
    else check(data.room === undefined);
    check(data.expectedVersion === undefined ||
      (Number.isInteger(data.expectedVersion) && data.expectedVersion >= 0));
    // B40-A: snapshot validated fields once (availability B39-A
    // parity). Re-reading data.* inside the transaction after
    // the resolve await let caller mutation retarget
    // scope/mood or erase an expectedVersion conflict.
    const scope = data.scope, mood = data.mood,
      expectedVersion = data.expectedVersion;
    const room = scope === "chat" ? data.room : null;
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      // Chat-scope set requires active membership of an open
      // room (b07 parity); non-member/closed/unknown room are
      // indistinguishable unavailable.
      if (room !== null) await member(db, principal, room);
      // Serialize this account's mood mutations (namespace
      // 246187114, new; lock order resolve -> room -> 114, and
      // no other path takes 114, so no lock cycle). This makes
      // first-row insert, the chat cap, and expectedVersion
      // exact under concurrent devices.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187114, hashtext($1))",
        [principal.accountId]);
      const existing = await one(
        db,
        `SELECT mood, version FROM orbit_mood_prefs
         WHERE account_id=$1 AND scope=$2 AND room_id IS NOT DISTINCT FROM $3
         FOR UPDATE`,
        [principal.accountId, scope, room],
      );
      const currentMood = existing?.mood ?? "default";
      const currentVersion = existing?.version ?? 0;
      // No-op set (incl. a fresh "default" with no row) is an
      // idempotent replay: return stored state unchanged,
      // whatever expectedVersion it carried (chat-controls
      // AH6/AY3 parity), so a lost-response retry never
      // id_conflicts and never bumps other devices' version.
      if (mood === currentMood)
        return { scope, room, mood: currentMood,
          version: currentVersion };
      if (expectedVersion !== undefined &&
          expectedVersion !== currentVersion)
        throw new NetworkFailure("id_conflict");
      if (!existing && room !== null) {
        const { n } = await one(db,
          `SELECT count(*)::int AS n FROM orbit_mood_prefs
           WHERE account_id=$1 AND scope='chat'`,
          [principal.accountId]);
        check(n < MOOD_CHAT_CAP, "rate_limited");
      }
      const row = existing
        ? await one(db,
          `UPDATE orbit_mood_prefs
           SET mood=$4, version=version+1,
               updated_at=clock_timestamp()
           WHERE account_id=$1 AND scope=$2
             AND room_id IS NOT DISTINCT FROM $3
           RETURNING mood, version`,
          [principal.accountId, scope, room, mood])
        : await one(db,
          `INSERT INTO orbit_mood_prefs(account_id,scope,room_id,mood,version)
           VALUES($1,$2,$3,$4,1) RETURNING mood, version`,
          [principal.accountId, scope, room, mood]);
      return { scope, room, mood: row.mood,
        version: row.version };
    });
  }

  // Own rows only. Chat rows for rooms the account left (or
  // that closed) stop being listed (b07 list-join parity); the
  // row itself is retained and counted in privacy previews.
  // self defaults to {mood:"default",version:0} with no row.
  async function list(access) {
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      const self = await one(db,
        `SELECT mood, version FROM orbit_mood_prefs
         WHERE account_id=$1 AND scope='self'`,
        [principal.accountId]);
      const { rows } = await db.query(
        `SELECT p.room_id AS room, p.mood, p.version
         FROM orbit_mood_prefs p
         JOIN orbit_rooms r ON r.id=p.room_id AND NOT r.closed
         JOIN orbit_members m ON m.room_id=p.room_id
           AND m.account_id=p.account_id AND m.active
         WHERE p.account_id=$1 AND p.scope='chat'
         ORDER BY p.updated_at DESC, p.room_id`,
        [principal.accountId]);
      return {
        self: { mood: self?.mood ?? "default",
          version: self?.version ?? 0 },
        chats: rows,
      };
    });
  }

  return { set, list };
}
