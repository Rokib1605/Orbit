// B56-B F27 Same Minute (pri40) + F29 Sound Tables
// (pri41). Embedded PGlite only; no real-PG/device/
// two-phone/media/call/audio claim, 0/56. Both are
// synthetic text-token cores: F27 clips are consented
// text tokens (no media bytes, no recording), F29 table
// notes are text (no audio transport). All text
// server-readable plaintext until P01+P02+P05.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
const FLAGS = [
  ["f27_same_minute", ["minute_open", "minute_join",
    "minute_clip", "minute_start", "minute_state",
    "minute_withdraw", "minute_leave", "minute_end"]],
  ["f29_sound_tables", ["table_open", "table_list",
    "table_join", "table_state", "table_note",
    "table_leave", "table_close"]],
];
const ALL_OPS = FLAGS.flatMap(([, ops]) => ops);
const NOW = Date.UTC(2026, 11, 28, 18, 0);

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
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, e, g, A, B, C, D, E, G,
    room, room2, rows, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("flags: both default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B)
  for (const [flag, ops] of FLAGS) {
    assert.equal(parseFlags(`${flag}:on`).get(flag), true);
    for (const mode of ["lab", "staging", "production"])
      for (const ack of [false, true]) {
        const fl = featureFlags("", mode, ack);
        assert.equal(fl.enabled(flag), false, mode);
        for (const op of ops)
          assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
      }
    for (const op of ops) {
      assert.equal(featureFlags(`${flag}:on`, "lab", false)
        .opEnabled(op), true, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", false)
        .opEnabled(op), false, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", true)
        .opEnabled(op), true, op);
      for (const mode of ["production", "unknown"])
        assert.equal(featureFlags(`${flag}:on`, mode, true)
          .opEnabled(op), false, `${mode} ${op}`);
    }
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const [flag] of FLAGS) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F27 same minute: four concurrent consented clips, one sync window, withdrawal", async (t) => {
  const f = await fixture(t);
  const m = f.s.sameMinute;
  const open = { room: f.room, clientId: uuid(),
    ttlSeconds: 3600 };
  await assert.rejects(m.open(f.E, open),
    code("unavailable")); // non-member, no oracle
  const made = await m.open(f.A, open);
  assert.equal(made.state, "lobby");
  assert.equal((await m.open(f.A, open)).duplicate, true);
  await assert.rejects(m.open(f.A,
    { ...open, ttlSeconds: 300 }), code("id_conflict"));
  await assert.rejects(m.open(f.B,
    { ...open, clientId: uuid() }), code("id_conflict"));
  const sid = made.id;
  for (const who of [f.B, f.C, f.D, f.G])
    await m.join(who, { room: f.room, session: sid,
      clientId: uuid() });
  // Non-participant member + cross-room: uniform.
  await assert.rejects(m.state(f.E,
    { room: f.room, session: sid }), code("unavailable"));
  await assert.rejects(m.state(f.B,
    { room: f.room2, session: sid }), code("unavailable"));
  // Consent per clip: explicit consent:true, own clip
  // only (no author/media field accepted).
  await assert.rejects(m.clip(f.A,
    { room: f.room, session: sid, clientId: uuid(),
      token: "clip-a", consent: false }),
    code("invalid_request"));
  await assert.rejects(m.clip(f.A,
    { room: f.room, session: sid, clientId: uuid(),
      token: "clip-a", consent: true, author: f.b }),
    code("invalid_request"));
  await assert.rejects(m.clip(f.A,
    { room: f.room, session: sid, clientId: uuid(),
      token: "clip-a", consent: true, media: "x" }),
    code("invalid_request"));
  const clipA = { room: f.room, session: sid,
    clientId: uuid(), token: "clip-a", consent: true };
  assert.equal((await m.clip(f.A, clipA)).slot, 0);
  assert.equal((await m.clip(f.A, clipA)).duplicate, true);
  await assert.rejects(m.clip(f.A,
    { ...clipA, token: "changed" }), code("id_conflict"));
  await assert.rejects(m.clip(f.A,
    { ...clipA, clientId: uuid(), token: "second" }),
    code("id_conflict")); // one clip per author
  // Start needs >=2 clips, host only.
  await assert.rejects(m.start(f.A,
    { room: f.room, session: sid }), code("unavailable"));
  await m.clip(f.B, { room: f.room, session: sid,
    clientId: uuid(), token: "clip-b", consent: true });
  await m.clip(f.C, { room: f.room, session: sid,
    clientId: uuid(), token: "clip-c", consent: true });
  await m.clip(f.D, { room: f.room, session: sid,
    clientId: uuid(), token: "clip-d", consent: true });
  // Four concurrent clips max: the fifth is refused.
  await assert.rejects(m.clip(f.G,
    { room: f.room, session: sid, clientId: uuid(),
      token: "clip-g", consent: true }),
    code("rate_limited"));
  await assert.rejects(m.start(f.B,
    { room: f.room, session: sid }), code("unavailable"));
  const started = await m.start(f.A,
    { room: f.room, session: sid });
  assert.equal(started.state, "live");
  // One shared sync window: same start/end for everyone,
  // exactly 60 s, elapsed derived from the server clock.
  let st = await m.state(f.B, { room: f.room, session: sid });
  assert.equal(st.clips.length, 4);
  assert.deepEqual(st.clips.map((x) => x.slot),
    [0, 1, 2, 3]);
  assert.equal(st.syncStartsAt,
    new Date(NOW).toISOString());
  assert.equal(st.syncEndsAt,
    new Date(NOW + 60000).toISOString());
  assert.equal(st.elapsedMs, 0);
  f.setNow(NOW + 15000);
  st = await m.state(f.C, { room: f.room, session: sid });
  assert.equal(st.elapsedMs, 15000);
  assert.equal(st.syncStartsAt,
    new Date(NOW).toISOString());
  // No late clips once live.
  await assert.rejects(m.clip(f.G,
    { room: f.room, session: sid, clientId: uuid(),
      token: "late", consent: true }), code("unavailable"));
  // Consent withdrawal removes the clip everywhere and
  // does not move the sync window for the rest.
  assert.equal((await m.withdraw(f.B,
    { room: f.room, session: sid })).withdrawn, true);
  assert.equal((await m.withdraw(f.B,
    { room: f.room, session: sid })).withdrawn, false);
  st = await m.state(f.A, { room: f.room, session: sid });
  assert.equal(st.clips.length, 3);
  assert.ok(!st.clips.some((x) => x.token === "clip-b"));
  assert.equal(st.syncStartsAt, new Date(NOW).toISOString());
  const brow = (await f.query(
    "SELECT token, state FROM orbit_minute_clips WHERE account_id=$1",
    [f.b]))[0];
  assert.deepEqual([brow.token, brow.state],
    [null, "withdrawn"]);
  // Window end finishes the session and nulls tokens.
  f.setNow(NOW + 60000);
  st = await m.state(f.A, { room: f.room, session: sid });
  assert.equal(st.state, "finished");
  assert.equal(st.clips.length, 0);
  const toks = await f.query(
    "SELECT token FROM orbit_minute_clips WHERE session_id=$1",
    [sid]);
  assert.ok(toks.every((x) => x.token === null));
  // Leave withdraws own clip; end is host-only; expiry.
  const again = await m.open(f.A,
    { room: f.room, clientId: uuid(), ttlSeconds: 300 });
  await m.join(f.B, { room: f.room, session: again.id,
    clientId: uuid() });
  await m.clip(f.B, { room: f.room, session: again.id,
    clientId: uuid(), token: "leave-clip", consent: true });
  assert.equal((await m.leave(f.B,
    { room: f.room, session: again.id })).left, true);
  st = await m.state(f.A, { room: f.room, session: again.id });
  assert.equal(st.clips.length, 0);
  await assert.rejects(m.end(f.B,
    { room: f.room, session: again.id }),
    code("unavailable"));
  assert.equal((await m.end(f.A,
    { room: f.room, session: again.id })).state, "ended");
  assert.equal((await m.end(f.A,
    { room: f.room, session: again.id })).ended, false);
  const third = await m.open(f.A,
    { room: f.room, clientId: uuid(), ttlSeconds: 300 });
  f.setNow(NOW + 60000 + 301000);
  st = await m.state(f.A, { room: f.room, session: third.id });
  assert.equal(st.state, "expired");
});

test("F29 sound tables: isolated tables, clean join/move/leave, close", async (t) => {
  const f = await fixture(t);
  const tb = f.s.soundTables;
  const open1 = { room: f.room, clientId: uuid(),
    name: "Cha corner", ttlSeconds: 3600 };
  await assert.rejects(tb.open(f.E, open1),
    code("unavailable"));
  const t1 = await tb.open(f.A, open1);
  assert.equal(t1.state, "open");
  assert.equal((await tb.open(f.A, open1)).duplicate, true);
  await assert.rejects(tb.open(f.A,
    { ...open1, name: "Other" }), code("id_conflict"));
  const t2 = await tb.open(f.C,
    { room: f.room, clientId: uuid(), name: "River side",
      ttlSeconds: 300 });
  // List is room-visible (names/seats only, no notes).
  const list = await tb.list(f.D, { room: f.room });
  assert.equal(list.tables.length, 2);
  assert.equal(list.tables[0].notes, undefined);
  await assert.rejects(tb.list(f.E, { room: f.room }),
    code("unavailable"));
  assert.equal((await tb.list(f.A, { room: f.room2 }))
    .tables.length, 0);
  await tb.join(f.B, { room: f.room, table: t1.id,
    clientId: uuid() });
  await tb.join(f.D, { room: f.room, table: t2.id,
    clientId: uuid() });
  // No audio/recording field exists.
  await assert.rejects(tb.note(f.A,
    { room: f.room, table: t1.id, clientId: uuid(),
      note: "hi", audio: "x" }), code("invalid_request"));
  const noteA = { room: f.room, table: t1.id,
    clientId: uuid(), note: "cha table sound" };
  await tb.note(f.A, noteA);
  assert.equal((await tb.note(f.A, noteA)).duplicate, true);
  await assert.rejects(tb.note(f.A,
    { ...noteA, note: "changed" }), code("id_conflict"));
  await tb.note(f.D, { room: f.room, table: t2.id,
    clientId: uuid(), note: "river table sound" });
  // Isolation: other-table members and non-joiners get
  // uniform unavailable; notes never cross tables.
  await assert.rejects(tb.state(f.D,
    { room: f.room, table: t1.id }), code("unavailable"));
  await assert.rejects(tb.state(f.G,
    { room: f.room, table: t1.id }), code("unavailable"));
  await assert.rejects(tb.state(f.B,
    { room: f.room2, table: t1.id }), code("unavailable"));
  await assert.rejects(tb.note(f.D,
    { room: f.room, table: t1.id, clientId: uuid(),
      note: "shout across" }), code("unavailable"));
  let st = await tb.state(f.B, { room: f.room, table: t1.id });
  assert.deepEqual(new Set(st.members), new Set([f.a, f.b]));
  assert.deepEqual(st.notes.map((n) => n.note),
    ["cha table sound"]);
  // Clean move: joining t2 leaves t1 atomically and
  // removes own t1 notes; one table at a time.
  await tb.note(f.B, { room: f.room, table: t1.id,
    clientId: uuid(), note: "b at cha" });
  const moved = await tb.join(f.B,
    { room: f.room, table: t2.id, clientId: uuid() });
  assert.equal(moved.movedFrom, t1.id);
  await assert.rejects(tb.state(f.B,
    { room: f.room, table: t1.id }), code("unavailable"));
  st = await tb.state(f.A, { room: f.room, table: t1.id });
  assert.deepEqual(st.notes.map((n) => n.note),
    ["cha table sound"]);
  st = await tb.state(f.B, { room: f.room, table: t2.id });
  assert.deepEqual(new Set(st.members),
    new Set([f.c, f.d, f.b]));
  assert.deepEqual(st.notes.map((n) => n.note),
    ["river table sound"]);
  // Re-join same table is a duplicate, not a move.
  const again = await tb.join(f.B,
    { room: f.room, table: t2.id, clientId: uuid() });
  assert.equal(again.duplicate, true);
  assert.equal(again.movedFrom, null);
  // Leave is clean + idempotent, own notes removed.
  await tb.note(f.B, { room: f.room, table: t2.id,
    clientId: uuid(), note: "b at river" });
  assert.equal((await tb.leave(f.B,
    { room: f.room, table: t2.id })).left, true);
  assert.equal((await tb.leave(f.B,
    { room: f.room, table: t2.id })).left, false);
  st = await tb.state(f.C, { room: f.room, table: t2.id });
  assert.deepEqual(st.notes.map((n) => n.note),
    ["river table sound"]);
  // Close is host-only, deletes notes, idempotent.
  await assert.rejects(tb.close(f.B,
    { room: f.room, table: t1.id }), code("unavailable"));
  assert.equal((await tb.close(f.A,
    { room: f.room, table: t1.id })).state, "closed");
  assert.equal((await tb.close(f.A,
    { room: f.room, table: t1.id })).closed, false);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_table_notes WHERE table_id=$1",
    [t1.id]))[0].n, 0);
  await assert.rejects(tb.join(f.B,
    { room: f.room, table: t1.id, clientId: uuid() }),
    code("unavailable"));
  // Expiry settles + deletes notes.
  f.setNow(NOW + 301000);
  st = await tb.state(f.C, { room: f.room, table: t2.id });
  assert.equal(st.state, "expired");
  assert.equal(st.notes.length, 0);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ALL_OPS) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  for (const table of ["orbit_minute_sessions",
      "orbit_minute_participants", "orbit_minute_clips",
      "orbit_sound_tables", "orbit_table_participants",
      "orbit_table_notes"])
    assert.equal(await f.rows(table), 0, table);
  const on = rpc(f.s, featureFlags(
    "f27_same_minute:on,f29_sound_tables:on", "lab", false));
  const made = {};
  for (const [op, data] of [
    ["minute_open", { room: f.room, clientId: uuid(),
      ttlSeconds: 300 }],
    ["table_open", { room: f.room, clientId: uuid(),
      name: "Cha corner", ttlSeconds: 300 }],
  ]) {
    const r = await on(f.A, { version: 1, op, data });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
    made[op] = r.body.result.id;
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.ok(preview.categories.minuteSessions >= 1);
  assert.ok(preview.categories.soundTables >= 1);
  assert.equal(Object.keys(preview.categories).length, 90) // +layers/vault (B63-B);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  for (const k of ["minuteSessions", "soundTables"])
    assert.equal(deletion.wouldDelete[k],
      preview.categories[k], k);
  assert.equal(Object.keys(deletion.wouldDelete).length, 81);
  const manifest =
    await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  for (const k of ["minuteSessions", "soundTables"])
    assert.ok(picked.includes(k), k);
  assert.equal(picked.length, 90);
  // Cleanup expires both past TTL; tombstones reaped 30d.
  f.setNow(NOW + 301000);
  let counts = await databaseCleanup(f.db,
    () => f.now()).runOnce();
  assert.equal(counts.minuteExpired, 1);
  assert.equal(counts.tableExpired, 1);
  const old = new Date(NOW - 31 * 86400_000);
  await f.query(
    "UPDATE orbit_minute_sessions SET terminal_at=$1", [old]);
  await f.query(
    "UPDATE orbit_sound_tables SET terminal_at=$1", [old]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.minuteReaped, 1);
  assert.equal(counts.tableReaped, 1);
});
