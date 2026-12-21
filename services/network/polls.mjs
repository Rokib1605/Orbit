// B05 group polls: create, vote/change, close (idempotent), results.
// Session-bound like delivery; principal from token resolve.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];

export function polls(database, resolve, clock = Date.now) {
  async function member(db, principal, room) {
    check(uuid(principal?.accountId), "sign_in");
    const m = await one(
      db,
      "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",
      [room, principal.accountId],
    );
    check(m, "unavailable");
  }

  async function results(db, poll) {
    const { rows } = await db.query(
      "SELECT option_index, count(*)::int AS n FROM orbit_poll_votes WHERE poll_id=$1 GROUP BY option_index",
      [poll.id],
    );
    const counts = poll.options.map(() => 0);
    for (const r of rows) counts[r.option_index] = r.n;
    return {
      id: poll.id,
      room: poll.room_id,
      question: poll.question,
      options: poll.options,
      counts,
      closed: poll.closed_at !== null,
      closesAt: poll.closes_at,
    };
  }

  async function create(credentials, data) {
    check(
      data && uuid(data.room) && typeof data.question === "string" &&
        data.question.trim().length >= 1 && data.question.length <= 300 &&
        Array.isArray(data.options) && data.options.length >= 2 &&
        data.options.length <= 8 &&
        data.options.every((o) => typeof o === "string" && o.trim() && o.length <= 80),
    );
    const closesAt = data.closesAt ? new Date(data.closesAt) : null;
    check(!closesAt || closesAt.getTime() > clock());
    return database.transaction(async (db) => {
      const principal = await resolve(db, credentials);
      await member(db, principal, data.room);
      const poll = await one(
        db,
        `INSERT INTO orbit_polls(id,room_id,creator,question,options,closes_at)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [randomUUID(), data.room, principal.accountId, data.question.trim(),
         JSON.stringify(data.options), closesAt],
      );
      return results(db, poll);
    });
  }

  async function vote(credentials, data) {
    check(data && uuid(data.poll) && Number.isInteger(data.option));
    return database.transaction(async (db) => {
      const principal = await resolve(db, credentials);
      const poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR UPDATE", [data.poll]);
      check(poll, "unavailable");
      await member(db, principal, poll.room_id);
      check(
        !poll.closed_at && (!poll.closes_at || +poll.closes_at > clock()),
        "unavailable",
      );
      check(data.option >= 0 && data.option < poll.options.length);
      await db.query(
        `INSERT INTO orbit_poll_votes(poll_id,account_id,option_index) VALUES($1,$2,$3)
         ON CONFLICT(poll_id,account_id) DO UPDATE SET option_index=EXCLUDED.option_index`,
        [poll.id, principal.accountId, data.option],
      );
      return results(db, poll);
    });
  }

  async function close(credentials, data) {
    check(data && uuid(data.poll));
    return database.transaction(async (db) => {
      const principal = await resolve(db, credentials);
      const poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR UPDATE", [data.poll]);
      check(poll, "unavailable");
      await member(db, principal, poll.room_id);
      check(poll.creator === principal.accountId, "unavailable");
      if (!poll.closed_at) {
        const updated = await one(
          db,
          "UPDATE orbit_polls SET closed_at=now() WHERE id=$1 RETURNING *",
          [poll.id],
        );
        return results(db, updated);
      }
      return results(db, poll); // idempotent
    });
  }

  async function get(credentials, data) {
    check(data && uuid(data.poll));
    return database.transaction(async (db) => {
      const principal = await resolve(db, credentials);
      const poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1", [data.poll]);
      check(poll, "unavailable");
      await member(db, principal, poll.room_id);
      return results(db, poll);
    });
  }

  return { create, vote, close, get };
}
