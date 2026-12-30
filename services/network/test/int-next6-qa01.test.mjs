// INT-next6 QA01 targeted contract tests (child B).
// Closes QA01 register gaps D13 (myVote had zero assertions),
// D14 (flags a07 test omitted attachment_grant/redeem), the
// devices exact-shape / non-null keyThumbprint gap (QA01 §2, D10),
// and poll_convert exact 7 keys incl. cancelledAt (QA01 §3, D4).
// Embedded PGlite via testDatabase unless ORBIT_TEST_DATABASE_URL
// points at disposable local PostgreSQL (fixture enforces that).
// In-process service/rpc results carry JS Date objects; over
// HTTP/JSON they serialize to ISO-8601 strings. No flag is enabled
// for production here; the a07 test asserts flag-OFF behaviour.
import { createHash, generateKeyPairSync, randomUUID as uuid }
  from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const keys = (v) => Object.keys(v).sort();
const POLL_KEYS = ["closed", "closesAt", "counts", "id", "myVote",
  "options", "question", "rev", "room"];
const CONVERT_KEYS = ["cancelledAt", "duplicate", "id", "option",
  "poll", "room", "startsAt"];
const DEVICE_KEYS = ["createdAt", "current", "id", "keyThumbprint",
  "label", "lastSeenAt", "revokedAt"];

// RFC 7638 JWK thumbprint for an EC P-256 key, computed
// independently of the server (which uses jose's
// calculateJwkThumbprint in enrollment.mjs/device-approval.mjs):
// SHA-256 of the canonical JSON of required members in
// lexicographic order, base64url. 43 chars, NOT an SPKI hash.
function jwkThumbprint(publicKey) {
  const jwk = publicKey.export({ format: "jwk" });
  assert.equal(jwk.kty, "EC");
  assert.equal(jwk.crv, "P-256");
  const canonical = JSON.stringify(
    { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return createHash("sha256").update(canonical).digest("base64url");
}

test("QA01 D13/D4 myVote lifecycle, poll_convert exact keys, minimized stub",
  async (t) => {
    const db = await testDatabase(t);
    const a = { accountId: uuid(), deviceId: uuid(), device2: uuid() };
    const b = { accountId: uuid(), deviceId: uuid() };
    const room = uuid();
    await db.transaction(async (c) => {
      for (const p of [a, b]) {
        await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
          [p.accountId, p.accountId]);
        await c.query(
          "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
          [p.deviceId, p.accountId]);
      }
      await c.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [a.device2, a.accountId]);
      await c.query(
        "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
        [room, a.accountId]);
      for (const p of [a, b])
        await c.query(
          "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [room, p.accountId]);
    });
    const s = sessions(db);
    const issue = async (p, deviceId = p.deviceId) =>
      (await s.issue(
        { issuer: "test", subject: p.accountId, deviceId })).access;
    const [aTok, aTok2, bTok] =
      [await issue(a), await issue(a, a.device2), await issue(b)];

    // Create: exact 9 keys, creator myVote is null before voting.
    const created = await s.polls.create(aTok, {
      poll: uuid(), room, rev: 1,
      question: "শুক্রবার কোথায় যাবো?",
      options: ["Chikli Lake", "Campus adda", "River bank"],
    });
    assert.deepEqual(keys(created), POLL_KEYS);
    assert.equal(created.myVote, null);
    assert.deepEqual(created.counts, [0, 0, 0]);
    assert.equal(created.closed, false);
    assert.equal(created.closesAt, null);
    const poll = created.id;

    // Another member who has not voted also sees myVote null.
    let r = await s.polls.get(bTok, { poll });
    assert.deepEqual(keys(r), POLL_KEYS);
    assert.equal(r.myVote, null);

    // Vote: myVote becomes the caller's option index; the other
    // account still sees null (per-account, not global).
    r = await s.polls.vote(aTok, { poll, option: 0 });
    assert.equal(r.myVote, 0);
    assert.deepEqual(r.counts, [1, 0, 0]);
    r = await s.polls.get(bTok, { poll });
    assert.equal(r.myVote, null);
    assert.deepEqual(r.counts, [1, 0, 0]);

    // Same account on a second device sees the same myVote.
    r = await s.polls.get(aTok2, { poll });
    assert.equal(r.myVote, 0);

    // B votes, then changes vote: myVote tracks the change and
    // counts move with it; A's myVote is unaffected.
    r = await s.polls.vote(bTok, { poll, option: 1 });
    assert.equal(r.myVote, 1);
    assert.deepEqual(r.counts, [1, 1, 0]);
    r = await s.polls.vote(bTok, { poll, option: 2 });
    assert.equal(r.myVote, 2);
    assert.deepEqual(r.counts, [1, 0, 1]);
    r = await s.polls.get(aTok, { poll });
    assert.equal(r.myVote, 0);

    // After close myVote stays set for both voters; voting is
    // rejected and does not move myVote.
    r = await s.polls.close(aTok, { poll });
    assert.deepEqual(keys(r), POLL_KEYS);
    assert.equal(r.closed, true);
    assert.equal(r.myVote, 0);
    r = await s.polls.get(bTok, { poll });
    assert.equal(r.closed, true);
    assert.equal(r.myVote, 2);
    await assert.rejects(s.polls.vote(bTok, { poll, option: 0 }),
      (e) => e.code === "unavailable");
    assert.equal((await s.polls.get(bTok, { poll })).myVote, 2);

    // poll_convert (D4): exact 7 keys, cancelledAt present and
    // null, duplicate false first time. Counts [1,0,1]: option 2
    // is a tied winner with count > 0.
    const startsAt = Date.now() + 86400_000;
    const converted = await s.polls.convert(aTok,
      { poll, option: 2, startsAt });
    assert.deepEqual(keys(converted), CONVERT_KEYS);
    assert.equal(converted.cancelledAt, null);
    assert.equal(converted.duplicate, false);
    assert.equal(converted.room, room);
    assert.equal(converted.poll, poll);
    assert.equal(converted.option, 2);
    assert.ok(converted.startsAt instanceof Date);
    assert.equal(+converted.startsAt, startsAt);

    // Idempotent replay: same meetup id, duplicate true,
    // cancelledAt still present and null, still exactly 7 keys.
    const replay = await s.polls.convert(aTok,
      { poll, option: 2, startsAt });
    assert.deepEqual(keys(replay), CONVERT_KEYS);
    assert.equal(replay.id, converted.id);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.cancelledAt, null);
    // Differing replay conflicts instead of silently converting.
    await assert.rejects(
      s.polls.convert(aTok, { poll, option: 2, startsAt: startsAt + 1000 }),
      (e) => e.code === "id_conflict");

    // Minimized stub (rev05 pattern): backdate closure past the
    // 180-day retention window, run real cleanup, then read.
    // Cleanup nulls question/options AND deletes per-account vote
    // rows (cleanup.mjs REV-06 CL-2), so the served stub is
    // question null, options [], counts [], closed true and
    // myVote null. NOTE: QA01 §3 said myVote "may remain non-null"
    // after minimization; that is not what the code serves once
    // cleanup has run (clients must still bounds-check myVote
    // before indexing options, per the pinned contract).
    await db.transaction((c) => c.query(
      "UPDATE orbit_polls SET closed_at=$2 WHERE id=$1",
      [poll, new Date(Date.now() - 200 * 86400_000)]));
    const counts = await databaseCleanup(db).runOnce();
    assert.ok(counts.pollsMinimized >= 1,
      `pollsMinimized=${counts.pollsMinimized}`);
    assert.ok(counts.pollVotes >= 2, `pollVotes=${counts.pollVotes}`);
    r = await s.polls.get(aTok, { poll });
    assert.deepEqual(keys(r), POLL_KEYS);
    assert.equal(r.question, null);
    assert.deepEqual(r.options, []);
    assert.deepEqual(r.counts, []);
    assert.equal(r.closed, true);
    assert.equal(r.myVote, null);
    r = await s.polls.get(bTok, { poll });
    assert.equal(r.myVote, null);
  });

test("QA01 devices exact 7 keys incl. revoked, keyThumbprint round-trip",
  async (t) => {
    const db = await testDatabase(t);
    const account = uuid(), other = uuid();
    const keyed = uuid(), keyless = uuid(), revoked = uuid(),
      foreign = uuid();
    const keyedThumb = jwkThumbprint(generateKeyPairSync("ec",
      { namedCurve: "prime256v1" }).publicKey);
    const revokedThumb = jwkThumbprint(generateKeyPairSync("ec",
      { namedCurve: "prime256v1" }).publicKey);
    assert.match(keyedThumb, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(keyedThumb, revokedThumb);
    const base = Date.now() - 3600_000;
    await db.transaction(async (c) => {
      for (const id of [account, other])
        await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
          [id, id]);
      // Explicit created_at pins the created_at,id ordering.
      const dev = (id, acct, offsetMs) => c.query(
        `INSERT INTO orbit_devices(id,account_id,created_at)
         VALUES($1,$2,$3)`, [id, acct, new Date(base + offsetMs)]);
      await dev(keyed, account, 0);
      await dev(keyless, account, 1000);
      await dev(revoked, account, 2000);
      await dev(foreign, other, 0);
      await c.query(
        "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
        [keyed, keyedThumb]);
      await c.query(
        "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
        [revoked, revokedThumb]);
    });
    const s = sessions(db);
    const tok = (await s.issue(
      { issuer: "test", subject: account, deviceId: keyed })).access;
    // Revoke the third device through the real op; it must stay
    // in the list (QA01 §2/D10), thumbprint binding retained.
    await s.revokeDevice(tok, revoked);

    const call = rpc(s);
    const r = await call(tok, { version: 1, op: "devices", data: {} });
    assert.equal(r.status, 200);
    const list = r.body.result;
    assert.ok(Array.isArray(list));
    // Own devices only, revoked included, created_at order.
    assert.deepEqual(list.map((d) => d.id), [keyed, keyless, revoked]);
    for (const d of list) assert.deepEqual(keys(d), DEVICE_KEYS);

    const [dKeyed, dKeyless, dRevoked] = list;
    // Non-null thumbprint round-trips exactly as enrolled
    // (RFC 7638 value computed independently above).
    assert.equal(dKeyed.keyThumbprint, keyedThumb);
    assert.equal(dKeyed.current, true);
    assert.equal(dKeyed.label, null);
    assert.equal(dKeyed.revokedAt, null);
    assert.ok(dKeyed.createdAt instanceof Date);
    assert.equal(+dKeyed.createdAt, base);
    assert.ok(dKeyed.lastSeenAt === null ||
      dKeyed.lastSeenAt instanceof Date);

    assert.equal(dKeyless.keyThumbprint, null);
    assert.equal(dKeyless.current, false);
    assert.equal(dKeyless.label, null);
    assert.equal(dKeyless.revokedAt, null);

    assert.equal(dRevoked.keyThumbprint, revokedThumb);
    assert.equal(dRevoked.current, false);
    assert.ok(dRevoked.revokedAt instanceof Date);

    // Direct service call agrees with the rpc surface.
    const direct = await s.devices(tok);
    assert.deepEqual(direct.map((d) => d.id), [keyed, keyless, revoked]);
    assert.equal(direct[0].keyThumbprint, keyedThumb);
  });

test("QA01 D14 a07 off gates attachment_grant and attachment_grant_redeem",
  async () => {
    // Registry level: both grant ops belong to a07 and are off
    // with a07:off; production forces a07 off even if asked on.
    const off = featureFlags("a07:off", "lab", false);
    for (const op of ["attachment_reserve", "attachment_complete",
      "attachment_list", "attachment_remove", "attachment_grant",
      "attachment_grant_redeem", "push_register", "push_unregister"])
      assert.equal(off.opEnabled(op), false, op);
    assert.equal(off.enabled("a07"), false);
    const prod = featureFlags("a07:on", "production", false);
    assert.equal(prod.opEnabled("attachment_grant"), false);
    assert.equal(prod.opEnabled("attachment_grant_redeem"), false);

    // RPC level: well-formed grant/redeem requests (shape checks
    // run before the flag check, QA01 D9) return 403 unavailable
    // and never reach a handler. The stub session deliberately
    // has no attachments service: reaching the handler would
    // surface as 500 internal_error, not 403.
    const stub = { relationships: {}, delivery: {} };
    const call = rpc(stub, off);
    for (const [op, data] of [
      ["attachment_grant", { id: uuid() }],
      ["attachment_grant_redeem", { grant: "synthetic-grant-token" }],
    ]) {
      const r = await call("synthetic-access-token",
        { version: 1, op, data });
      assert.equal(r.status, 403, op);
      assert.deepEqual(r.body, { version: 1, error: { code: "unavailable" } });
    }
  });
