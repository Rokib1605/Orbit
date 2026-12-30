// B44-B F30 Since You Left: confirmed-changes digest, behind
// flag f30_since_left (default OFF in every mode incl. lab,
// staging synthetic-ack opt-in only, production/unknown
// forced off in flags.mjs + startup-refused in config.mjs).
// Contract: b5-c-contracts F30. 0/56 promoted.
//
// Confirmed changes only, metadata only: meetup created/
// cancelled, poll closed (result count only, and only while
// the viewer could still read the poll), plan confirmed via
// poll_convert, member joined/left. Never message snippets
// or per-sender counts, typing/presence/availability, RSVP
// identities, meetup titles/locations or poll questions/
// options. There is no meetup-reschedule op (cancel + create
// is two confirmed changes). Rows are server-readable
// plaintext metadata until P03 + P06 -- never present as E2EE,
// and no push preview of digest content exists (P04 wake
// would be content-free only).
//
// The change log (migration 040) is written in the same
// transaction as the change by hooks in meetups/polls/
// relationships/delivery, but only under exact-true wiring
// (sessions f30SinceLeft, server.mjs passes
// enabled("f30_since_left") && enabled("b05")); flag-off
// source ops write nothing here. Deadline-closed polls have
// no writer transaction, so digest_get materialises them
// lazily (bounded, deduped by the partial unique index)
// before reading, in the same transaction.
//
// Cursor: server-issued opaque id bound to the account
// (orbit_digest_cursors); forged/other-account/expired
// cursors collapse to cursor_ahead (409), never a position
// oracle. First digest_get with no cursor and no ack state
// returns empty + a head cursor (no backfill archaeology)
// and records that head as the ack baseline. digest_get
// never acks a page it returned; digest_ack is separate,
// idempotent and never moves backwards, so a crashed render
// loses nothing. Redaction parity at fetch time: rooms the
// viewer left/was removed from or that closed, revision-
// retired meetups/polls (meetup_list/poll_get would hide
// them), minimised polls, changes from before the viewer
// (re)joined the room, and anything by/about an account
// blocked either way are omitted -- with no hidden count or
// other field that would reveal them. The viewer's own
// actions are excluded (already known to them).
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
// B45-A BA45-1: read each input field exactly once into a
// plain snapshot (datekeeper/calls parity). Re-reading
// sinceCursor/cursor after validation let a getter validate
// one cursor and ack/read another, skipping an unseen page;
// a throwing Proxy threw raw instead of invalid_request.
const snap = (fn) => {
  try { return fn(); } catch (error) {
    if (error instanceof NetworkFailure) throw error;
    throw new NetworkFailure("invalid_request");
  }
};
export const DIGEST_PAGE = 100;
export const DIGEST_RETENTION_DAYS = 180;
export const DIGEST_KINDS = Object.freeze([
  "meetup_created", "meetup_cancelled", "poll_closed",
  "plan_confirmed", "member_joined", "member_left"]);

// Same-transaction change-log writer for the source modules.
// Callers gate on their exact-true digestEnabled option; this
// helper itself never decides policy. Idempotent kinds dedupe
// on the partial unique indexes (replays write nothing).
export async function recordDigestChange(db,
  { room, actor, subject, secondary = null, kind, revision,
    at = null }) {
  check(DIGEST_KINDS.includes(kind) && uuid(room) && uuid(actor) &&
    uuid(subject) && (secondary === null || uuid(secondary)) &&
    Number.isInteger(revision) && revision > 0, "unavailable");
  await db.query(
    `INSERT INTO orbit_digest_changes
       (room_id, actor, subject_id, secondary_id, kind,
        room_revision, at)
     VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7, clock_timestamp()))
     ON CONFLICT DO NOTHING`,
    [room, actor, subject, secondary, kind, revision, at]);
}

export function sinceLeftService(database, resolve,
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
    // B65-A BA65-2: shapeless/throwing clock wiring
    // crashed raw; broken clock is NaN -> unavailable
    // (parity with the other B64-B services).
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now), "unavailable");
    return now;
  };
  // Issue (or reuse) the opaque cursor id for one position.
  // Reuse keeps ack responses stable across retries.
  // B45-A BA45-3: reuse refreshed nothing, so a cursor handed
  // back could already be past the 180 d cleanup horizon and
  // be deleted before the client used it (position lost,
  // unacked changes skipped by the re-baseline). Reissue is
  // fresh-dated from the service clock; cursorSeq enforces
  // the same horizon even if cleanup has not run yet, so an
  // expired cursor is cursor_ahead as documented.
  async function issueCursor(db, accountId, seq, now) {
    const existing = await one(db,
      `SELECT id FROM orbit_digest_cursors
       WHERE account_id=$1 AND seq=$2
       ORDER BY created_at, id LIMIT 1`, [accountId, seq]);
    if (existing) {
      await db.query(
        "UPDATE orbit_digest_cursors SET created_at=$2 WHERE id=$1",
        [existing.id, new Date(now)]);
      return existing.id;
    }
    const id = randomUUID();
    await db.query(
      `INSERT INTO orbit_digest_cursors(id, account_id, seq, created_at)
       VALUES($1,$2,$3,$4)`, [id, accountId, seq, new Date(now)]);
    return id;
  }
  async function cursorSeq(db, accountId, cursor, now) {
    // B46-A BA46-4: a cursor minted/refreshed while the clock
    // was stepped forward stayed future-dated after correction
    // and satisfied the 180 d horizon for years (immortal
    // position, cleanup parity broken). Future beyond the
    // 60 s skew the rest of the codebase allows is expired.
    const row = await one(db,
      `SELECT seq FROM orbit_digest_cursors
       WHERE id=$1 AND account_id=$2 AND created_at > $3
         AND created_at <= $4`,
      [cursor, accountId,
       new Date(now - DIGEST_RETENTION_DAYS * 86400_000),
       new Date(now + 60_000)]);
    check(row, "cursor_ahead");
    return Number(row.seq);
  }
  // Deadline-closed polls: no close transaction exists to
  // hook, so materialise bounded batches here. at = the
  // deadline itself; rows already past retention are skipped
  // (they would expire on arrival).
  async function materialiseDeadlinePolls(db, now) {
    // B45-A BA45-2: already-logged deadline polls stay
    // closed_at NULL forever, so without the NOT EXISTS the
    // bounded batch re-selected the same earliest 500 on
    // every get and poll 501+ never materialised. Exclude
    // logged subjects so each batch advances; return the
    // inserted count so a first-call baseline can drain all
    // batches before recording its head (otherwise the tail
    // batch backfills past the baseline on the next get).
    const { rowCount } = await db.query(
      `INSERT INTO orbit_digest_changes
         (room_id, actor, subject_id, kind, room_revision, at)
       SELECT room_id, creator, id, 'poll_closed',
              revision, closes_at
       FROM (SELECT p.room_id, p.creator, p.id, p.revision,
                    p.closes_at
             FROM orbit_polls p
             WHERE p.closed_at IS NULL
               AND p.closes_at IS NOT NULL
               AND p.closes_at <= $1 AND p.closes_at > $2
               AND NOT EXISTS (SELECT 1 FROM orbit_digest_changes dc
                 WHERE dc.kind = 'poll_closed'
                   AND dc.subject_id = p.id)
             ORDER BY p.closes_at, p.id LIMIT 500) due
       ON CONFLICT DO NOTHING`,
      [new Date(now),
       new Date(now - DIGEST_RETENTION_DAYS * 86400_000)]);
    return rowCount ?? 0;
  }

  // {sinceCursor?} -> {changes:[<=100], nextCursor, asOf}
  async function get(access, data = {}) {
    const sinceCursor = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data) &&
        Object.keys(data).every((k) => k === "sinceCursor"));
      const value = data.sinceCursor;
      check(value === undefined || uuid(value));
      return value ?? null;
    });
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const me = principal.accountId;
      let since;
      if (sinceCursor) {
        since = await cursorSeq(db, me, sinceCursor, now);
        await materialiseDeadlinePolls(db, now);
      } else {
        const state = await one(db,
          "SELECT ack_seq FROM orbit_digest_state WHERE account_id=$1",
          [me]);
        if (state) {
          since = Number(state.ack_seq);
          await materialiseDeadlinePolls(db, now);
        } else {
          // BA45-2: drain every due batch before the head is
          // recorded, or the tail backfills past the baseline.
          while ((await materialiseDeadlinePolls(db, now)) >= 500) {}
          // First call: empty + head cursor, no backfill. The
          // baseline is recorded as the ack so an omitted
          // cursor afterwards reads from here, not from a
          // moving head that would swallow confirmed changes.
          const { head } = await one(db,
            `SELECT COALESCE(max(seq),0)::bigint AS head
             FROM orbit_digest_changes`);
          since = Number(head);
          await db.query(
            `INSERT INTO orbit_digest_state(account_id, ack_seq)
             VALUES($1,$2) ON CONFLICT (account_id) DO NOTHING`,
            [me, since]);
          return { changes: [],
            nextCursor: await issueCursor(db, me, since, now),
            asOf: new Date(now) };
        }
      }
      const { rows } = await db.query(`
        SELECT c.seq, c.kind, c.room_id, c.actor, c.subject_id,
               c.secondary_id, c.at,
               m.starts_at AS meetup_starts_at,
               (SELECT count(*)::int FROM orbit_poll_votes v
                 WHERE v.poll_id = c.subject_id) AS result_count
        FROM orbit_digest_changes c
        JOIN orbit_rooms r ON r.id = c.room_id AND NOT r.closed
        JOIN orbit_members vm ON vm.room_id = c.room_id
          AND vm.account_id = $1 AND vm.active
        LEFT JOIN orbit_meetups m ON m.id = c.subject_id
          AND c.kind IN ('meetup_created','meetup_cancelled',
                         'plan_confirmed')
        LEFT JOIN orbit_polls p ON p.id = c.subject_id
          AND c.kind = 'poll_closed'
        LEFT JOIN orbit_polls sp ON sp.id = c.secondary_id
          AND c.kind = 'plan_confirmed'
        WHERE c.seq > $2 AND c.actor <> $1 AND c.at > $3
          AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
            WHERE (bl.actor = $1 AND bl.target = c.actor)
               OR (bl.actor = c.actor AND bl.target = $1))
          AND NOT (c.kind IN ('member_joined','member_left')
            AND EXISTS (SELECT 1 FROM orbit_blocks bl
              WHERE (bl.actor = $1 AND bl.target = c.subject_id)
                 OR (bl.actor = c.subject_id AND bl.target = $1)))
          AND NOT (c.kind = 'member_joined' AND c.subject_id = $1)
          -- B45-A BA45-6: block hiding keyed only on the
          -- actor, so an unblocked owner cancelling/closing/
          -- converting a blocked creator's meetup/poll leaked
          -- its subject, startsAt and resultCount. Hide when
          -- the subject (or plan source poll) creator is
          -- blocked either way, whoever acted.
          AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
            WHERE (m.id IS NOT NULL AND
              ((bl.actor = $1 AND bl.target = m.created_by) OR
               (bl.actor = m.created_by AND bl.target = $1)))
               OR (p.id IS NOT NULL AND
              ((bl.actor = $1 AND bl.target = p.creator) OR
               (bl.actor = p.creator AND bl.target = $1)))
               OR (sp.id IS NOT NULL AND
              ((bl.actor = $1 AND bl.target = sp.creator) OR
               (bl.actor = sp.creator AND bl.target = $1))))
          AND NOT EXISTS (SELECT 1 FROM orbit_digest_changes j
            WHERE j.room_id = c.room_id
              AND j.kind = 'member_joined'
              AND j.subject_id = $1 AND j.seq > c.seq)
          AND (c.kind NOT IN ('meetup_created','meetup_cancelled',
                              'plan_confirmed')
            OR (m.id IS NOT NULL AND m.revision = r.revision))
          AND (c.kind <> 'poll_closed'
            OR (p.id IS NOT NULL AND p.revision = r.revision
                AND p.options IS NOT NULL))
        ORDER BY c.seq LIMIT $4`,
        [me, since,
         new Date(now - DIGEST_RETENTION_DAYS * 86400_000),
         DIGEST_PAGE + 1]);
      const page = rows.slice(0, DIGEST_PAGE);
      const changes = page.map((row) => {
        const change = { kind: row.kind, room: row.room_id,
          actor: row.actor, subject: row.subject_id, at: row.at };
        if (row.meetup_starts_at)
          change.startsAt = row.meetup_starts_at;
        if (row.kind === "poll_closed")
          change.resultCount = row.result_count;
        if (row.kind === "plan_confirmed" && row.secondary_id)
          change.poll = row.secondary_id;
        return change;
      });
      // Advance only to the last returned change: filtered-out
      // rows are rescanned (never counted or revealed), and a
      // concurrent uncommitted lower seq can never be skipped.
      const nextSeq = page.length
        ? Number(page[page.length - 1].seq) : since;
      return { changes,
        nextCursor: await issueCursor(db, me, nextSeq, now),
        asOf: new Date(now) };
    });
  }

  // {cursor} -> {cursor, asOf}; idempotent, never backwards.
  async function ack(access, data) {
    const cursor = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data) &&
        Object.keys(data).length === 1);
      const value = data.cursor;
      check(uuid(value));
      return value;
    });
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const me = principal.accountId;
      const seq = await cursorSeq(db, me, cursor, now);
      const row = await one(db,
        `INSERT INTO orbit_digest_state(account_id, ack_seq)
         VALUES($1,$2)
         ON CONFLICT (account_id) DO UPDATE
           SET ack_seq = GREATEST(orbit_digest_state.ack_seq, $2),
               updated_at = clock_timestamp()
         RETURNING ack_seq`, [me, seq]);
      return { cursor: await issueCursor(db, me,
                 Number(row.ack_seq), now),
               asOf: new Date(now) };
    });
  }

  return { get, ack };
}
