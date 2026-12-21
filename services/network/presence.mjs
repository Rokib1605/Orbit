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

// --- B01 session/device-bound room presence (pure factory above kept) ---
// Signals are tracked per account+device: logout, revocation or
// disconnect of one device clears only that device's signals, never
// another active device's. Visibility is opt-in; blocking hides
// signals in both directions, including shared groups.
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
  const typing = new Map(); // room -> account -> device -> expiresAt
  const online = new Map(); // account -> device -> {visible, expiresAt}

  async function authorizeRoom(db, principal, room) {
    presenceCheck(presenceUuid(room));
    const r = await presenceOne(db,
      "SELECT kind FROM orbit_rooms WHERE id=$1 AND NOT closed FOR SHARE", [room]);
    presenceCheck(r, "unavailable");
    const member = await presenceOne(db,
      "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",
      [room, principal.accountId]);
    presenceCheck(member, "unavailable");
    if (r.kind === "direct") {
      const blocked = await presenceOne(db,
        `SELECT 1 FROM orbit_blocks b
         JOIN orbit_members m ON m.room_id=$1 AND m.active
         WHERE (b.actor=$2 AND b.target=m.account_id)
            OR (b.target=$2 AND b.actor=m.account_id) LIMIT 1`,
        [room, principal.accountId]);
      presenceCheck(!blocked, "unavailable");
    }
    return r.kind;
  }

  async function setPresence(access, data) {
    presenceCheck(data && typeof data.visible === "boolean" &&
      Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      if (!online.has(principal.accountId)) online.set(principal.accountId, new Map());
      online.get(principal.accountId).set(principal.deviceId, {
        visible: data.visible, expiresAt: clock() + presenceTtlMs,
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
      const roomMap = typing.get(data.room);
      if (!roomMap.has(principal.accountId)) roomMap.set(principal.accountId, new Map());
      roomMap.get(principal.accountId).set(
        principal.deviceId, clock() + typingTtlMs);
      return {};
    });
  }

  async function clearTyping(access, data) {
    presenceCheck(data && presenceUuid(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await authorizeRoom(db, principal, data.room);
      typing.get(data.room)?.get(principal.accountId)?.delete(principal.deviceId);
      return {};
    });
  }

  async function roomState(access, data) {
    presenceCheck(data && presenceUuid(data.room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await authorizeRoom(db, principal, data.room);
      const now = clock();
      const { rows: members } = await db.query(
        "SELECT account_id FROM orbit_members WHERE room_id=$1 AND active",
        [data.room]);
      const memberIds = new Set(members.map((m) => m.account_id));
      const { rows: blocks } = await db.query(
        `SELECT actor,target FROM orbit_blocks
         WHERE actor=$1 OR target=$1`, [principal.accountId]);
      const blockedIds = new Set(blocks.map((b) =>
        b.actor === principal.accountId ? b.target : b.actor));
      const deviceActive = async (accountId, deviceId) => Boolean(
        await presenceOne(db,
          `SELECT 1 FROM orbit_devices WHERE id=$1 AND account_id=$2
           AND revoked_at IS NULL`, [deviceId, accountId]));

      const typingNow = [];
      const roomMap = typing.get(data.room) ?? new Map();
      for (const [accountId, devices] of roomMap) {
        if (!memberIds.has(accountId)) { roomMap.delete(accountId); continue; }
        let live = false;
        for (const [deviceId, expiresAt] of devices) {
          if (expiresAt <= now || !(await deviceActive(accountId, deviceId))) {
            devices.delete(deviceId);
          } else live = true;
        }
        if (live && accountId !== principal.accountId &&
            !blockedIds.has(accountId)) typingNow.push(accountId);
      }
      const onlineNow = [];
      for (const accountId of memberIds) {
        if (blockedIds.has(accountId)) continue;
        const devices = online.get(accountId);
        if (!devices) continue;
        let live = false;
        for (const [deviceId, entry] of devices) {
          if (entry.expiresAt <= now ||
              !(await deviceActive(accountId, deviceId))) {
            devices.delete(deviceId);
          } else if (entry.visible) live = true;
        }
        if (live) onlineNow.push(accountId);
      }
      return { typing: typingNow.sort(), online: onlineNow.sort() };
    });
  }

  // Clear one device's signals (logout/revocation/disconnect).
  function disconnect(accountId, deviceId) {
    if (deviceId) {
      online.get(accountId)?.delete(deviceId);
      for (const roomMap of typing.values()) {
        roomMap.get(accountId)?.delete(deviceId);
      }
    } else {
      online.delete(accountId);
      for (const roomMap of typing.values()) roomMap.delete(accountId);
    }
  }
  // Remove expired signals and prune empty maps so idle rooms and
  // accounts do not accumulate. Returns entries removed.
  function sweep(now = clock()) {
    let removed = 0;
    for (const [accountId, devices] of online) {
      for (const [deviceId, entry] of devices)
        if (entry.expiresAt <= now) { devices.delete(deviceId); removed++; }
      if (!devices.size) online.delete(accountId);
    }
    for (const [room, roomMap] of typing) {
      for (const [accountId, devices] of roomMap) {
        for (const [deviceId, expiresAt] of devices)
          if (expiresAt <= now) { devices.delete(deviceId); removed++; }
        if (!devices.size) roomMap.delete(accountId);
      }
      if (!roomMap.size) typing.delete(room);
    }
    return removed;
  }
  return { setPresence, setTyping, clearTyping, roomState, disconnect, sweep };
}
