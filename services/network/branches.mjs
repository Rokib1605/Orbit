// B41-B IQ-09/F07 Parallel Chat: durable branch threads behind
// the existing p3_parallel_chat flag (default OFF in every mode
// incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + explicit :on
// startup-refused in config.mjs). Contract: b3-c-contracts F07.
// 0/56 promoted; flag off = branch ops unavailable, main log
// unchanged, and branches written while the flag was on stay in
// the tables (flag gates the ops, not retention).
//
// A branch is a scoped sub-log anchored to a visible,
// non-deleted parent message, with its own seq order; branch
// activity never touches the main room's last_seq, sync, or
// inbox. Access rule (pinned at build, contract §5.2): the
// caller must be an active member of the open parent room AND
// able to see the anchor (member.joined_after < anchor seq).
// That makes branch membership a subset of room membership at
// creation: a member who joined after the anchor, a removed
// member, and a removed-then-re-added member (joined_after
// resets past the anchor) all get indistinguishable
// `unavailable`, as do unknown/wrong-room branch ids. Under
// P02 each branch becomes its own MLS group; until then branch
// existence/anchor/membership/timing and the lab envelopes are
// server-readable plaintext metadata/content, labelled as such
// and never presented as E2EE. Closing is not deletion and
// never deletes the anchor or main thread; a closed branch
// stays readable by its members, sends fail `unavailable`
// (never fall back to the main thread), and an exact lost-
// response send retry still returns duplicate:true.
// branch_create/branch_send fail closed while the room's MLS
// group is suspended (delivery.mjs message parity);
// list/sync/history/close stay available. No edit/delete/
// heart/reaction/read-receipt ops inside a branch in this
// slice, and no branch title/free text is stored.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const number = (v, min = 0, max = 2147483647) =>
  Number.isInteger(v) && v >= min && v <= max;
const envelopeOk = (v) => typeof v === "string" && v.length > 0 &&
  v.length <= 16384 && /^[A-Za-z0-9_-]+$/.test(v) &&
  Buffer.from(v, "base64url").toString("base64url") === v;
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
// Exact-field validation, snapshotting validated primitives
// before any await (B40-A mood mutation-bypass lesson: caller
// mutation during the resolve await must not retarget a write).
const fields = (data, required, optional = []) => {
  check(data && typeof data === "object" && !Array.isArray(data) &&
    required.every((k) => Object.hasOwn(data, k)) &&
    Object.keys(data).every((k) =>
      required.includes(k) || optional.includes(k)));
  return Object.fromEntries(
    [...required, ...optional].map((k) => [k, data[k]]));
};
// Contract cap: at most 100 open branches per room.
export const BRANCH_OPEN_CAP = 100;
const selectBranch = `b.id AS branch, b.room_id AS room,
  b.anchor_event_id AS anchor, b.created_by AS "createdBy",
  b.revision AS rev, b.closed, b.last_seq AS "lastSeq",
  b.created_at AS at, b.closed_at AS "closedAt"`;
const selectBranchEvent = `id, branch_id AS branch,
  room_id AS room, seq, sender, device_id AS "deviceId",
  client_id AS "clientId", revision AS rev, envelope, reply,
  'message' AS kind, created_at AS at`;

export function branchService(database, resolve) {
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
  // delivery.mjs authorize() parity: live device, membership
  // pre-check before the room lock (a non-member who knows the
  // room UUID cannot queue on FOR UPDATE), membership
  // re-verified after the lock.
  async function authorize(db, principal, room, write = false) {
    check(uuid(principal?.accountId) && uuid(principal?.deviceId),
      "sign_in");
    check(uuid(room));
    const device = await one(db, `SELECT id FROM orbit_devices
      WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE`,
      [principal.deviceId, principal.accountId]);
    check(device, "sign_in");
    const pre = await one(db, `SELECT 1 FROM orbit_members
      WHERE room_id=$1 AND account_id=$2 AND active`,
      [room, principal.accountId]);
    check(pre, "unavailable");
    const r = await one(db, `SELECT * FROM orbit_rooms
      WHERE id=$1 AND NOT closed ${write ? "FOR UPDATE" : "FOR SHARE"}`,
      [room]);
    check(r, "unavailable");
    const member = await one(db, `SELECT joined_after
      FROM orbit_members
      WHERE room_id=$1 AND account_id=$2 AND active`,
      [room, principal.accountId]);
    check(member, "unavailable");
    return { r, member };
  }

  // Branch row + anchor seq, access-checked. Unknown branch,
  // wrong room, and anchor below the caller's join floor are
  // one indistinguishable unavailable.
  async function branchFor(db, room, branch, member) {
    check(uuid(branch));
    const row = await one(db, `SELECT ${selectBranch},
        anchor.seq AS anchor_seq, b.creator_device
      FROM orbit_branches b
      JOIN orbit_events anchor
        ON anchor.room_id=b.room_id AND anchor.id=b.anchor_event_id
      WHERE b.id=$1 AND b.room_id=$2`, [branch, room]);
    check(row && member.joined_after < row.anchor_seq, "unavailable");
    const { anchor_seq, creator_device, ...shape } = row;
    return { row, shape };
  }

  async function notSuspended(db, room) {
    const mls = await one(db,
      "SELECT suspended FROM orbit_mls_groups WHERE room_id=$1",
      [room]);
    check(!mls?.suspended, "unavailable");
  }

  // {room, rev, clientId, anchor} -> {branch, duplicate}
  async function create(access, data) {
    const { room, rev, clientId, anchor } =
      fields(data, ["room", "rev", "clientId", "anchor"]);
    check(number(rev, 1) && uuid(clientId) && uuid(anchor));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { r, member } = await authorize(db, principal, room, true);
      // Idempotent replay before revision/suspension checks
      // (delivery B-F1 parity); a future/bogus rev is a
      // protocol error, not a retry.
      const prior = await one(db, `SELECT ${selectBranch},
          b.creator_device, b.client_id
        FROM orbit_branches b
        WHERE b.created_by=$1 AND b.client_id=$2`,
        [principal.accountId, clientId]);
      if (prior) {
        check(rev <= r.revision, "roster_changed");
        const { creator_device, client_id, ...shape } = prior;
        check(shape.room === room && shape.anchor === anchor &&
          creator_device === principal.deviceId, "id_conflict");
        return { branch: shape, duplicate: true };
      }
      check(r.revision === rev, "roster_changed");
      await notSuspended(db, room);
      const target = await one(db, `SELECT id FROM orbit_events
        WHERE room_id=$1 AND id=$2 AND seq>$3 AND kind='message'
          AND NOT EXISTS (SELECT 1 FROM orbit_events d
            WHERE d.room_id=$1 AND d.target=$2 AND d.kind='delete')`,
        [room, anchor, member.joined_after]);
      check(target, "unavailable");
      // Room FOR UPDATE serializes creates, so the open cap is
      // exact under concurrency.
      const { n } = await one(db, `SELECT count(*)::int AS n
        FROM orbit_branches WHERE room_id=$1 AND NOT closed`,
        [room]);
      check(n < BRANCH_OPEN_CAP, "rate_limited");
      const row = await one(db, `INSERT INTO orbit_branches(
          id, room_id, anchor_event_id, created_by,
          creator_device, client_id, revision)
        VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (created_by, client_id) DO NOTHING
        RETURNING id AS branch, room_id AS room,
          anchor_event_id AS anchor, created_by AS "createdBy",
          revision AS rev, closed, last_seq AS "lastSeq",
          created_at AS at, closed_at AS "closedAt"`,
        [randomUUID(), room, anchor, principal.accountId,
         principal.deviceId, clientId, rev]);
      if (!row) {
        // Cross-room create with the same clientId raced us.
        const winner = await one(db, `SELECT ${selectBranch},
            b.creator_device
          FROM orbit_branches b
          WHERE b.created_by=$1 AND b.client_id=$2`,
          [principal.accountId, clientId]);
        check(winner, "id_conflict");
        const { creator_device, ...shape } = winner;
        check(shape.room === room && shape.anchor === anchor &&
          creator_device === principal.deviceId, "id_conflict");
        return { branch: shape, duplicate: true };
      }
      return { branch: row, duplicate: false };
    });
  }

  // {room} -> {branches, more}: newest first, at most 100,
  // only branches whose anchor the caller can see.
  async function list(access, data) {
    const { room } = fields(data, ["room"]);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { member } = await authorize(db, principal, room);
      const { rows } = await db.query(`SELECT ${selectBranch}
        FROM orbit_branches b
        JOIN orbit_events anchor
          ON anchor.room_id=b.room_id
         AND anchor.id=b.anchor_event_id
        WHERE b.room_id=$1 AND anchor.seq>$2
        ORDER BY b.created_at DESC, b.id DESC LIMIT 101`,
        [room, member.joined_after]);
      return { branches: rows.slice(0, 100), more: rows.length > 100 };
    });
  }

  // {room, branch} -> {branch}: creator or room owner only;
  // already-closed is the desired state and replays unchanged.
  async function close(access, data) {
    const { room, branch } = fields(data, ["room", "branch"]);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { r, member } = await authorize(db, principal, room, true);
      const { shape } = await branchFor(db, room, branch, member);
      check(shape.createdBy === principal.accountId ||
        r.owner === principal.accountId, "unavailable");
      if (shape.closed) return { branch: shape };
      const row = await one(db, `UPDATE orbit_branches
        SET closed=true, closed_at=clock_timestamp()
        WHERE id=$1 AND room_id=$2
        RETURNING id AS branch, room_id AS room,
          anchor_event_id AS anchor, created_by AS "createdBy",
          revision AS rev, closed, last_seq AS "lastSeq",
          created_at AS at, closed_at AS "closedAt"`,
        [branch, room]);
      check(row, "unavailable");
      return { branch: row };
    });
  }

  // {room, branch, rev, clientId, envelope, reply?}
  // -> {event, duplicate}. Reply targets a branch event in
  // the same branch only (bad_reply otherwise).
  async function send(access, data) {
    const snap = fields(data,
      ["room", "branch", "rev", "clientId", "envelope"], ["reply"]);
    const { room, branch, rev, clientId, envelope } = snap;
    const reply = snap.reply ?? null;
    check(number(rev, 1) && uuid(clientId) && envelopeOk(envelope) &&
      (reply === null || uuid(reply)));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { r, member } = await authorize(db, principal, room, true);
      const { shape } = await branchFor(db, room, branch, member);
      const prior = () => one(db,
        `SELECT ${selectBranchEvent} FROM orbit_branch_events
         WHERE sender=$1 AND client_id=$2`,
        [principal.accountId, clientId]);
      const replay = (event) => {
        check(event.room === room && event.branch === branch &&
          event.deviceId === principal.deviceId &&
          event.envelope === envelope && event.reply === reply,
          "id_conflict");
        return { event, duplicate: true };
      };
      const existing = await prior();
      if (existing) {
        check(rev <= r.revision, "roster_changed");
        return replay(existing);
      }
      check(r.revision === rev, "roster_changed");
      check(!shape.closed, "unavailable");
      await notSuspended(db, room);
      if (reply !== null)
        check(await one(db, `SELECT id FROM orbit_branch_events
          WHERE branch_id=$1 AND id=$2`, [branch, reply]),
          "bad_reply");
      check(shape.lastSeq < 2147483647, "room_full");
      const seq = shape.lastSeq + 1;
      const event = await one(db, `INSERT INTO orbit_branch_events(
          branch_id, room_id, seq, id, sender, device_id,
          client_id, revision, envelope, reply)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (sender, client_id) DO NOTHING
        RETURNING ${selectBranchEvent}`,
        [branch, room, seq, randomUUID(), principal.accountId,
         principal.deviceId, clientId, rev, envelope, reply]);
      if (!event) {
        const winner = await prior();
        check(winner, "id_conflict");
        return replay(winner);
      }
      await db.query(
        "UPDATE orbit_branches SET last_seq=$2 WHERE id=$1",
        [branch, seq]);
      return { event, duplicate: false };
    });
  }

  // {room, branch, after?, limit?} -> seq-cursor page, sync
  // parity (cursor_ahead past the branch head).
  async function sync(access, data) {
    const snap = fields(data, ["room", "branch"], ["after", "limit"]);
    const { room, branch } = snap;
    const after = snap.after ?? 0, limit = snap.limit ?? 50;
    check(number(after) && number(limit, 1, 100));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { r, member } = await authorize(db, principal, room);
      const { shape } = await branchFor(db, room, branch, member);
      check(after <= shape.lastSeq, "cursor_ahead");
      const { rows } = await db.query(
        `SELECT ${selectBranchEvent} FROM orbit_branch_events
         WHERE branch_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`,
        [branch, after, limit]);
      const next = rows.at(-1)?.seq ?? after;
      return { branch, room, rev: r.revision, closed: shape.closed,
        events: rows, next, more: next < shape.lastSeq };
    });
  }

  // {room, branch, before?, limit?} -> newest-first page,
  // history parity.
  async function history(access, data) {
    const snap = fields(data, ["room", "branch"], ["before", "limit"]);
    const { room, branch } = snap;
    const before = snap.before ?? null, limit = snap.limit ?? 50;
    check((before === null || number(before, 1)) &&
      number(limit, 1, 100));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { r, member } = await authorize(db, principal, room);
      const { shape } = await branchFor(db, room, branch, member);
      const upper = before === null ? shape.lastSeq + 1 : before;
      check(upper <= shape.lastSeq + 1, "cursor_ahead");
      const { rows } = await db.query(
        `SELECT ${selectBranchEvent} FROM orbit_branch_events
         WHERE branch_id=$1 AND seq<$2 ORDER BY seq DESC LIMIT $3`,
        [branch, upper, limit + 1]);
      const more = rows.length > limit;
      const page = rows.slice(0, limit);
      return { branch, room, rev: r.revision, closed: shape.closed,
        events: page, nextBefore: more ? page.at(-1).seq : null,
        more };
    });
  }

  return { create, list, close, send, sync, history };
}
