// B46-B F36 Home Circle: voluntary circle, invite+accept per
// member (nobody added silently, friends only), explicit-tap
// check-in, behind flag f36_home_circle (default OFF in every
// mode incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-refused
// in config.mjs). Contract b5-c-contracts F36. 0/56 promoted.
//
// Never F52 Need Help Now: a missed check-in implies no
// emergency, dispatch or escalation, in code or copy. No
// location field exists in any shape, no free text, no
// streaks/scores/leaderboard/"missed" badge; the view shows
// today's check-ins and "not yet today" neutrally (Asia/Dhaka
// day), history is retained <=30 days then cleanup deletes it,
// and the owner sees no check-in data beyond what members see
// (paused members' data is hidden from everyone). Instant
// leave/pause, no reason asked. Reminder preference is stored
// opt-in only -- no dispatch is wired (push gate), quiet-hours
// suppression belongs to that future dispatch. Labels/status
// are server-readable plaintext metadata until P01 + P06 + #12
// safety-wording promotion.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { parseIsoInstantMs } from "./time.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) { if (e?.code) throw e; check(false); }
};
const exactKeys = (data, keys) => {
  check(data && typeof data === "object" && !Array.isArray(data));
  check(Object.keys(data).every((k) => keys.includes(k)));
};
const labelOk = (v) => typeof v === "string" && v.isWellFormed() &&
  !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v) &&
  [...v].length <= 80 + 32 &&
  [...v.trim()].length >= 1 && [...v.trim()].length <= 80;
export const CIRCLE_MEMBER_CAP = 20;
export const CIRCLE_OWNED_CAP = 20;
export const CHECKIN_STATUSES = Object.freeze(["ok", "busy", "quiet"]);
// Asia/Dhaka is UTC+6 with no DST: Dhaka midnight in epoch ms.
export function dhakaDayStartMs(now) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit",
    day: "2-digit" }).formatToParts(new Date(now));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return Date.UTC(get("year"), get("month") - 1, get("day")) -
    6 * 3600_000;
}

export function homeCircleService(database, resolve, clock = Date.now) {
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
    // B65-A BA65-2: shapeless/throwing clock wiring
    // crashed raw; broken clock is NaN -> unavailable
    // (parity with the other B64-B services).
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now), "unavailable");
    return now;
  };
  const blocked = async (db, x, y) => !!(await one(db,
    `SELECT 1 FROM orbit_blocks
     WHERE (actor=$1 AND target=$2) OR (actor=$2 AND target=$1)`,
    [x, y]));
  // Lock order: resolve -> circle row FOR UPDATE (118 account
  // lock only in create, before any circle row exists).
  async function load(db, id) {
    const circle = await one(db,
      "SELECT * FROM orbit_circles WHERE id=$1 FOR UPDATE", [id]);
    check(circle, "unavailable");
    return circle;
  }
  const memberOf = (db, id, account) => one(db,
    `SELECT * FROM orbit_circle_members
     WHERE circle_id=$1 AND account_id=$2`, [id, account]);
  const pubCircle = (row, state, memberCount) => ({
    id: row.id, label: row.label, owner: row.owner,
    ...(state === undefined ? {} : { state }),
    ...(memberCount === undefined ? {} : { memberCount }),
    createdAt: row.created_at });

  // {label, clientId} -> {circle, duplicate}; owner starts as
  // the sole active member. Deleted-circle replay unavailable.
  async function create(access, data) {
    const input = snap(() => {
      exactKeys(data, ["label", "clientId"]);
      return { label: data.label, clientId: data.clientId };
    });
    check(labelOk(input.label) && uuid(input.clientId));
    const label = input.label.trim().normalize("NFC");
    check([...label].length >= 1 && [...label].length <= 80);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const me = principal.accountId;
      await db.query(
        "SELECT pg_advisory_xact_lock(246187118, hashtext($1))",
        [me]);
      const existing = await one(db,
        `SELECT * FROM orbit_circles
         WHERE owner=$1 AND client_id=$2`, [me, input.clientId]);
      if (existing) {
        check(existing.label === label, "id_conflict");
        return { circle: pubCircle(existing, "active"),
          duplicate: true };
      }
      check(!(await one(db,
        `SELECT 1 FROM orbit_circle_tombstones
         WHERE owner=$1 AND client_id=$2`, [me, input.clientId])),
        "unavailable");
      const { n } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_circles
         WHERE owner=$1`, [me]);
      check(n < CIRCLE_OWNED_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_circles(id, owner, label, client_id)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [randomUUID(), me, label, input.clientId]);
      await db.query(
        `INSERT INTO orbit_circle_members
           (circle_id, account_id, state, joined_at)
         VALUES ($1,$2,'active',clock_timestamp())`, [row.id, me]);
      return { circle: pubCircle(row, "active"), duplicate: false };
    });
  }

  // {id, to} -> {circle}. Owner only; invitee must be a friend,
  // not blocked either way (else unavailable collapse). Cap 20
  // counts owner + invited/active/paused. Re-invite after
  // decline/leave is a fresh invite.
  async function invite(access, data) {
    const input = snap(() => {
      exactKeys(data, ["id", "to"]);
      return { id: data.id, to: data.to };
    });
    check(uuid(input.id) && uuid(input.to));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const me = principal.accountId;
      check(input.to !== me);
      const circle = await load(db, input.id);
      check(circle.owner === me, "unavailable");
      const existing = await memberOf(db, input.id, input.to);
      if (existing && ["active", "paused"].includes(existing.state))
        return { circle: pubCircle(circle) }; // idempotent
      // BA47-3: a still-pending invite is revalidated below
      // (friendship + block), not idempotently re-blessed.
      check(await one(db, `SELECT 1 FROM orbit_friends
          WHERE (a=$1 AND b=$2) OR (a=$2 AND b=$1)`,
          [me, input.to]) && !(await blocked(db, me, input.to)),
        "unavailable");
      const { n } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_circle_members
         WHERE circle_id=$1 AND state<>'declined'`, [input.id]);
      // A revalidated pending invite already holds its slot.
      check(existing?.state === "invited" ||
        n < CIRCLE_MEMBER_CAP, "rate_limited");
      await db.query(
        `INSERT INTO orbit_circle_members(circle_id, account_id, state)
         VALUES ($1,$2,'invited')
         ON CONFLICT (circle_id, account_id) DO UPDATE SET
           state='invited', remind=false,
           updated_at=clock_timestamp()`,
        [input.id, input.to]);
      return { circle: pubCircle(circle) };
    });
  }

  // {id, accept} -> {circle, state}. Invitee only; decline is
  // terminal for that invite and removes it from their list.
  // BA47-3: accept re-checks friends-only (unfriending after
  // the invite voids it); decline always works.
  async function respond(access, data) {
    const input = snap(() => {
      exactKeys(data, ["id", "accept"]);
      return { id: data.id, accept: data.accept };
    });
    check(uuid(input.id) && typeof input.accept === "boolean");
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const circle = await load(db, input.id);
      const mine = await memberOf(db, input.id, principal.accountId);
      if (mine && ((input.accept && mine.state === "active") ||
          (!input.accept && mine.state === "declined")))
        return { circle: pubCircle(circle), state: mine.state };
      check(mine?.state === "invited", "unavailable");
      if (input.accept)
        check(await one(db, `SELECT 1 FROM orbit_friends
            WHERE (a=$1 AND b=$2) OR (a=$2 AND b=$1)`,
            [circle.owner, principal.accountId]) &&
          !(await blocked(db, circle.owner,
            principal.accountId)), "unavailable");
      const state = input.accept ? "active" : "declined";
      await db.query(
        `UPDATE orbit_circle_members SET state=$3,
           joined_at=CASE WHEN $3='active'
             THEN clock_timestamp() ELSE joined_at END,
           updated_at=clock_timestamp()
         WHERE circle_id=$1 AND account_id=$2`,
        [input.id, principal.accountId, state]);
      return { circle: pubCircle(circle), state };
    });
  }

  // {id} -> {}. Instant, no reason, check-ins deleted with the
  // membership. Owner uses circle_delete instead.
  async function leave(access, data) {
    const id = snap(() => { exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const circle = await load(db, id);
      check(circle.owner !== principal.accountId, "unavailable");
      const mine = await memberOf(db, id, principal.accountId);
      check(mine && mine.state !== "declined", "unavailable");
      await db.query(
        `DELETE FROM orbit_circle_checkins
         WHERE circle_id=$1 AND account_id=$2`,
        [id, principal.accountId]);
      await db.query(
        `DELETE FROM orbit_circle_members
         WHERE circle_id=$1 AND account_id=$2`,
        [id, principal.accountId]);
      return {};
    });
  }

  // {id, paused} -> {state}. Paused members vanish from other
  // members' data view (owner still sees the membership state
  // they manage, never check-in data) and cannot check in.
  async function pause(access, data) {
    const input = snap(() => {
      exactKeys(data, ["id", "paused"]);
      return { id: data.id, paused: data.paused };
    });
    check(uuid(input.id) && typeof input.paused === "boolean");
    return transact(async (db) => {
      const principal = await resolve(db, access);
      await load(db, input.id);
      const mine = await memberOf(db, input.id, principal.accountId);
      check(mine && ["active", "paused"].includes(mine.state),
        "unavailable");
      const state = input.paused ? "paused" : "active";
      if (mine.state !== state)
        await db.query(
          `UPDATE orbit_circle_members SET state=$3,
             updated_at=clock_timestamp()
           WHERE circle_id=$1 AND account_id=$2`,
          [input.id, principal.accountId, state]);
      return { state };
    });
  }

  // {id, clientId, status?, clientAt?} -> {checkin, duplicate}.
  // Explicit tap only; status closed enum; clientAt future
  // rejected, backdating clamped to now-1h. Same clientId
  // replay duplicate, different status id_conflict.
  async function checkin(access, data) {
    const input = snap(() => {
      exactKeys(data, ["id", "clientId", "status", "clientAt"]);
      return { id: data.id, clientId: data.clientId,
        status: data.status ?? "ok",
        clientAt: data.clientAt ?? null };
    });
    check(uuid(input.id) && uuid(input.clientId) &&
      CHECKIN_STATUSES.includes(input.status));
    let clientMs = null;
    if (input.clientAt !== null) {
      clientMs = parseIsoInstantMs(input.clientAt);
      check(clientMs !== null);
    }
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      check(clientMs === null || clientMs <= now);
      await load(db, input.id);
      const mine = await memberOf(db, input.id, principal.accountId);
      check(mine?.state === "active", "unavailable");
      const existing = await one(db,
        `SELECT * FROM orbit_circle_checkins
         WHERE circle_id=$1 AND account_id=$2 AND client_id=$3`,
        [input.id, principal.accountId, input.clientId]);
      if (existing) {
        check(existing.status === input.status, "id_conflict");
        return { checkin: { id: existing.id,
          status: existing.status, at: existing.at },
          duplicate: true };
      }
      const at = clientMs === null ? now
        : Math.max(clientMs, now - 3600_000);
      const row = await one(db,
        `INSERT INTO orbit_circle_checkins
           (id, circle_id, account_id, client_id, status, at)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [randomUUID(), input.id, principal.accountId,
         input.clientId, input.status, new Date(at)]);
      return { checkin: { id: row.id, status: row.status,
        at: row.at }, duplicate: false };
    });
  }

  // {id, on} -> {remind}. Stored opt-in only; no dispatch.
  async function remindSet(access, data) {
    const input = snap(() => {
      exactKeys(data, ["id", "on"]);
      return { id: data.id, on: data.on };
    });
    check(uuid(input.id) && typeof input.on === "boolean");
    return transact(async (db) => {
      const principal = await resolve(db, access);
      await load(db, input.id);
      const mine = await memberOf(db, input.id, principal.accountId);
      check(mine && ["active", "paused"].includes(mine.state),
        "unavailable");
      await db.query(
        `UPDATE orbit_circle_members SET remind=$3,
           updated_at=clock_timestamp()
         WHERE circle_id=$1 AND account_id=$2`,
        [input.id, principal.accountId, input.on]);
      return { remind: input.on };
    });
  }

  // BA47-6: memberCount is viewer-scoped -- the owner sees
  // every non-declined membership they manage; anyone else
  // counts only active members visible to them (plus self),
  // so paused/invited/blocked members stay hidden in count too.
  async function list(access) {
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `SELECT c.*, m.state,
           (SELECT count(*)::int FROM orbit_circle_members x
            WHERE x.circle_id=c.id AND x.state<>'declined'
              AND (c.owner=$1 OR x.state='active'
                OR x.account_id=$1)
              AND (c.owner=$1 OR x.account_id=$1 OR NOT EXISTS
                (SELECT 1 FROM orbit_blocks bl
                 WHERE (bl.actor=$1 AND bl.target=x.account_id)
                    OR (bl.actor=x.account_id AND bl.target=$1))))
             AS member_count
         FROM orbit_circles c
         JOIN orbit_circle_members m ON m.circle_id=c.id
         WHERE m.account_id=$1 AND m.state<>'declined'
         ORDER BY c.created_at, c.id LIMIT 100`,
        [principal.accountId]);
      return { circles: rows.map((r) =>
        pubCircle(r, r.state, r.member_count)) };
    });
  }

  // {id} -> {circle, asOf, members}. Active/paused members and
  // owner only. Data rows: active non-paused members (blocked
  // pairs hidden both ways) with today's latest check-in or
  // checkedInToday:false neutrally. Owner additionally sees
  // invited/paused/declined membership states with no data.
  async function view(access, data) {
    const id = snap(() => { exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const me = principal.accountId;
      const now = nowMs();
      const circle = await one(db,
        "SELECT * FROM orbit_circles WHERE id=$1", [id]);
      check(circle, "unavailable");
      const mine = await memberOf(db, id, me);
      check(mine && ["active", "paused"].includes(mine.state),
        "unavailable");
      const dayStartMs = dhakaDayStartMs(now);
      const dayStart = new Date(dayStartMs);
      // BA47-4: today is bounded both ends -- a future-dated
      // check-in (clock stepped forward at tap, then corrected)
      // is not today's, and never shadows the real latest.
      // 60 s skew parity with the digest cursor horizon.
      const { rows } = await db.query(
        `SELECT m.account_id AS id, m.state,
           (SELECT c.status FROM orbit_circle_checkins c
            WHERE c.circle_id=m.circle_id
              AND c.account_id=m.account_id AND c.at>=$2
              AND c.at<$3 AND c.at<=$4
            ORDER BY c.at DESC, c.id DESC LIMIT 1) AS status,
           (SELECT c.at FROM orbit_circle_checkins c
            WHERE c.circle_id=m.circle_id
              AND c.account_id=m.account_id AND c.at>=$2
              AND c.at<$3 AND c.at<=$4
            ORDER BY c.at DESC, c.id DESC LIMIT 1) AS at
         FROM orbit_circle_members m WHERE m.circle_id=$1
         ORDER BY m.account_id`,
        [id, dayStart, new Date(dayStartMs + 86400_000),
         new Date(now + 60_000)]);
      const members = [];
      for (const row of rows) {
        if (row.id !== me && await blocked(db, me, row.id))
          continue;
        if (row.state === "active") {
          members.push({ id: row.id, state: "active",
            checkedInToday: row.at !== null,
            ...(row.at !== null
              ? { status: row.status, at: row.at } : {}) });
        } else if (row.id === me) {
          members.push({ id: row.id, state: row.state });
        } else if (circle.owner === me) {
          members.push({ id: row.id, state: row.state });
        }
      }
      return { circle: pubCircle(circle, mine.state),
        asOf: new Date(now), members };
    });
  }

  // {id} -> {}. Owner only; hard delete (cascade members +
  // check-ins) + tombstone against create replay.
  async function deleteCircle(access, data) {
    const id = snap(() => { exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const circle = await load(db, id);
      check(circle.owner === principal.accountId, "unavailable");
      await db.query(
        `INSERT INTO orbit_circle_tombstones(id, owner, client_id)
         VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [circle.id, circle.owner, circle.client_id]);
      await db.query("DELETE FROM orbit_circles WHERE id=$1", [id]);
      return {};
    });
  }

  return { create, invite, respond, leave, pause, checkin,
    remindSet, list, view, delete: deleteCircle };
}
