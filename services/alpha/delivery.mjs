// Opt-in local lab. The payload is opaque, not proof of encryption.
// Execute all operations inside the identity store's transaction.
import { createHash, randomUUID } from "node:crypto";

const uuid = (v) => typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const sendId = (v) => uuid(v) ||
  (typeof v === "string" && /^[0-9a-f]{32}$/.test(v));

export function installDelivery({ db, get, all, run, check, actor, now, tx }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS alpha_rooms (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL CHECK(kind IN ('direct','group')),
      pair TEXT UNIQUE, rev INTEGER NOT NULL DEFAULT 1,
      seq INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS alpha_members (
      room TEXT NOT NULL REFERENCES alpha_rooms(id), uid TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(room,uid)
    );
    CREATE INDEX IF NOT EXISTS alpha_by_user ON alpha_members(uid,room);
    CREATE TABLE IF NOT EXISTS alpha_events (
      room TEXT NOT NULL REFERENCES alpha_rooms(id), seq INTEGER NOT NULL,
      id TEXT UNIQUE NOT NULL, sender TEXT NOT NULL REFERENCES users(id),
      client_id TEXT NOT NULL, rev INTEGER NOT NULL, payload TEXT NOT NULL,
      reply TEXT REFERENCES alpha_events(id), at INTEGER NOT NULL,
      PRIMARY KEY(room,seq), UNIQUE(sender,client_id)
    );
    CREATE TABLE IF NOT EXISTS alpha_hearts (
      room TEXT NOT NULL, message TEXT NOT NULL REFERENCES alpha_events(id),
      uid TEXT NOT NULL, PRIMARY KEY(room,message,uid),
      FOREIGN KEY(room,uid) REFERENCES alpha_members(room,uid) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS alpha_reads (
      room TEXT NOT NULL, uid TEXT NOT NULL, through INTEGER NOT NULL CHECK(through>0),
      PRIMARY KEY(room,uid),
      FOREIGN KEY(room,uid) REFERENCES alpha_members(room,uid) ON DELETE CASCADE
    );
    -- Retire the old direct thread permanently, even if users reconnect later.
    CREATE TRIGGER IF NOT EXISTS alpha_close_direct AFTER DELETE ON friends
    BEGIN
      UPDATE alpha_rooms SET closed=1, pair=NULL, rev=rev+1
      WHERE pair=OLD.a || ':' || OLD.b;
    END;
  `);

  const members = (room) => all(
    "SELECT uid FROM alpha_members WHERE room=? ORDER BY uid", room,
  ).map((m) => m.uid);
  const roomInfo = (r) => ({
    room: r.id, kind: r.kind, owner: r.owner, members: members(r.id), rev: r.rev, seq: r.seq,
  });
  const memberRoom = (id, uid) => {
    const room = get(
      `SELECT r.* FROM alpha_rooms r JOIN alpha_members m ON r.id=m.room
       WHERE r.id=? AND m.uid=? AND r.closed=0`, id, uid,
    );
    check(room, 403, "unavailable");
    return room;
  };
  const eventFields = "id,room,seq,sender,client_id AS clientId,rev,payload,reply,at";
  function handle(access, data) {
    const { uid, sid } = actor(access);
    const valid = (ok) => check(ok, 400, "invalid_request");
    valid(data && typeof data === "object" && !Array.isArray(data));
    check(data.session === sid, 409, "session_changed");
    const fields = (...allowed) => valid(Object.keys(data).every(
      (k) => k === "op" || k === "session" || allowed.includes(k),
    ));
    const { op, room, rev } = data;
    if (op === "list" || op === "watch") {
      if (op === "watch") {
        fields("stamp");
        valid(typeof data.stamp === "string" && /^[A-Za-z0-9_-]{43}$/.test(data.stamp));
      } else fields();
      const rooms = all(
        `SELECT r.*, COALESCE(me.through,0) AS seen,
                (SELECT COUNT(*) FROM alpha_events e WHERE e.room=r.id AND
                 e.seq>COALESCE(me.through,0) AND e.sender<>?) AS unread
         FROM alpha_rooms r JOIN alpha_members m ON r.id=m.room
         LEFT JOIN alpha_reads me ON me.room=r.id AND me.uid=m.uid
         WHERE m.uid=? AND r.closed=0 ORDER BY r.id`, uid, uid,
      ).map((r) => {
        const people = all(
          `SELECT m.uid, u.alias, COALESCE(a.through,0) AS through
           FROM alpha_members m JOIN users u ON u.id=m.uid
           LEFT JOIN alpha_reads a ON a.room=m.room AND a.uid=m.uid
           WHERE m.room=? ORDER BY m.uid`, r.id,
        );
        const hearts = all(
          "SELECT message,uid FROM alpha_hearts WHERE room=? ORDER BY message,uid", r.id,
        );
        return { hearts, room: r.id, kind: r.kind, owner: r.owner, rev: r.rev, seq: r.seq,
          members: people.map((p) => p.uid), people, seen: r.seen, unread: r.unread };
      });
      // Only a member's own snapshot affects the stamp. Traffic in an
      // unrelated room must neither wake the request nor leak a global count.
      const stamp = createHash("sha256").update(JSON.stringify([uid, rooms])).digest("base64url");
      if (op === "watch" && stamp === data.stamp) return { changed: false, stamp };
      return { rooms, stamp, ...(op === "watch" ? { changed: true } : {}) };
    }
    if (op === "create") {
      fields("members", "room");
      const others = data.members;
      valid(uuid(room) && Array.isArray(others) && others.length >= 1 &&
        others.length <= 31 && others.every(uuid) &&
        new Set([uid, ...others]).size === others.length + 1);
      const ids = [uid, ...others].sort();
      const existing = get("SELECT * FROM alpha_rooms WHERE id=?", room);
      if (existing) {
        check(existing.owner === uid && !existing.closed && existing.rev === 1 &&
          members(room).join() === ids.join(), 409, "room_conflict");
        return roomInfo(existing);
      }
      for (const other of others) {
        check(get("SELECT 1 FROM friends WHERE a=? AND b=?", ...[uid,other].sort()));
      }
      // Do not silently put two blocked people in a new group.
      for (const p of ids) {
        check(!all("SELECT target FROM blocks WHERE actor=?", p)
          .some((b) => ids.includes(b.target)));
      }
      const pair = ids.length === 2 ? ids.join(":") : null;
      if (pair) {
        const direct = get("SELECT * FROM alpha_rooms WHERE pair=?", pair);
        if (direct) return roomInfo(direct);
      }
      run("INSERT INTO alpha_rooms(id,owner,kind,pair) VALUES(?,?,?,?)",
        room, uid, pair ? "direct" : "group", pair);
      for (const id of ids) run("INSERT INTO alpha_members VALUES(?,?)", room, id);
      return roomInfo(memberRoom(room, uid));
    }

    valid(uuid(room));
    const r = memberRoom(room, uid);
    if (op === "sync") {
      fields("room", "after", "limit");
      const { after = 0, limit = 50 } = data;
      valid(Number.isSafeInteger(after) && after >= 0 &&
        Number.isInteger(limit) && limit > 0 && limit <= 100);
      check(after <= r.seq, 409, "cursor_ahead");
      const events = all(
        `SELECT ${eventFields} FROM alpha_events
         WHERE room=? AND seq>? ORDER BY seq LIMIT ?`, room, after, limit,
      );
      const next = events.at(-1)?.seq ?? after;
      return { rev: r.rev, events, next, more: next < r.seq };
    }

    valid(Number.isSafeInteger(rev) && rev > 0);
    check(rev === r.rev, 409, "roster_changed");
    if (op === "heart") {
      fields("room", "rev", "message", "active");
      const { message, active } = data;
      valid(uuid(message) && typeof active === "boolean");
      check(get("SELECT 1 FROM alpha_events WHERE room=? AND id=?", room, message),
        400, "bad_message");
      // A retry sets the same state. Reactions never move the unread cursor.
      if (active) run(
        "INSERT INTO alpha_hearts(room,message,uid) VALUES(?,?,?) ON CONFLICT DO NOTHING",
        room, message, uid,
      );
      else run("DELETE FROM alpha_hearts WHERE room=? AND message=? AND uid=?", room, message, uid);
      return { message, active };
    }
    if (op === "read") {
      fields("room", "rev", "through");
      const { through } = data;
      valid(Number.isSafeInteger(through) && through > 0 && through <= r.seq);
      const row = get(
        `INSERT INTO alpha_reads(room,uid,through) VALUES(?,?,?)
         ON CONFLICT(room,uid) DO UPDATE SET through=max(through,excluded.through)
         RETURNING through`, room, uid, through,
      );
      return { room, through: row.through };
    }
    if (op === "remove") {
      fields("room", "rev", "member");
      const { member } = data;
      valid(uuid(member));
      check(r.kind === "group" && member !== r.owner &&
        (r.owner === uid || member === uid));
      check(run("DELETE FROM alpha_members WHERE room=? AND uid=?", room, member).changes);
      const closed = members(room).length < 3;
      run("UPDATE alpha_rooms SET rev=rev+1,closed=? WHERE id=?", Number(closed), room);
      return { room, rev: rev + 1, closed };
    }

    valid(op === "send");
    fields("room", "rev", "clientId", "reply", "payload");
    const { clientId, payload, reply = null } = data;
    valid(sendId(clientId) && (reply === null || uuid(reply)));
    valid(typeof payload === "string" && payload.length > 0 && payload.length <= 10923 &&
      Buffer.from(payload, "base64url").toString("base64url") === payload);
    if (reply !== null) {
      check(get("SELECT 1 FROM alpha_events WHERE room=? AND id=?", room, reply),
        400, "bad_reply");
    }
    const prior = get(
      `SELECT ${eventFields} FROM alpha_events WHERE sender=? AND client_id=?`, uid, clientId,
    );
    if (prior) {
      check(prior.room === room && prior.rev === rev && prior.payload === payload &&
        prior.reply === reply, 409, "id_conflict");
      return { event: prior };
    }
    const id = randomUUID(), seq = r.seq + 1, at = now();
    // B34-B BD6: now() was stamped unchecked -- a NaN clock
    // bound NULL against at NOT NULL (opaque constraint abort)
    // and a fractional/negative stamp broke ordering. Fail
    // closed before any write, like transfer.mjs nowMs.
    check(Number.isSafeInteger(at) && at >= 0, 500, "unavailable");
    run("UPDATE alpha_rooms SET seq=? WHERE id=?", seq, room);
    run(`INSERT INTO alpha_events(room,seq,id,sender,client_id,rev,payload,reply,at)
         VALUES(?,?,?,?,?,?,?,?,?)`, room, seq, id, uid, clientId, rev, payload, reply, at);
    return { event: { id, room, seq, sender: uid, clientId, rev, payload, reply, at } };
  }
  return (access, data) => tx(() => handle(access, data));
}
