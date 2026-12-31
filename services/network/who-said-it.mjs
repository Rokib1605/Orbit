// B55-B F35 Who Said It?: guess-the-author game over
// consent-submitted quotes, behind flag f35_who_said_it
// (default OFF every mode incl. lab, staging synthetic-
// ack opt-in only, production/unknown forced off in
// flags.mjs + startup-refused in config.mjs). Queue
// pri 37. 0/56 promoted.
//
// CONSENT MODEL (hard rule): the server NEVER reads
// message history or message plaintext to source quotes.
// A quote exists only because its author submitted it
// for this session: submit accepts no author field, the
// author is always the session principal, one quote per
// author. Joining is consent to play; leaving withdraws
// an unplayed quote immediately. RESULTS ARE SESSION-
// ONLY: quotes and guesses are deleted at finish, end
// or expiry, and scores are returned only in-session --
// nothing about who said what persists past the game.
// Quote text is server-readable PLAINTEXT until
// P01 + P02; no AI/anonymity claim (the author is hidden
// from players during a round, not from the server).
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
// B56-A BB56-1: isWellFormed + code-point length
// (BB55-1 parity; these validators were written in
// parallel and missed it) -- a lone surrogate was
// stored as a replacement character, and text at the
// DB char_length cap in code points was refused.
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const SAID_TTL_MIN = 300;
export const SAID_TTL_MAX = 7200;
export const SAID_CAP = 16;
export const SAID_MIN_QUOTES = 3;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function whoSaidItService(database, resolve,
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
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + SAID_TTL_MAX * 1000)
        .getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  // Lock order: resolve -> 137 account -> 137 room
  // (namespace 246187137, new; 136 adda switch).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187137, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187137, hashtext($1))",
      [`r:${room}`]);
  };
  const members = async (db, p, room) => {
    const r = await one(db,
      `SELECT id FROM orbit_rooms
       WHERE id=$1 AND kind='group' AND NOT closed`, [room]);
    check(r, "unavailable");
    const rows = (await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`,
      [room])).rows;
    const list = rows.map((m) => m.account_id);
    check(list.includes(p.accountId), "unavailable");
    return list;
  };
  const byId = (db, room, id) => one(db,
    `SELECT * FROM orbit_said_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_said_participants
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const scores = async (db, session) => {
    const rows = (await db.query(
      `SELECT g.guesser AS account,
              count(*)::int AS score
       FROM orbit_said_guesses g
       JOIN orbit_said_quotes q ON q.id = g.quote_id
       WHERE g.session_id=$1 AND g.guess_account = q.author
         AND g.guesser <> q.author
       GROUP BY g.guesser`, [session])).rows;
    const byAccount = new Map(rows.map((r) =>
      [r.account, r.score]));
    const parts = (await db.query(
      `SELECT account_id FROM orbit_said_participants
       WHERE session_id=$1 ORDER BY joined_at, account_id`,
      [session])).rows;
    return parts.map((r) => ({ account: r.account_id,
      score: byAccount.get(r.account_id) ?? 0 }));
  };
  // Terminal transition deletes quotes + guesses first:
  // session-only results never outlive the session.
  const terminate = async (db, row, state, now) => {
    const finalScores = await scores(db, row.id);
    await db.query(
      "DELETE FROM orbit_said_guesses WHERE session_id=$1",
      [row.id]);
    await db.query(
      "DELETE FROM orbit_said_quotes WHERE session_id=$1",
      [row.id]);
    const updated = await one(db,
      `UPDATE orbit_said_sessions
       SET state=$2, phase=NULL, current_quote_id=NULL,
           terminal_at=$3
       WHERE id=$1 AND state IN ('collecting','playing')
       RETURNING *`, [row.id, state, new Date(now)]);
    return { row: updated ?? { ...row, state },
      scores: finalScores };
  };
  const settle = async (db, row, now) => {
    if (!row || !["collecting", "playing"].includes(row.state) ||
        +new Date(row.expires_at) > now) return row;
    return (await terminate(db, row, "expired", now)).row;
  };
  // B56-A BB56-3: as in adda-switch -- a refusal after
  // settle() (non-participant state read, guess/join on
  // an expired session) rolled the expiry back, leaving
  // quotes/guesses at rest past TTL. Pre-settle in its
  // own committed transaction for a caller tied to the
  // row (host, participant or active room member) only.
  const presettle = (access, room, id) =>
    transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, id);
      if (!row ||
          !["collecting", "playing"].includes(row.state))
        return;
      let allowed = row.host === p.accountId ||
        !!(await participant(db, row.id, p.accountId));
      if (!allowed) {
        try { await members(db, p, room); allowed = true; }
        catch { /* foreign: main op refuses uniformly */ }
      }
      if (allowed) await settle(db, row, nowMs());
    });
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, state: row.state,
    phase: row.phase,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function open(access, data) {
    const input = exact(data, ["room", "clientId",
      "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= SAID_TTL_MIN &&
      input.ttlSeconds <= SAID_TTL_MAX);
    const payloadHash = hashOf([input.room,
      input.ttlSeconds]);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_said_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const live = await one(db,
        `SELECT * FROM orbit_said_sessions
         WHERE room_id=$1
           AND state IN ('collecting','playing')
         FOR UPDATE`, [input.room]);
      if (live) {
        const settled = await settle(db, live, now);
        check(!["collecting", "playing"]
          .includes(settled.state), "id_conflict");
      }
      const row = await one(db,
        `INSERT INTO orbit_said_sessions
           (id, room_id, host, client_id, payload_hash,
            state, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,'collecting',$6,$7)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      await db.query(
        `INSERT INTO orbit_said_participants
           (session_id, account_id, client_id, state,
            joined_at)
         VALUES($1,$2,$3,'active',$4)`,
        [row.id, p.accountId, randomUUID(), new Date(now)]);
      return shape(row, false);
    });
  }

  async function join(access, data) {
    const input = exact(data,
      ["room", "session", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      if (own) {
        check(own.state === "active" &&
          ["collecting", "playing"].includes(row.state),
          "unavailable");
        return { room: input.room, session: row.id,
          state: row.state, joined: true, duplicate: true };
      }
      check(row.state === "collecting", "unavailable");
      const reused = await one(db,
        `SELECT session_id FROM orbit_said_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const n = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_said_participants
         WHERE session_id=$1 AND state='active'`, [row.id]);
      check(n.n < SAID_CAP, "rate_limited");
      await db.query(
        `INSERT INTO orbit_said_participants
           (session_id, account_id, client_id, state,
            joined_at)
         VALUES($1,$2,$3,'active',$4)`,
        [row.id, p.accountId, input.clientId,
          new Date(now)]);
      return { room: input.room, session: row.id,
        state: row.state, joined: true, duplicate: false };
    });
  }

  // Own quote only: author is the session principal,
  // never a submitted field, never read from history.
  async function submit(access, data) {
    const input = exact(data,
      ["room", "session", "clientId", "quote"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) && textOk(input.quote, 1, 280));
    const payloadHash = hashOf([input.session, input.quote]);
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.state === "collecting", "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active", "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_said_quotes
         WHERE author=$1 AND client_id=$2`, 
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return { room: input.room, session: row.id,
          submitted: true, duplicate: true };
      }
      const existing = await one(db,
        `SELECT id FROM orbit_said_quotes
         WHERE session_id=$1 AND author=$2`,
        [row.id, p.accountId]);
      check(!existing, "id_conflict");
      await db.query(
        `INSERT INTO orbit_said_quotes
           (id, session_id, author, client_id, quote,
            payload_hash, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), row.id, p.accountId, input.clientId,
          input.quote, payloadHash, new Date(now)]);
      return { room: input.room, session: row.id,
        submitted: true, duplicate: false };
    });
  }

  async function start(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId &&
        row.state === "collecting", "unavailable");
      const quotes = (await db.query(
        `SELECT id FROM orbit_said_quotes
         WHERE session_id=$1 ORDER BY created_seq`,
        [row.id])).rows;
      check(quotes.length >= SAID_MIN_QUOTES, "unavailable");
      const updated = await one(db,
        `UPDATE orbit_said_sessions
         SET state='playing', phase='guessing',
             current_quote_id=$2
         WHERE id=$1 AND state='collecting' RETURNING *`,
        [row.id, quotes[0].id]);
      check(updated, "unavailable");
      return shape(updated);
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active" ||
        (own && !["collecting", "playing"].includes(row.state)),
        "unavailable");
      const parts = (await db.query(
        `SELECT account_id FROM orbit_said_participants
         WHERE session_id=$1 AND state='active'
         ORDER BY joined_at, account_id`, [row.id])).rows
        .map((r) => r.account_id);
      const quotes = (await db.query(
        `SELECT * FROM orbit_said_quotes
         WHERE session_id=$1 ORDER BY created_seq`,
        [row.id])).rows;
      const current = quotes.find(
        (q) => q.id === row.current_quote_id) ?? null;
      let revealed = null, ownGuess = null;
      if (row.state === "playing" && current) {
        const guesses = (await db.query(
          `SELECT guesser, guess_account
           FROM orbit_said_guesses WHERE quote_id=$1`,
          [current.id])).rows;
        ownGuess = guesses.find(
          (g) => g.guesser === p.accountId)
          ?.guess_account ?? null;
        if (row.phase === "revealed")
          revealed = { author: current.author,
            correct: guesses
              .filter((g) => g.guess_account === current.author &&
                g.guesser !== current.author)
              .map((g) => g.guesser),
            scores: await scores(db, row.id) };
      }
      return { room: input.room, session: row.id,
        state: row.state, phase: row.phase,
        participants: parts,
        // B56-A BB56-2: candidates were in submission
        // order, so candidates[round-1] named the
        // current author exactly. Sorted ids carry no
        // submission order.
        candidates: quotes.map((q) => q.author).sort(),
        ownSubmitted: quotes.some(
          (q) => q.author === p.accountId),
        quoteCount: quotes.length,
        round: current
          ? quotes.indexOf(current) + 1 : null,
        totalRounds: quotes.length,
        currentQuote: row.state === "playing" && current
          ? current.quote : null,
        ownGuess, revealed,
        scores: row.state === "playing" &&
          row.phase === "revealed"
          ? revealed.scores : null,
        expiresAt: new Date(row.expires_at).toISOString() };
    });
  }

  async function guess(access, data) {
    const input = exact(data,
      ["room", "session", "clientId", "guess"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) && uuidOk(input.guess));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.state === "playing" &&
        row.phase === "guessing" && row.current_quote_id,
        "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active", "unavailable");
      const candidate = await one(db,
        `SELECT id FROM orbit_said_quotes
         WHERE session_id=$1 AND author=$2`,
        [row.id, input.guess]);
      check(candidate, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_said_guesses
         WHERE guesser=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.quote_id === row.current_quote_id &&
          prior.guess_account === input.guess, "id_conflict");
        return { room: input.room, session: row.id,
          guessed: true, duplicate: true };
      }
      const existing = await one(db,
        `SELECT 1 FROM orbit_said_guesses
         WHERE quote_id=$1 AND guesser=$2`,
        [row.current_quote_id, p.accountId]);
      check(!existing, "id_conflict");
      await db.query(
        `INSERT INTO orbit_said_guesses
           (session_id, quote_id, guesser, client_id,
            guess_account, created_at)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [row.id, row.current_quote_id, p.accountId,
          input.clientId, input.guess, new Date(now)]);
      return { room: input.room, session: row.id,
        guessed: true, duplicate: false };
    });
  }

  async function reveal(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId &&
        row.state === "playing" && row.phase === "guessing",
        "unavailable");
      const current = await one(db,
        `SELECT * FROM orbit_said_quotes WHERE id=$1`,
        [row.current_quote_id]);
      check(current, "unavailable");
      await db.query(
        "UPDATE orbit_said_quotes SET played=true WHERE id=$1",
        [current.id]);
      await db.query(
        `UPDATE orbit_said_sessions SET phase='revealed'
         WHERE id=$1 AND state='playing'`, [row.id]);
      const guesses = (await db.query(
        `SELECT guesser, guess_account
         FROM orbit_said_guesses WHERE quote_id=$1`,
        [current.id])).rows;
      return { room: input.room, session: row.id,
        state: "playing", phase: "revealed",
        author: current.author,
        correct: guesses
          .filter((g) => g.guess_account === current.author &&
            g.guesser !== current.author)
          .map((g) => g.guesser),
        scores: await scores(db, row.id) };
    });
  }

  async function next(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId &&
        row.state === "playing" && row.phase === "revealed",
        "unavailable");
      const upcoming = await one(db,
        `SELECT id FROM orbit_said_quotes
         WHERE session_id=$1 AND NOT played
         ORDER BY created_seq LIMIT 1`, [row.id]);
      if (!upcoming) {
        const done = await terminate(db, row, "finished",
          now);
        return { room: input.room, session: row.id,
          state: "finished", phase: null,
          scores: done.scores };
      }
      await db.query(
        `UPDATE orbit_said_sessions
         SET phase='guessing', current_quote_id=$2
         WHERE id=$1 AND state='playing'`,
        [row.id, upcoming.id]);
      return { room: input.room, session: row.id,
        state: "playing", phase: "guessing", scores: null };
    });
  }

  async function leave(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && ["collecting", "playing"]
        .includes(row.state), "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own, "unavailable");
      if (own.state !== "active")
        return { room: input.room, session: row.id,
          state: row.state, left: false };
      // B56-A BB56-4: host leaving stranded the game --
      // reveal/next/end are host-only, so nobody could
      // advance or close it before expiry. The host's
      // exit is end; refuse leave fail-closed.
      check(row.host !== p.accountId, "unavailable");
      await db.query(
        `UPDATE orbit_said_participants SET state='left'
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      // Withdrawal removes an unplayed own quote at once;
      // if it is the current guessing round, skip it.
      const quote = await one(db,
        `SELECT * FROM orbit_said_quotes
         WHERE session_id=$1 AND author=$2`,
        [row.id, p.accountId]);
      if (quote && !quote.played) {
        const isCurrent = row.current_quote_id === quote.id;
        await db.query(
          "DELETE FROM orbit_said_guesses WHERE quote_id=$1",
          [quote.id]);
        await db.query(
          "DELETE FROM orbit_said_quotes WHERE id=$1",
          [quote.id]);
        if (isCurrent && row.state === "playing") {
          const upcoming = await one(db,
            `SELECT id FROM orbit_said_quotes
             WHERE session_id=$1 AND NOT played
             ORDER BY created_seq LIMIT 1`, [row.id]);
          if (!upcoming) {
            const done = await terminate(db, row,
              "finished", now);
            return { room: input.room, session: row.id,
              state: "finished", left: true,
              scores: done.scores };
          }
          await db.query(
            `UPDATE orbit_said_sessions
             SET phase='guessing', current_quote_id=$2
             WHERE id=$1 AND state='playing'`,
            [row.id, upcoming.id]);
        }
      }
      return { room: input.room, session: row.id,
        state: row.state, left: true };
    });
  }

  async function end(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId, "unavailable");
      if (!["collecting", "playing"].includes(row.state))
        return { room: input.room, session: row.id,
          state: row.state, ended: false, scores: null };
      const done = await terminate(db, row, "ended", now);
      return { room: input.room, session: row.id,
        state: "ended", ended: true, scores: done.scores };
    });
  }

  return { open, join, submit, start, state, guess,
    reveal, next, leave, end };
}
