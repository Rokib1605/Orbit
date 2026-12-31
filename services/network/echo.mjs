// B49-B F46 Daily Echo: one prompt per Asia/Dhaka day per
// group room, others' answers unlock only after own submission,
// behind flag f46_daily_echo (default OFF in every mode incl.
// lab, staging synthetic-ack opt-in only, production/unknown
// forced off in flags.mjs + startup-refused in config.mjs).
// Contract b6-c-contracts section 4. 0/56 promoted.
//
// Prompt source is the pinned server-seeded closed list below
// (BN+EN paired reviewed copy, no user-generated prompts, no
// AI generation), chosen deterministically per room-day so
// every member of the circle sees the same prompt and no
// prompt table exists. echo_today serves prompt + own state
// and NOTHING about others: no count, no names, no "3 friends
// answered" (a count is an oracle and a pressure surface).
// echo_answers is unavailable until the caller has a live
// submission today in that room+revision, with the same code
// as non-member/closed/retired revision, so unlock state is
// not probeable. Answers bind to room revision like polls: a
// roster change retires the day's echo for the new roster,
// later joiners never read pre-join answers, removed members
// lose read immediately. Block hides both ways in the list.
// One answer per account per room-revision-day, no edit in v1:
// same-clientId replay is idempotent, a distinct second submit
// is id_conflict. Author delete (echo_delete, own only,
// idempotent) nulls the text immediately and keeps a tombstone
// so delete cannot become an edit or keep the unlock for free:
// the author re-locks, others who already unlocked keep theirs
// (their own submission still stands). Prompt day is the
// server Dhaka date; a queued submit whose optional clientAt
// (pinned field, pulse/focus parity) falls on an earlier Dhaka
// date is id_conflict visibly, never back-dated. Text-only v1
// (media is P04). Answers are content: server-readable
// plaintext in lab only, P02 hard gate, never production
// plaintext; rows deleted after 30 days (cleanup.mjs echo).
import { createHash, randomUUID } from "node:crypto";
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
// House text grammar (polls pattern): NFC, trimmed non-empty,
// length-capped in code points, no control/Cf characters.
const text = (v, max) => typeof v === "string" &&
  v.trim().length > 0 && [...v].length <= max &&
  v.isWellFormed() && !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v);
const FUTURE_MS = 5 * 60000;

// Closed prompt list, BN+EN paired. Friendship-first, no
// dating/couple framing, no health/mood/honesty inference, no
// location. Wording is copy; ids are stable for clients.
export const ECHO_PROMPTS = Object.freeze([
  { id: "echo-01",
    bn: "আজ বন্ধুদের সঙ্গে কোন ছোট মুহূর্তটা তোমাকে হাসিয়েছে?",
    en: "What small moment with friends made you smile today?" },
  { id: "echo-02",
    bn: "এই সপ্তাহে কোন খাবারটা আবার খেতে ইচ্ছে করছে?",
    en: "What food do you want to eat again this week?" },
  { id: "echo-03",
    bn: "বন্ধুদের সঙ্গে শেষ আড্ডার সবচেয়ে মজার কথা কোনটা?",
    en: "What was the funniest line from your last adda?" },
  { id: "echo-04",
    bn: "আজ কোন গানটা বারবার শুনতে ইচ্ছে করছে?",
    en: "Which song do you keep wanting to hear today?" },
  { id: "echo-05",
    bn: "ছোটবেলার কোন খেলাটা এখনো খেলতে ইচ্ছে করে?",
    en: "Which childhood game do you still want to play?" },
  { id: "echo-06",
    bn: "এই মাসে বন্ধুদের নিয়ে কোথায় ঘুরতে যেতে চাও?",
    en: "Where do you want to go with friends this month?" },
  { id: "echo-07",
    bn: "আজ কারো কোন ছোট সাহায্য তোমার কাজে লেগেছে?",
    en: "Whose small help made your day easier today?" },
  { id: "echo-08",
    bn: "বৃষ্টির দিনে তোমার প্রিয় কাজ কোনটা?",
    en: "What is your favourite thing to do on a rainy day?" },
  { id: "echo-09",
    bn: "কোন বই বা সিনেমা বন্ধুদের দেখতে/পড়তে বলবে?",
    en: "Which book or film would you tell friends to try?" },
  { id: "echo-10",
    bn: "আজ শেখা নতুন কোনো জিনিস শেয়ার করো।",
    en: "Share one new thing you learned today." },
  { id: "echo-11",
    bn: "চায়ের আড্ডায় তুমি কোন পক্ষে — দুধ চা না লাল চা?",
    en: "At a tea adda, which side are you: milk tea or red tea?" },
  { id: "echo-12",
    bn: "বন্ধুদের সঙ্গে তোলা প্রিয় ছবিটার গল্প বলো।",
    en: "Tell the story of your favourite photo with friends." },
].map((p) => Object.freeze(p)));

function dhakaDate(ms) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit",
    day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
// Deterministic per room-day: same circle, same prompt; no
// server state, no per-user personalisation/inference.
function promptFor(room, date) {
  const digest = createHash("sha256")
    .update(`${room}:${date}`).digest();
  return ECHO_PROMPTS[digest.readUInt32BE(0) % ECHO_PROMPTS.length];
}

export function echoService(database, resolve, clock = Date.now) {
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
    // B50-A BA50-2 (pulse BA49-2 parity): a throwing/absurd
    // clock (or one outside the YYYY-MM-DD Dhaka range the
    // wire/pg date shape pins) fails closed unavailable,
    // never a raw Intl RangeError or a non-canonical date
    // string reaching ::date.
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      /^\d{4}-\d{2}-\d{2}$/.test(dhakaDate(now)), "unavailable");
    return now;
  };
  // B50-A BA50-2 (pulse BA49-3 parity): snapshot the
  // principal once -- a flipping accountId getter must not
  // pass the membership check as one account and then
  // lock/read/write another's answers; a shapeless
  // principal is sign_in, never a raw pg error.
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId;
    try { accountId = raw?.accountId; } catch { accountId = null; }
    check(uuid(accountId), "sign_in");
    return { accountId };
  };
  // Lock order: resolve -> room FOR SHARE (polls parity,
  // serializes membership removal/closure with echo access)
  // -> 122 (namespace 246187122, new; no other path takes it)
  // keyed by account serializes one account's submit/delete/
  // today/answers so one-per-day, delete-vs-submit and the
  // unlock read are exact under concurrent devices. B50-A
  // BA50-3: account-only, not room+account -- the clientId
  // uniqueness scope is (account, client_id) across rooms,
  // so a cross-room same-clientId race on real PG otherwise
  // reaches the unique index and surfaces a raw 23505
  // instead of id_conflict (embedded PGlite serializes
  // transactions, so this is inspection-hardening, pinned
  // by test, not an embedded reproduction).
  const lock = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187122, hashtext($1))",
    [accountId]);
  async function room(db, principal, id) {
    const r = await one(db,
      `SELECT * FROM orbit_rooms
       WHERE id=$1 AND kind='group' AND NOT closed FOR SHARE`, [id]);
    check(r, "unavailable");
    check(await one(db,
      `SELECT 1 FROM orbit_members
       WHERE room_id=$1 AND account_id=$2 AND active`,
      [id, principal.accountId]), "unavailable");
    return r;
  }
  const roomRev = (data) => snap(() => {
    check(data && typeof data === "object" && !Array.isArray(data));
    check(Object.keys(data).length === 2 &&
      Object.hasOwn(data, "room") && Object.hasOwn(data, "rev"));
    return { room: data.room, rev: data.rev };
  });
  const validRoomRev = (input) => {
    check(uuid(input.room));
    check(Number.isSafeInteger(input.rev) && input.rev > 0);
  };

  // {room, rev} -> {room, rev, date, prompt:{id,bn,en}, state,
  // own:{clientId,answer}|null}. Nothing about others.
  async function today(access, data) {
    const input = roomRev(data);
    validRoomRev(input);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const r = await room(db, principal, input.room);
      check(r.revision === input.rev, "roster_changed");
      await lock(db, principal.accountId);
      // B50-A BA50-1: dated at processing, not receipt --
      // auth/lock delay across Dhaka midnight must not serve
      // yesterday's prompt/state as today.
      const date = dhakaDate(nowMs());
      const own = await one(db,
        `SELECT client_id AS "clientId", answer, deleted_at
         FROM orbit_echo_answers
         WHERE room_id=$1 AND revision=$2 AND echo_date=$3::date
           AND account_id=$4`,
        [input.room, input.rev, date, principal.accountId]);
      return { room: input.room, rev: input.rev, date,
        prompt: promptFor(input.room, date),
        state: !own ? "not_submitted"
          : own.deleted_at ? "deleted" : "submitted",
        own: own && !own.deleted_at
          ? { clientId: own.clientId, answer: own.answer } : null };
    });
  }

  // {room, rev, clientId, answer, clientAt?} -> {date, room,
  // rev, clientId, duplicate, deleted}. Replay of the exact
  // submission returns the original (even after roster change,
  // midnight, or author delete; never re-counts, never
  // back-dates, never resurrects deleted text); same clientId
  // with anything different is id_conflict.
  async function submit(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).every((k) =>
        ["room", "rev", "clientId", "answer", "clientAt"]
          .includes(k)));
      return { room: data.room, rev: data.rev,
        clientId: data.clientId, answer: data.answer,
        clientAt: data.clientAt ?? null };
    });
    validRoomRev(input);
    check(uuid(input.clientId));
    check(text(input.answer, 500));
    const answer = input.answer.trim().normalize("NFC");
    let clientMs = null;
    if (input.clientAt !== null) {
      clientMs = parseIsoInstantMs(input.clientAt);
      check(clientMs !== null);
    }
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const r = await room(db, principal, input.room);
      await lock(db, principal.accountId);
      // B50-A BA50-1: processing time, not receipt (pulse
      // BA49-1 parity) -- a submit processed after Dhaka
      // midnight is today's or visibly id_conflict via its
      // clientAt, never back-dated into yesterday; futurity
      // is likewise judged at processing.
      const now = nowMs();
      if (clientMs !== null) check(clientMs <= now + FUTURE_MS);
      const date = dhakaDate(now);
      const replay = await one(db,
        `SELECT room_id, revision, echo_date::text AS date,
                prompt_id, answer, deleted_at
         FROM orbit_echo_answers
         WHERE account_id=$1 AND client_id=$2`,
        [principal.accountId, input.clientId]);
      if (replay) {
        // Deleted text cannot be compared; the tombstone still
        // binds room+rev, and any live-row mismatch conflicts.
        check(replay.room_id === input.room &&
          replay.revision === input.rev &&
          (replay.deleted_at !== null ||
            replay.answer?.normalize("NFC") === answer),
          "id_conflict");
        return { date: replay.date, room: replay.room_id,
          rev: replay.revision, clientId: input.clientId,
          duplicate: true, deleted: replay.deleted_at !== null };
      }
      check(r.revision === input.rev, "roster_changed");
      if (clientMs !== null)
        check(dhakaDate(clientMs) === date, "id_conflict");
      const existing = await one(db,
        `SELECT id FROM orbit_echo_answers
         WHERE room_id=$1 AND revision=$2 AND echo_date=$3::date
           AND account_id=$4`,
        [input.room, input.rev, date, principal.accountId]);
      check(!existing, "id_conflict");
      const prompt = promptFor(input.room, date);
      await db.query(
        `INSERT INTO orbit_echo_answers
           (id, room_id, revision, echo_date, account_id,
            client_id, prompt_id, answer, created_at)
         VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9)`,
        [randomUUID(), input.room, input.rev, date,
          principal.accountId, input.clientId, prompt.id,
          answer, new Date(now)]);
      return { date, room: input.room, rev: input.rev,
        clientId: input.clientId, duplicate: false,
        deleted: false };
    });
  }

  // {room, rev} -> {date, room, rev, answers:[{from,answer}]}
  // (others only, account-id order, no timestamps). Caller
  // must hold a live submission today in this room+revision;
  // not-submitted/deleted/retired-rev/non-member all collapse
  // to unavailable. Block hides both ways.
  async function answers(access, data) {
    const input = roomRev(data);
    validRoomRev(input);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const r = await room(db, principal, input.room);
      check(r.revision === input.rev, "unavailable");
      // Same lock as submit/delete: the unlock check and the
      // list are one consistent read against own delete, and
      // BA50-1 dating is at processing -- yesterday's answers
      // never leak into the new Dhaka day.
      await lock(db, principal.accountId);
      const date = dhakaDate(nowMs());
      const own = await one(db,
        `SELECT id FROM orbit_echo_answers
         WHERE room_id=$1 AND revision=$2 AND echo_date=$3::date
           AND account_id=$4 AND deleted_at IS NULL`,
        [input.room, input.rev, date, principal.accountId]);
      check(own, "unavailable");
      const { rows } = await db.query(
        `SELECT account_id AS "from", answer
         FROM orbit_echo_answers
         WHERE room_id=$1 AND revision=$2 AND echo_date=$3::date
           AND account_id<>$4 AND deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
             WHERE (bl.actor=$4 AND bl.target=account_id)
                OR (bl.target=$4 AND bl.actor=account_id))
         ORDER BY account_id`,
        [input.room, input.rev, date, principal.accountId]);
      return { date, room: input.room, rev: input.rev,
        answers: rows };
    });
  }

  // {room, clientId} -> {deleted}. Own only, idempotent:
  // unknown id, someone else's id, already-deleted, and a room
  // the caller left all return {deleted:false} or delete the
  // caller's own row respectively, never an existence oracle.
  // Membership is deliberately not required: an author who was
  // removed can still delete their own answer text.
  async function deleteAnswer(access, data) {
    const input = snap(() => {
      check(data && typeof data === "object" && !Array.isArray(data));
      check(Object.keys(data).length === 2 &&
        Object.hasOwn(data, "room") &&
        Object.hasOwn(data, "clientId"));
      return { room: data.room, clientId: data.clientId };
    });
    check(uuid(input.room) && uuid(input.clientId));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      await lock(db, principal.accountId);
      // BA50-1: deleted_at stamps processing, not receipt.
      const now = nowMs();
      const row = await one(db,
        `UPDATE orbit_echo_answers
         SET answer=NULL, deleted_at=$4
         WHERE account_id=$1 AND room_id=$2 AND client_id=$3
           AND deleted_at IS NULL
         RETURNING id`,
        [principal.accountId, input.room, input.clientId,
          new Date(now)]);
      return { deleted: !!row };
    });
  }

  return { today, submit, answers, delete: deleteAnswer };
}
