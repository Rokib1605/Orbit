// B01 typing + presence: ephemeral, in-memory only, never persisted.
// Visibility is opt-in per account; typing expires after inactivity
// and clears on send/leave/disconnect (caller invokes clear()).
export function presence({ typingTtlMs = 6000, presenceTtlMs = 45000 } = {}) {
  const typing = new Map(); // room -> Map(accountId -> expiresAt)
  const online = new Map(); // accountId -> {expiresAt, visible}

  function setVisible(accountId, visible, now = Date.now()) {
    if (visible !== true) online.delete(accountId);
    else online.set(accountId, { expiresAt: now + presenceTtlMs, visible });
  }
  function heartbeat(accountId, now = Date.now()) {
    const entry = online.get(accountId);
    if (entry && entry.expiresAt > now) entry.expiresAt = now + presenceTtlMs;
    else online.delete(accountId);
  }
  function isOnline(accountId, now = Date.now()) {
    const entry = online.get(accountId);
    // Hidden or expired users never appear online from a cached session.
    return !!entry && entry.visible && entry.expiresAt > now;
  }
  function setTyping(room, accountId, now = Date.now()) {
    if (!typing.has(room)) typing.set(room, new Map());
    typing.get(room).set(accountId, now + typingTtlMs);
  }
  function clearTyping(room, accountId) {
    const entries=typing.get(room);
    if (entries?.delete(accountId) && !entries.size) typing.delete(room);
  }
  function typingIn(room, now = Date.now()) {
    const roomMap = typing.get(room);
    if (!roomMap) return [];
    const active = [];
    for (const [accountId, expiresAt] of roomMap) {
      if (expiresAt > now) active.push(accountId);
      else roomMap.delete(accountId);
    }
    if (!roomMap.size) typing.delete(room);
    return active.sort();
  }
  function disconnect(accountId) {
    online.delete(accountId);
    for (const room of typing.keys()) clearTyping(room,accountId);
  }
  return { setVisible, heartbeat, isOnline, setTyping, clearTyping, typingIn, disconnect };
}

// --- B01 session-bound room presence (appended; pure factory above kept) ---
import { NetworkFailure as PresenceFailure } from "./delivery.mjs";
const presenceUuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const presenceCheck = (c, code = "invalid_request") => {
  if (!c) throw new PresenceFailure(code);
};
const presenceOne = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];

export function presenceService(database, resolve, clock = Date.now, {
  typingTtlMs = 6000,
  presenceTtlMs = 45000,
} = {}) {
  const typing = new Map();
  const online = new Map();
  async function authorizeRoom(db, principal, room) {
    presenceCheck(presenceUuid(room));
    const r = await presenceOne(db,
      "SELECT kind FROM orbit_rooms WHERE id=$1 AND NOT closed", [room]);
    presenceCheck(r, "unavailable");
    const member = await presenceOne(db,
      "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",
      [room, principal.accountId]);
    presenceCheck(member, "unavailable");
    return r.kind;
  }
  async function setPresence(access, data) {
    presenceCheck(data && typeof data.visible === "boolean" &&
      Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      online.set(principal.accountId, {
        expiresAt: clock() + presenceTtlMs, visible: data.visible,
      });
      return { visible: data.visible };
    });
  }
  async function setTyping(access, data) {
    presenceCheck(data && presenceUuid(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await authorizeRoom(db, principal, data.room);
      if (!typing.has(data.room)) typing.set(data.room, new Map());
      typing.get(data.room).set(principal.accountId, clock() + typingTtlMs);
      return {};
    });
  }
  async function clearTyping(access, data) {
    presenceCheck(data && presenceUuid(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await authorizeRoom(db, principal, data.room);
      typing.get(data.room)?.delete(principal.accountId);
      return {};
    });
  }
  async function roomState(access, data) {
    presenceCheck(data && presenceUuid(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await authorizeRoom(db, principal, data.room);
      const now = clock();
      const roomMap = typing.get(data.room) ?? new Map();
      const typingNow = [];
      for (const [accountId, expiresAt] of roomMap) {
        if (expiresAt <= now) { roomMap.delete(accountId); continue; }
        const stillMember = await presenceOne(db,
          `SELECT 1 FROM orbit_members m
           JOIN orbit_devices d ON d.account_id=m.account_id
             AND d.revoked_at IS NULL
           WHERE m.room_id=$1 AND m.account_id=$2 AND m.active LIMIT 1`,
          [data.room, accountId]);
        if (!stillMember) { roomMap.delete(accountId); continue; }
        if (accountId !== principal.accountId) typingNow.push(accountId);
      }
      const { rows: members } = await db.query(
        "SELECT account_id FROM orbit_members WHERE room_id=$1 AND active",
        [data.room]);
      const onlineNow = members.map((m) => m.account_id).filter((id) => {
        const entry = online.get(id);
        return entry && entry.visible && entry.expiresAt > now;
      }).sort();
      return { typing: typingNow.sort(), online: onlineNow };
    });
  }
  function disconnect(accountId) {
    online.delete(accountId);
    for (const roomMap of typing.values()) roomMap.delete(accountId);
  }
  return { setPresence, setTyping, clearTyping, roomState, disconnect };
}
