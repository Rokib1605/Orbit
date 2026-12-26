// Internal, isolated delivery core. The caller MUST verify the account session
// and device before constructing the principal. No listener, public routes,
// identity enrolment, encryption implementation or real user data in this slice.
import { randomUUID } from "node:crypto";

const uuid = v => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const number = (v, min = 0, max = 2147483647) =>
  Number.isInteger(v) && v >= min && v <= max;
const envelope = v => typeof v === "string" && v.length > 0 && v.length <= 16384 &&
  /^[A-Za-z0-9_-]+$/.test(v) && Buffer.from(v, "base64url").toString("base64url") === v;

export class NetworkFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const check = (condition, code = "invalid_request") => {
  if (!condition) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const selectEvent = `id, room_id AS room, seq, sender,
    device_id AS "deviceId", client_id AS "clientId", revision AS rev,
    envelope, reply, kind, target, created_at AS at`;
const fields = (data, required, optional = []) => {
  check(data && typeof data === "object" && !Array.isArray(data) &&
    required.every(k => Object.hasOwn(data, k)) &&
    Object.keys(data).every(k => required.includes(k) || optional.includes(k)));
};

export function delivery(database, resolve = async (_db, principal) => principal) {
  async function authorize(db, principal, room, write = false) {
    check(uuid(principal?.accountId) && uuid(principal?.deviceId), "sign_in");
    check(uuid(room));
    const device = await one(db, `SELECT id FROM orbit_devices
      WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE`,
      [principal.deviceId, principal.accountId]);
    check(device, "sign_in");
    // B1 (REV-03 review): membership pre-check BEFORE the room lock
    // so a non-member/removed member who knows the room UUID cannot
    // queue on FOR UPDATE ahead of legitimate sends. The pre-check
    // is only a fast reject; membership is re-verified after the
    // lock, which remains the authoritative check.
    const pre = await one(db, `SELECT 1 FROM orbit_members
      WHERE room_id=$1 AND account_id=$2 AND active`, [room, principal.accountId]);
    check(pre, "unavailable");
    const r = await one(db, `SELECT * FROM orbit_rooms
      WHERE id=$1 AND NOT closed ${write ? "FOR UPDATE" : "FOR SHARE"}`, [room]);
    check(r, "unavailable");
    const member = await one(db, `SELECT joined_after FROM orbit_members
      WHERE room_id=$1 AND account_id=$2 AND active`, [room, principal.accountId]);
    check(member, "unavailable");
    return { r, member };
  }

  async function send(credentials, data) {
    return append(credentials, data, "message");
  }

  async function edit(credentials, data) {
    return append(credentials, data, "edit");
  }

  async function deleteMessage(credentials, data) {
    return append(credentials, data, "delete");
  }

  async function heart(credentials, data) {
    fields(data, ["room","rev","clientId","target","active"]);
    const {active,...packet}=data;
    check(typeof active==="boolean");
    return append(credentials,packet,active ? "heart" : "unheart");
  }

  async function append(credentials, data, kind) {
    if (kind === "message") {
      fields(data, ["room", "rev", "clientId", "envelope"], ["reply"]);
    } else if (kind === "edit") {
      fields(data, ["room", "rev", "clientId", "envelope", "target"]);
    } else {
      fields(data, ["room", "rev", "clientId", "target"]);
    }
    const { room, rev, clientId, reply = null, target = null } = data;
    // Markers are synthetic metadata. Never accept user content on these operations.
    const marker = {delete:"dGVsZXRlZA",heart:"aGVhcnQ",unheart:"dW5oZWFydA"};
    const packet = marker[kind] ?? data.envelope;
    check(number(rev, 1) && uuid(clientId) && envelope(packet) &&
      (reply === null || uuid(reply)) &&
      (kind === "message" ? target === null : uuid(target)));
    return database.transaction(async db => {
      const principal = await resolve(db, credentials);
      const { r, member } = await authorize(db, principal, room, true);
      // B-F1: idempotent replay is resolved BEFORE revision and
      // MLS-suspension checks. A send whose response was lost, then
      // retried after a roster change, must return duplicate:true
      // for the original event instead of roster_changed (which
      // pushed clients to mint a new clientId and duplicate).
      // Membership + join floor are already verified by authorize.
      const key = [principal.accountId, clientId];
      const prior = () => one(db, `SELECT ${selectEvent} FROM orbit_events
        WHERE sender=$1 AND client_id=$2`, key);
      const replay = event => {
        check(event.room === room &&
          event.deviceId === principal.deviceId && event.envelope === packet &&
          event.reply === reply && event.kind === kind &&
          event.target === target && event.seq > member.joined_after, "id_conflict");
        return { event, duplicate: true };
      };
      const existing = await prior();
      if (existing) {
        // Replay is only for a revision the client could have seen:
        // the original rev (lost response, roster moved since) or
        // the current rev. A future/bogus rev is a protocol error,
        // not a retry — fail closed. (CI Dart contract exercise
        // asserts roster_changed for rev 9 on a rev-1 room; B-F1
        // replay-before-check initially broke that in both jobs.)
        check(rev <= r.revision, "roster_changed");
        return replay(existing);
      }
      check(r.revision === rev, "roster_changed");
      // Fail closed while an MLS group for this room is suspended
      // (e.g. device revoked, rekey pending): no new message/edit
      // envelopes until the rekey commit clears suspension. Deletes
      // and reactions remain allowed. Rooms without MLS state are
      // unaffected (lab/synthetic path; CP02 gate still applies).
      if (kind === "message" || kind === "edit") {
        const mls = await one(db,
          "SELECT suspended FROM orbit_mls_groups WHERE room_id=$1", [room]);
        check(!mls?.suspended, "unavailable");
      }
      if (reply !== null) {
        check(await one(db, "SELECT id FROM orbit_events WHERE room_id=$1 AND id=$2 AND seq>$3 AND kind='message' AND NOT EXISTS (SELECT 1 FROM orbit_events d WHERE d.room_id=$1 AND d.target=$2 AND d.kind='delete')",
          [room, reply, member.joined_after]), "bad_reply");
      }
      if (kind !== "message") {
        // Any active member may react to a visible message. Only its
        // original author may edit or delete it.
        const original = await one(db,
          "SELECT sender,kind FROM orbit_events WHERE room_id=$1 AND id=$2 AND seq>$3",
          [room, target, member.joined_after]);
        check(original && original.kind === "message", "unavailable");
        if (kind === "edit" || kind === "delete")
          check(original.sender === principal.accountId, "unavailable");
        {
          const deleted = await one(db,
            "SELECT id FROM orbit_events WHERE room_id=$1 AND target=$2 AND kind='delete'",
            [room, target]);
          check(!deleted, "unavailable");
        }
      }
      check(r.last_seq < 2147483647, "room_full");
      const seq = r.last_seq + 1;
      const event = await one(db, `INSERT INTO orbit_events(
        room_id,seq,id,sender,device_id,client_id,revision,envelope,reply,kind,target)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(sender,client_id) DO NOTHING RETURNING ${selectEvent}`,
        [room,seq,randomUUID(),principal.accountId,principal.deviceId,clientId,rev,packet,reply,kind,target]);
      // Cross-room requests with the same ID can race. ON CONFLICT waits
      // for the winning transaction. Never increment the losing room cursor.
      if (!event) {
        const winner = await prior();
        check(winner, "id_conflict");
        return replay(winner);
      }
      await db.query("UPDATE orbit_rooms SET last_seq=$2 WHERE id=$1", [room, seq]);
      return { event, duplicate: false };
    });
  }

  async function sync(credentials, data) {
    fields(data, ["room"], ["after", "limit"]);
    const { room, after = 0, limit = 50 } = data;
    check(number(after) && number(limit, 1, 100));
    return database.transaction(async db => {
      const principal = await resolve(db, credentials);
      const { r, member } = await authorize(db, principal, room);
      check(after <= r.last_seq, "cursor_ahead");
      const floor = member.joined_after, start = Math.max(after, floor);
      const { rows } = await db.query(`SELECT ${selectEvent},
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.target) AS target_seq,
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.reply) AS reply_seq
        FROM orbit_events e WHERE room_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`,
        [room, start, limit]);
      // An edit may be newer than the join floor while its original is not.
      // Preserve sequence continuity without leaking old content or target IDs.
      // B-F3: block means hide. Receipts from blocked pairs and
      // heart/unheart events from a blocked sender are not served
      // to the other party in a shared group (presence/inbox
      // already hide blocked pairs; sync previously leaked read
      // progress and reactions live).
      const { rows: blockedRows } = await db.query(
        `SELECT CASE WHEN actor=$1 THEN target ELSE actor END AS other
         FROM orbit_blocks WHERE actor=$1 OR target=$1`,
        [principal.accountId]);
      const blockedSet = new Set(blockedRows.map((r) => r.other));
      const events = rows.map(({target_seq, reply_seq, ...event}) => {
        if (target_seq !== null && target_seq <= floor)
          return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
        // B-F9: compacted payload (deleted + retention) is a stub.
        if (event.envelope === null)
          return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
        if ((event.kind === "heart" || event.kind === "unheart") &&
            blockedSet.has(event.sender))
          return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
        if (reply_seq !== null && reply_seq <= floor) event.reply = null;
        return event;
      });
      const next = events.at(-1)?.seq ?? start;
      // Include current read progress even when no new event was sent.
      // Hide pre-join reads and never jump past this page.
      const {rows:receipts}=await db.query(`SELECT x.account_id AS "accountId",
          LEAST(x.through,$3::int) AS through
        FROM orbit_receipts x JOIN orbit_members m USING(room_id,account_id)
        LEFT JOIN orbit_chat_prefs p ON p.account_id=x.account_id AND p.room_id=x.room_id
        WHERE x.room_id=$1 AND m.active AND COALESCE(p.read_receipts,true)
          AND LEAST(x.through,$3::int)>GREATEST($2::int,m.joined_after)
          AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
            WHERE (bl.actor=$4 AND bl.target=x.account_id)
               OR (bl.target=$4 AND bl.actor=x.account_id))
        ORDER BY x.account_id`, [room,floor,next,principal.accountId]);
      return { rev: r.revision, floor, events, next, receipts, more: next < r.last_seq };
    });
  }

  async function read(credentials, data) {
    fields(data, ["room", "rev", "through"]);
    const { room, rev, through } = data;
    check(number(rev,1) && number(through,1));
    return database.transaction(async db => {
      const principal = await resolve(db, credentials);
      const { r, member } = await authorize(db, principal, room, true);
      check(r.revision === rev, "roster_changed");
      check(through > member.joined_after && through <= r.last_seq);
      const pref = await one(db, `SELECT read_receipts FROM orbit_chat_prefs
        WHERE account_id=$1 AND room_id=$2`, [principal.accountId, room]);
      const personal = await one(db, `INSERT INTO orbit_private_reads(room_id,account_id,through)
        VALUES($1,$2,$3) ON CONFLICT(room_id,account_id)
        DO UPDATE SET through=GREATEST(orbit_private_reads.through,EXCLUDED.through)
        RETURNING through`, [room, principal.accountId, through]);
      if (pref && !pref.read_receipts) return personal;
      // Publish only the explicitly acknowledged progress, not a later
      // private cursor recorded during a disabled-receipts interval.
      await one(db, `INSERT INTO orbit_receipts(room_id,account_id,through)
        VALUES($1,$2,$3) ON CONFLICT(room_id,account_id)
        DO UPDATE SET through=GREATEST(orbit_receipts.through,EXCLUDED.through)
        RETURNING through`, [room, principal.accountId, through]);
      return personal;
    });
  }

  async function remove(credentials, data) {
    fields(data, ["room", "rev", "member"]);
    const { room, rev, member } = data;
    check(number(rev,1) && uuid(member));
    return database.transaction(async db => {
      const principal = await resolve(db, credentials);
      const { r } = await authorize(db, principal, room, true);
      check(r.revision === rev, "roster_changed");
      check(r.kind === "group" && member !== r.owner &&
        (principal.accountId === r.owner || principal.accountId === member), "unavailable");
      const updated = await one(db, `UPDATE orbit_members SET active=false
        WHERE room_id=$1 AND account_id=$2 AND active RETURNING account_id`, [room, member]);
      check(updated, "unavailable");
      await db.query("DELETE FROM orbit_receipts WHERE room_id=$1 AND account_id=$2", [room,member]);
      const { n } = await one(db, "SELECT count(*)::int AS n FROM orbit_members WHERE room_id=$1 AND active", [room]);
      // B2: a group that drops to 2 members stays open and readable
      // (close only below 2). Previously n<3 permanently destroyed
      // history/sync for the remaining pair when one trio member left.
      const closed = n < 2;
      const row = await one(db, `UPDATE orbit_rooms SET revision=revision+1,closed=$2
        WHERE id=$1 RETURNING revision AS rev,closed`, [room,closed]);
      return row;
    });
  }

  // MB14 backward history pagination. Same join-floor redaction as
  // sync, newest first, cursor is a seq (never a timestamp).
  async function history(credentials, data) {
    fields(data, ["room"], ["before", "limit"]);
    const { room, before = null, limit = 50 } = data;
    check((before === null || number(before, 1)) && number(limit, 1, 100));
    return database.transaction(async db => {
      const principal = await resolve(db, credentials);
      const { r, member } = await authorize(db, principal, room);
      const floor = member.joined_after;
      const upper = before === null ? r.last_seq + 1 : before;
      check(upper <= r.last_seq + 1, "cursor_ahead");
      const { rows } = await db.query(`SELECT ${selectEvent},
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.target) AS target_seq,
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.reply) AS reply_seq
        FROM orbit_events e WHERE room_id=$1 AND seq>$2 AND seq<$3
        ORDER BY seq DESC LIMIT $4`, [room, floor, upper, limit + 1]);
      const more = rows.length > limit;
      const { rows: blockedRows } = await db.query(
        `SELECT CASE WHEN actor=$1 THEN target ELSE actor END AS other
         FROM orbit_blocks WHERE actor=$1 OR target=$1`,
        [principal.accountId]);
      const blockedSet = new Set(blockedRows.map((r) => r.other));
      const page = rows.slice(0, limit).map(({target_seq, reply_seq, ...event}) => {
        if (target_seq !== null && target_seq <= floor)
          return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
        if (event.envelope === null)
          return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
        if ((event.kind === "heart" || event.kind === "unheart") &&
            blockedSet.has(event.sender))
          return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
        if (reply_seq !== null && reply_seq <= floor) event.reply = null;
        return event;
      });
      return { rev: r.revision, floor, events: page,
        nextBefore: more ? page.at(-1).seq : null, more };
    });
  }

  return { send, edit, delete: deleteMessage, heart, sync, history, read, remove };
}
