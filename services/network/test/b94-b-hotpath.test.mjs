// B94-B hot-path query counts (synthetic, embedded PGlite).
// room_state paid one orbit_devices query per live typing entry
// AND again per online entry (same device re-checked): a
// 16-member room, all typing+online, cost 40 queries
// (8 fixed + 32 device checks). Batched to one device query:
// 9 total, independent of member/device count. Semantics pinned
// here: revoked device hidden+purged, blocked member hidden,
// expired stamps purged without a device query.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

async function setup(t, n = 16) {
  const raw = await testDatabase(t);
  let count = 0;
  const db = {
    transaction: (work) => raw.transaction((c) => work({
      query: async (sql, p) => { count++; return c.query(sql, p); },
    })),
    close: () => raw.close(),
  };
  const people = Array.from({ length: n },
    () => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await raw.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, people[0].accountId]);
    for (const p of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const tokens = [];
  for (const p of people)
    tokens.push((await s.issue({ issuer: "test", subject: p.accountId,
      deviceId: p.deviceId })).access);
  // Warm the once-per-minute device-activity write so counts are
  // steady-state (resolve = session + device = 2).
  for (const tok of tokens) await s.scope(tok);
  const measure = async (fn) => {
    count = 0;
    const out = await fn();
    return { out, queries: count };
  };
  return { raw, people, group, s, tokens, measure,
    advance: (ms) => { now += ms; } };
}

test("B94-B room_state query count is member-count independent", async (t) => {
  const { people, group, s, tokens, measure } = await setup(t);
  for (const tok of tokens) {
    await s.presence.setPresence(tok, { visible: true });
    await s.presence.setTyping(tok, { room: group });
  }
  const { out, queries } = await measure(
    () => s.presence.roomState(tokens[0], { room: group }));
  assert.equal(out.online.length, 16);
  assert.equal(out.typing.length, 15); // self excluded from typing
  // resolve 2 + authorize 2 + blind 1 + members 1 + blocks 1
  // + invisible-call prefs 1 + ONE batched device query = 9.
  // Pre-fix this was 40 (32 per-device queries).
  assert.equal(queries, 9, `room_state queries=${queries}`);
});

test("B94-B room_state semantics: revoked/blocked hidden, counts hold",
  async (t) => {
    const { raw, people, group, s, tokens, measure, advance } =
      await setup(t);
    for (const tok of tokens) {
      await s.presence.setPresence(tok, { visible: true });
      await s.presence.setTyping(tok, { room: group });
    }
    await raw.transaction(async (c) => {
      await c.query(
        "UPDATE orbit_devices SET revoked_at=now() WHERE id=$1",
        [people[15].deviceId]);
      await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
        [people[0].accountId, people[14].accountId]);
    });
    const { out, queries } = await measure(
      () => s.presence.roomState(tokens[0], { room: group }));
    assert.ok(!out.online.includes(people[15].accountId), "revoked online");
    assert.ok(!out.typing.includes(people[15].accountId), "revoked typing");
    assert.ok(!out.online.includes(people[14].accountId), "blocked online");
    assert.ok(!out.typing.includes(people[14].accountId), "blocked typing");
    assert.equal(out.online.length, 14);
    assert.equal(out.typing.length, 13);
    assert.equal(queries, 9, `room_state queries=${queries}`);
    // Expired typing stamps purge with no extra device queries
    // beyond the single batch (online still live at +7 s).
    advance(7000);
    const again = await measure(
      () => s.presence.roomState(tokens[0], { room: group }));
    assert.deepEqual(again.out.typing, []);
    assert.equal(again.queries, 9, `expired queries=${again.queries}`);
  });

test("B94-B adjacent hot paths stay at measured counts", async (t) => {
  const { raw, group, s, tokens, measure } = await setup(t, 4);
  const rev = await raw.transaction(async (c) =>
    (await c.query("SELECT revision FROM orbit_rooms WHERE id=$1",
      [group])).rows[0].revision);
  await s.delivery.send(tokens[1],
    { room: group, rev, clientId: uuid(), envelope: "YWJj" });
  // resolve 2 + one coherent summary statement.
  assert.equal((await measure(
    () => s.inbox.summary(tokens[0], { limit: 20 }))).queries, 3);
  // resolve 2 + authorize 4 + events 1 + receipts 1.
  assert.equal((await measure(
    () => s.delivery.sync(tokens[0], { room: group, after: 0, limit: 50 })))
    .queries, 8);
  // resolve 2 + authorize 4 + events 1.
  assert.equal((await measure(
    () => s.delivery.history(tokens[0], { room: group, limit: 50 })))
    .queries, 7);
  assert.equal((await measure(
    () => s.presence.setPresence(tokens[0], { visible: true }))).queries, 2);
  // resolve 2 + authorize 2 + blind-round 1.
  assert.equal((await measure(
    () => s.presence.setTyping(tokens[0], { room: group }))).queries, 5);
  assert.equal((await measure(
    () => s.admissionIdentity(tokens[0]))).queries, 1);
});
