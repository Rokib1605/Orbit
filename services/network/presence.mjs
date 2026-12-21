// B01 typing + presence: ephemeral, in-memory only, never persisted.
// Visibility is opt-in per account; typing expires after inactivity
// and clears on send/leave/disconnect (caller invokes clear()).
export function presence({ typingTtlMs = 6000, presenceTtlMs = 45000 } = {}) {
  const typing = new Map(); // room -> Map(accountId -> expiresAt)
  const online = new Map(); // accountId -> {expiresAt, visible}

  function setVisible(accountId, visible, now = Date.now()) {
    online.set(accountId, { expiresAt: now + presenceTtlMs, visible });
  }
  function heartbeat(accountId, now = Date.now()) {
    const entry = online.get(accountId);
    if (entry) entry.expiresAt = now + presenceTtlMs;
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
    typing.get(room)?.delete(accountId);
  }
  function typingIn(room, now = Date.now()) {
    const roomMap = typing.get(room);
    if (!roomMap) return [];
    const active = [];
    for (const [accountId, expiresAt] of roomMap) {
      if (expiresAt > now) active.push(accountId);
      else roomMap.delete(accountId);
    }
    return active.sort();
  }
  function disconnect(accountId) {
    online.delete(accountId);
    for (const roomMap of typing.values()) roomMap.delete(accountId);
  }
  return { setVisible, heartbeat, isOnline, setTyping, clearTyping, typingIn, disconnect };
}
