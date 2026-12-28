// B4-B adversarial next: Z1-Z6 (see REPORT.md). Embedded
// PGlite/stub/pure only; flags off, synthetic. No push/device/
// production claim. Z4 uses a concurrent stub transaction
// (real pg pool shape; PGlite serializes and masks the race).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { mlsService, queueDeviceRevocation } from "../mls.mjs";
import { relationships } from "../relationships.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { notificationQueue } from "../transfer.mjs";
import { redactForLog, safeLogLine } from "../log-redaction.mjs";
import { deletionPreview, exportPreview, privacyService }
  from "../privacy.mjs";

async function pair(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dB = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[A, dA], [B, dB]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev, id]);
    }
  });
  const principals = { A: { accountId: A, deviceId: dA },
    B: { accountId: B, deviceId: dB } };
  return { db, A, B, dA, dB, principals,
    resolve: async (_db, a) => principals[a] };
}

test("Z1 MLS rekey: direct reset settles pending, closed room queues none",
  async (t) => {
    const { db, A, B, dA, resolve } = await pair(t);
    const room = uuid(), closed = uuid();
    await db.transaction(async (c) => {
      await c.query(
        "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
        [room, A]);
      await c.query(`INSERT INTO orbit_rooms(id,kind,owner,closed,closed_at)
        VALUES($1,'group',$2,true,now())`, [closed, A]);
      for (const r of [room, closed]) for (const id of [A, B])
        await c.query(
          "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [r, id]);
    });
    const mls = mlsService(db, resolve);
    await mls.createGroup("A", { room });
    await db.transaction((c) => queueDeviceRevocation(c, A, dA));
    assert.equal((await mls.state("B", { room })).suspended, true);
    const reset = await mls.createGroup("B", { room });
    assert.equal(reset.reset, true);
    const state = await mls.state("B", { room });
    // Pre-fix: suspended=false with pendingRekeys=1.
    assert.equal(state.suspended, false);
    assert.equal(state.pendingRekeys, 0);
    // Closed-room roster revocation queues no stranded rekey.
    await db.transaction(async (c) => {
      await c.query(
        "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,0,'h')",
        [closed]);
      await c.query(`INSERT INTO orbit_mls_members
        (room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,0)`,
        [closed, A, dA]);
      assert.deepEqual(await queueDeviceRevocation(c, A, dA),
        { groups: 0 });
      const r = await c.query(`SELECT count(*)::int AS n
        FROM orbit_mls_rekey_queue
        WHERE room_id=$1 AND status='pending'`, [closed]);
      assert.equal(r.rows[0].n, 0);
    });
  });

test("Z2 log redaction: keys, buffers, boundary, getters, ts", () => {
  const token = "Ab3dEf6hIjKlMnOpQrStUvWxYz0123456789_-abcde";
  const out = redactForLog({ [token]: 1, "user@example.com": 2, op: "x",
    buf: Buffer.from(token), when: new Date(), map: new Map([[token, 1]]) });
  const serialized = JSON.stringify(out);
  assert.ok(!serialized.includes(token), serialized);
  assert.ok(!serialized.includes("example.com"), serialized);
  assert.equal(out.buf, "[redacted]");
  assert.equal(out.op, "x");
  // Secret crossing the 512-char truncation boundary: scrubbed
  // whole (pattern token, and known-secret short value).
  const crossed = redactForLog("word ".repeat(101) + token);
  assert.ok(!crossed.includes(token.slice(0, 8)), crossed.slice(495));
  const short = "S3cr3tValue-1234567890abcdefXYZ";
  const crossed2 = redactForLog("word ".repeat(101) + short,
    { secrets: [short] });
  assert.ok(!crossed2.includes(short.slice(0, 8)), crossed2.slice(495));
  // Throwing getter degrades, never crashes the logger.
  const evil = {};
  Object.defineProperty(evil, "boom", { enumerable: true,
    get() { throw new Error(token); } });
  assert.equal(redactForLog(evil).boom, "[redacted]");
  assert.equal(redactForLog({ a: 1 }, null).a, 1);
  // __proto__ is data, not a prototype write; ts cannot smuggle.
  const proto = redactForLog(JSON.parse('{"__proto__":{"polluted":1}}'));
  assert.equal({}.polluted, undefined);
  assert.ok(!safeLogLine("info", "evt", {}, { ts: token }).includes(token));
});

test("Z3 friend and membership caps bound profile/rooms", async (t) => {
  const { db, A, B, principals, resolve } = await pair(t);
  const group = uuid();
  await db.transaction(async (c) => {
    await c.query(`INSERT INTO orbit_accounts(id,issuer,subject)
      SELECT ('00000000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,
        'test','seed'||g FROM generate_series(1,501) g`);
    await c.query(`INSERT INTO orbit_friends(a,b)
      SELECT LEAST($1::uuid,
              ('00000000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid),
             GREATEST($1::uuid,
              ('00000000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid)
      FROM generate_series(1,500) g`, [A]);
    await c.query(`INSERT INTO orbit_rooms(id,kind,owner)
      SELECT ('10000000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,
        'group',$1 FROM generate_series(1,500) g`, [B]);
    await c.query(`INSERT INTO orbit_members(room_id,account_id)
      SELECT ('10000000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,$1
      FROM generate_series(1,500) g`, [A]);
    const [x, y] = A < B ? [A, B] : [B, A];
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x, y]);
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)",
      [group, B]);
    await c.query(
      "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [group, B]);
  });
  const rel = relationships(db, resolve);
  // A seeded at/over both caps directly in SQL (501 friends
  // incl. B, 500 memberships); the API must refuse to grow them.
  assert.equal((await rel.rooms("A")).length, 500);
  await assert.rejects(
    rel.addMember("B", { room: group, member: A, rev: 1 }),
    (e) => e.code === "rate_limited");
  principals.S = { accountId: "00000000-0000-4000-8000-000000000501",
    deviceId: uuid() };
  const inv = await rel.invite("S");
  await assert.rejects(rel.accept("A", inv.code),
    (e) => e.code === "rate_limited");
  // Invite was not burned: freeing a friend slot lets it accept.
  await db.transaction((c) => c.query(
    `DELETE FROM orbit_friends WHERE a='00000000-0000-4000-8000-000000000001'
       OR b='00000000-0000-4000-8000-000000000001'`));
  await db.transaction((c) => c.query(
    `DELETE FROM orbit_friends WHERE a='00000000-0000-4000-8000-000000000002'
       OR b='00000000-0000-4000-8000-000000000002'`));
  const profile = await rel.accept("A", inv.code);
  assert.ok(profile.friends.includes(principals.S.accountId));
});

test("Z4 concurrent same-token push register moves cleanly", async () => {
  const rows = new Map();
  let chain = Promise.resolve();
  const principals = { A: { accountId: uuid(), deviceId: uuid() },
    B: { accountId: uuid(), deviceId: uuid() } };
  const database = { transaction: async (work) => {
    let release = null;
    const client = { query: async (sql, params = []) => {
      if (sql.includes("pg_advisory_xact_lock")) {
        if (!release) {
          const prev = chain;
          chain = new Promise((res) => { release = res; });
          await prev;
        }
        return { rows: [] };
      }
      await new Promise((r) => setTimeout(r, 5));
      if (sql.startsWith("DELETE FROM orbit_push_tokens")) {
        for (const [k, v] of rows)
          if (v.token_hash === params[0] &&
              !(v.device_id === params[1] && v.provider === params[2]))
            rows.delete(k);
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO orbit_push_tokens")) {
        for (const v of rows.values())
          if (v.token_hash === params[3] &&
              !(v.device_id === params[0] && v.provider === params[2])) {
            const e = new Error("duplicate key"); e.code = "23505";
            throw e;
          }
        rows.set(params[0] + ":" + params[2],
          { device_id: params[0], provider: params[2],
            token_hash: params[3] });
        return { rows: [] };
      }
      return { rows: [] };
    } };
    try { return await work(client); } finally { release?.(); }
  } };
  const pt = pushTokens(database, async (_db, a) => principals[a]);
  const res = await Promise.allSettled([
    pt.register("A", { provider: "fcm", token: "synthetic-token-123456" }),
    pt.register("B", { provider: "fcm", token: "synthetic-token-123456" })]);
  // Pre-fix: one fulfilled, one opaque 23505.
  assert.deepEqual(res.map((r) => r.status),
    ["fulfilled", "fulfilled"]);
  assert.equal(rows.size, 1);
  await assert.rejects(
    pt.register("A", { provider: "fcm", token: "has space token 123456" }),
    (e) => e.code === "invalid_request");
});

test("Z5 notification queue expires and reclaims account slots", () => {
  let now = 1_000_000;
  const q = notificationQueue({ maxAccounts: 2, maxPerAccount: 2,
    ttlMs: 1000, clock: () => now });
  q.enqueue("a", "k1", "message");
  q.enqueue("b", "k1", "message");
  assert.throws(() => q.enqueue("c", "k1", "message"),
    (e) => e.code === "rate_limited");
  now += 1001; // a/b wake-ups stale: slots reclaim, nothing drains
  assert.deepEqual(q.drain("a"), []);
  assert.equal(q.enqueue("c", "k1", "message").queued, true);
  assert.equal(q.drain("c").length, 1);
  // Future stamp (clock stepped back after enqueue) expires.
  now += 60_000;
  q.enqueue("d", "k1", "call");
  now -= 60_000;
  assert.deepEqual(q.drain("d"), []);
  now = NaN;
  assert.throws(() => q.enqueue("e", "k1", "message"),
    (e) => e.code === "unavailable");
  assert.throws(() => notificationQueue({ ttlMs: NaN }));
});

test("Z6 privacy preview counts own rows; NaN clock fails closed",
  async (t) => {
    const { db, A, B, dA } = await pair(t);
    const room = uuid();
    await db.transaction(async (c) => {
      await c.query(
        "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
        [room, A]);
      const sess = uuid();
      await c.query(`INSERT INTO orbit_sessions
        (id,account_id,device_id,access_hash,access_until,expires_at)
        VALUES($1,$2,$3,'h',now()+interval '1h',now()+interval '1d')`,
        [sess, A, dA]);
      await c.query(
        "INSERT INTO orbit_refresh(hash,session_id) VALUES('rh1',$1)",
        [sess]);
      const [x, y] = A < B ? [A, B] : [B, A];
      await c.query(
        "INSERT INTO orbit_direct_pairs(a,b,room_id) VALUES($1,$2,$3)",
        [x, y, room]);
      await c.query(`INSERT INTO orbit_scheduled
        (id,account_id,device_id,room_id,revision,client_id,envelope,
         send_at,status,settled_at)
        VALUES($1,$2,$3,$4,1,$5,'AAAA',now(),'sent',now())`,
        [uuid(), A, dA, room, uuid()]);
      await c.query(
        "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,0,'h')",
        [room]);
      await c.query(`INSERT INTO orbit_mls_members
        (room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,0)`,
        [room, A, dA]);
      await c.query(`INSERT INTO orbit_mls_rekey_queue
        (id,room_id,device_id,reason) VALUES($1,$2,$3,'device_revoked')`,
        [uuid(), room, dA]);
    });
    const del = await db.transaction((c) => deletionPreview(c, A));
    // All undefined pre-fix.
    assert.equal(del.wouldDelete.refreshTokens, 1);
    assert.equal(del.wouldDelete.directPairs, 1);
    assert.equal(del.wouldDelete.scheduledSettled, 1);
    assert.equal(del.wouldDelete.mlsRekeyPending, 1);
    assert.equal(del.wouldDelete.roomsOwned, 1);
    assert.equal(del.wouldDelete.mlsRosterMemberships, 1);
    await assert.rejects(
      db.transaction((c) => exportPreview(c, A, NaN)),
      (e) => e.code === "unavailable");
    assert.throws(() => privacyService(db, async () => ({}), "now"));
  });
