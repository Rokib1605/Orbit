// B57-A adversarial: F27 Same Minute + F29 Sound
// Tables (B56-B) residuals. Embedded PGlite only;
// flags/gates unchanged (default OFF), 0/56 promoted.
// All text server-readable plaintext; base64 is not
// encryption. No production/crypto/auth/capacity/
// media/call/audio/recording claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 29, 1, 0);
const EMOJI = "\u{1F600}"; // 1 code point, 2 UTF-16 units
const LONE = "bad\uD800";

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid(), uuid(), uuid(),
    uuid()];
  const [a, b, c, d, e, g] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of ids) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c, d, g])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, C, D, E, G] = await Promise.all(
    ids.map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const f = { db, s, a, b, c, d, e, g, A, B, C, D, E, G,
    room, room2, query,
    setNow: (v) => { now = v; }, now: () => now,
    // Access tokens expire as the pinned clock jumps
    // past TTLs; re-issue at the new clock reading.
    refresh: async () => {
      [f.A, f.B, f.C, f.D, f.E, f.G] =
        await Promise.all(ids.map(issue));
    } };
  return f;
}

test("BA57-1 text caps count code points, lone surrogates refused (F27/F29)", async (t) => {
  const f = await fixture(t);
  const m = f.s.sameMinute, tb = f.s.soundTables;
  const made = await m.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  // At the DB char_length cap in code points: accepted.
  const clip = await m.clip(f.A, { room: f.room,
    session: made.id, clientId: uuid(),
    token: EMOJI.repeat(200), consent: true });
  assert.equal(clip.slot, 0);
  await m.join(f.B, { room: f.room, session: made.id,
    clientId: uuid() });
  await assert.rejects(m.clip(f.B, { room: f.room,
    session: made.id, clientId: uuid(),
    token: EMOJI.repeat(201), consent: true }),
    code("invalid_request")); // one code point over
  await assert.rejects(m.clip(f.B, { room: f.room,
    session: made.id, clientId: uuid(), token: LONE,
    consent: true }), code("invalid_request"));
  const table = await tb.open(f.A, { room: f.room,
    clientId: uuid(), name: EMOJI.repeat(60),
    ttlSeconds: 3600 });
  assert.equal(table.name, EMOJI.repeat(60));
  await assert.rejects(tb.open(f.B, { room: f.room,
    clientId: uuid(), name: EMOJI.repeat(61),
    ttlSeconds: 3600 }), code("invalid_request"));
  await assert.rejects(tb.open(f.B, { room: f.room,
    clientId: uuid(), name: LONE, ttlSeconds: 3600 }),
    code("invalid_request"));
  await tb.note(f.A, { room: f.room, table: table.id,
    clientId: uuid(), note: EMOJI.repeat(500) });
  await assert.rejects(tb.note(f.A, { room: f.room,
    table: table.id, clientId: uuid(),
    note: EMOJI.repeat(501) }), code("invalid_request"));
  await assert.rejects(tb.note(f.A, { room: f.room,
    table: table.id, clientId: uuid(), note: LONE }),
    code("invalid_request"));
});

test("BA57-2 refused op on expired/window-ended row still settles it (tokens/notes gone)", async (t) => {
  const f = await fixture(t);
  const m = f.s.sameMinute, tb = f.s.soundTables;
  // Minute TTL expiry vs non-participant member state.
  const made = await m.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 300 });
  await m.clip(f.A, { room: f.room, session: made.id,
    clientId: uuid(), token: "secret-token",
    consent: true });
  f.setNow(NOW + 301000);
  await assert.rejects(m.state(f.G,
    { room: f.room, session: made.id }),
    code("unavailable"));
  let row = (await f.query(
    `SELECT state FROM orbit_minute_sessions WHERE id=$1`,
    [made.id]))[0];
  assert.equal(row.state, "expired");
  let toks = await f.query(
    `SELECT token FROM orbit_minute_clips
     WHERE session_id=$1`, [made.id]);
  assert.ok(toks.every((x) => x.token === null));
  // Minute window end vs non-host end refusal.
  const live = await m.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await m.join(f.B, { room: f.room, session: live.id,
    clientId: uuid() });
  await m.clip(f.A, { room: f.room, session: live.id,
    clientId: uuid(), token: "clip-a", consent: true });
  await m.clip(f.B, { room: f.room, session: live.id,
    clientId: uuid(), token: "clip-b", consent: true });
  await m.start(f.A, { room: f.room, session: live.id });
  f.setNow(NOW + 301000 + 61000);
  await assert.rejects(m.end(f.B,
    { room: f.room, session: live.id }),
    code("unavailable"));
  row = (await f.query(
    `SELECT state FROM orbit_minute_sessions WHERE id=$1`,
    [live.id]))[0];
  assert.equal(row.state, "finished");
  toks = await f.query(
    `SELECT token FROM orbit_minute_clips
     WHERE session_id=$1`, [live.id]);
  assert.ok(toks.every((x) => x.token === null));
  await f.refresh();
  // Minute open id_conflict replay vs own expired prior.
  const prior = { room: f.room, clientId: uuid(),
    ttlSeconds: 300 };
  const third = await m.open(f.A, prior);
  await m.clip(f.A, { room: f.room, session: third.id,
    clientId: uuid(), token: "prior-token",
    consent: true });
  f.setNow(f.now() + 301000);
  await assert.rejects(m.open(f.A,
    { ...prior, ttlSeconds: 3600 }), code("id_conflict"));
  row = (await f.query(
    `SELECT state FROM orbit_minute_sessions WHERE id=$1`,
    [third.id]))[0];
  assert.equal(row.state, "expired");
  toks = await f.query(
    `SELECT token FROM orbit_minute_clips
     WHERE session_id=$1`, [third.id]);
  assert.ok(toks.every((x) => x.token === null));
  await f.refresh();
  // Table expiry vs non-joiner member state.
  const t1 = await tb.open(f.A, { room: f.room,
    clientId: uuid(), name: "Cha", ttlSeconds: 300 });
  await tb.note(f.A, { room: f.room, table: t1.id,
    clientId: uuid(), note: "secret-note" });
  f.setNow(f.now() + 301000);
  await assert.rejects(tb.state(f.G,
    { room: f.room, table: t1.id }), code("unavailable"));
  row = (await f.query(
    `SELECT state FROM orbit_sound_tables WHERE id=$1`,
    [t1.id]))[0];
  assert.equal(row.state, "expired");
  assert.equal((await f.query(
    `SELECT count(*)::int AS n FROM orbit_table_notes
     WHERE table_id=$1`, [t1.id]))[0].n, 0);
  await f.refresh();
  // Table open id_conflict vs another expired table in
  // the room (settleRoom must not roll back).
  const keep = { room: f.room, clientId: uuid(),
    name: "Keep", ttlSeconds: 3600 };
  await tb.open(f.A, keep);
  const t2 = await tb.open(f.B, { room: f.room,
    clientId: uuid(), name: "River", ttlSeconds: 300 });
  await tb.note(f.B, { room: f.room, table: t2.id,
    clientId: uuid(), note: "river-secret" });
  f.setNow(f.now() + 301000);
  await assert.rejects(tb.open(f.A,
    { ...keep, name: "Changed" }), code("id_conflict"));
  row = (await f.query(
    `SELECT state FROM orbit_sound_tables WHERE id=$1`,
    [t2.id]))[0];
  assert.equal(row.state, "expired");
  assert.equal((await f.query(
    `SELECT count(*)::int AS n FROM orbit_table_notes
     WHERE table_id=$1`, [t2.id]))[0].n, 0);
  await f.refresh();
  // Foreign caller neither settles nor oracles: expired
  // table, non-member state refusal leaves it for a
  // tied caller / cleanup (no foreign mutation).
  const t3 = await tb.open(f.B, { room: f.room,
    clientId: uuid(), name: "Foreign", ttlSeconds: 300 });
  await tb.note(f.B, { room: f.room, table: t3.id,
    clientId: uuid(), note: "still-here" });
  f.setNow(f.now() + 301000);
  await assert.rejects(tb.state(f.E,
    { room: f.room, table: t3.id }), code("unavailable"));
  row = (await f.query(
    `SELECT state FROM orbit_sound_tables WHERE id=$1`,
    [t3.id]))[0];
  assert.equal(row.state, "open");
});

test("BA57-3 host cannot strand a live session/table by leaving or moving", async (t) => {
  const f = await fixture(t);
  const m = f.s.sameMinute, tb = f.s.soundTables;
  const made = await m.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await assert.rejects(m.leave(f.A,
    { room: f.room, session: made.id }),
    code("unavailable"));
  // Host exit is end; non-host leave unchanged.
  await m.join(f.B, { room: f.room, session: made.id,
    clientId: uuid() });
  assert.equal((await m.leave(f.B,
    { room: f.room, session: made.id })).left, true);
  assert.equal((await m.end(f.A,
    { room: f.room, session: made.id })).ended, true);
  const t1 = await tb.open(f.A, { room: f.room,
    clientId: uuid(), name: "Cha", ttlSeconds: 3600 });
  const t2 = await tb.open(f.C, { room: f.room,
    clientId: uuid(), name: "River", ttlSeconds: 3600 });
  await assert.rejects(tb.leave(f.A,
    { room: f.room, table: t1.id }), code("unavailable"));
  await assert.rejects(tb.join(f.A,
    { room: f.room, table: t2.id, clientId: uuid() }),
    code("unavailable")); // host move strands t1
  await assert.rejects(tb.open(f.A, { room: f.room,
    clientId: uuid(), name: "Third", ttlSeconds: 3600 }),
    code("unavailable")); // opening away strands t1
  // Non-host move still clean; host close still works.
  await tb.join(f.B, { room: f.room, table: t1.id,
    clientId: uuid() });
  const moved = await tb.join(f.B,
    { room: f.room, table: t2.id, clientId: uuid() });
  assert.equal(moved.movedFrom, t1.id);
  assert.equal((await tb.close(f.A,
    { room: f.room, table: t1.id })).closed, true);
  // After closing, the former host may open/move again.
  const t3 = await tb.open(f.A, { room: f.room,
    clientId: uuid(), name: "Third", ttlSeconds: 3600 });
  assert.equal(t3.state, "open");
});

test("BA57-4 clip replay after consent withdrawal is not a duplicate success", async (t) => {
  const f = await fixture(t);
  const m = f.s.sameMinute;
  const made = await m.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await m.join(f.B, { room: f.room, session: made.id,
    clientId: uuid() });
  const clipA = { room: f.room, session: made.id,
    clientId: uuid(), token: "clip-a", consent: true };
  assert.equal((await m.clip(f.A, clipA)).slot, 0);
  assert.equal((await m.withdraw(f.A,
    { room: f.room, session: made.id })).withdrawn, true);
  // Slot 0 is free again and taken by B.
  assert.equal((await m.clip(f.B, { room: f.room,
    session: made.id, clientId: uuid(), token: "clip-b",
    consent: true })).slot, 0);
  await assert.rejects(m.clip(f.A, clipA),
    code("unavailable"));
  const st = await m.state(f.B,
    { room: f.room, session: made.id });
  assert.deepEqual(st.clips.map((x) => x.token),
    ["clip-b"]);
});

test("BA57-5 join duplicate does not swallow a reused clientId", async (t) => {
  const f = await fixture(t);
  const m = f.s.sameMinute, tb = f.s.soundTables;
  const s1 = await m.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await m.join(f.B, { room: f.room, session: s1.id,
    clientId: uuid() });
  const s2 = await m.open(f.A, { room: f.room2,
    clientId: uuid(), ttlSeconds: 3600 });
  const reusedMinute = uuid();
  await m.join(f.B, { room: f.room2, session: s2.id,
    clientId: reusedMinute });
  await assert.rejects(m.join(f.B,
    { room: f.room, session: s1.id,
      clientId: reusedMinute }), code("id_conflict"));
  // Fresh clientId rejoin remains a duplicate.
  assert.equal((await m.join(f.B,
    { room: f.room, session: s1.id, clientId: uuid() }))
    .duplicate, true);
  const t1 = await tb.open(f.A, { room: f.room,
    clientId: uuid(), name: "Cha", ttlSeconds: 3600 });
  const reusedTable = uuid();
  await tb.join(f.B, { room: f.room, table: t1.id,
    clientId: reusedTable });
  const t2 = await tb.open(f.C, { room: f.room,
    clientId: uuid(), name: "River", ttlSeconds: 3600 });
  await tb.join(f.B, { room: f.room, table: t2.id,
    clientId: uuid() });
  await assert.rejects(tb.join(f.B,
    { room: f.room, table: t2.id,
      clientId: reusedTable }), code("id_conflict"));
  assert.equal((await tb.join(f.B,
    { room: f.room, table: t2.id, clientId: uuid() }))
    .duplicate, true);
});
