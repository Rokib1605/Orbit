// B55-A adversarial probing of the B54-B surfaces
// (F05 memory-engine, F23 memory-search, F25
// live-translation, F22 message-teleport). Embedded
// PGlite only; no real-PG/device/two-phone claim, flags
// default OFF, 0/56 promoted, all text/envelopes
// server-readable plaintext-labelled (base64 is not
// encryption), F23 keyword-only (not AI), F25 owner
// glossary only (no MT).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { memoryEngineService } from "../memory-engine.mjs";
import { memorySearchService } from "../memory-search.mjs";
import { store } from "../../identity/store.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const b64 = (s) => Buffer.from(s).toString("base64url");
const EMOJI = "\u{1F600}"; // 1 code point, 2 UTF-16 units

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b] = [uuid(), uuid()];
  const devA = uuid(), devA2 = uuid(), devB = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b])
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
    for (const [d, id] of [[devA, a], [devA2, a], [devB, b]])
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id, deviceId) => (await s.issue(
    { issuer: "test", subject: id, deviceId })).access;
  const A = await issue(a, devA);
  const A2 = await issue(a, devA2);
  const B = await issue(b, devB);
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, A, A2, B, query,
    setNow: (v) => { now = v; } };
}

// BB55-1: BA54-4 parity. The four B54-B text validators
// lacked isWellFormed (a lone surrogate reached pg as a
// raw encoding error / silently stored replacement) and
// counted UTF-16 units, so text at the DB char_length
// cap in code points (e.g. 120 emoji title) was refused.
test("BB55-1 lone surrogates refused, code-point caps honoured (F05/F23/F25/F22)", async (t) => {
  const f = await fixture(t);
  const m = f.s.memoryEngine, q = f.s.memorySearch;
  const g = f.s.liveTranslation, d = f.s.messageTeleport;
  await m.optInSet(f.A, { on: true });
  const bad = "bad\ud800text";
  await assert.rejects(m.add(f.A, { clientId: uuid(),
    kind: "note", title: bad, note: "", sourceRef: "" }),
    code("invalid_request"));
  await assert.rejects(m.add(f.A, { clientId: uuid(),
    kind: "note", title: "ok", note: bad, sourceRef: "" }),
    code("invalid_request"));
  await assert.rejects(q.search(f.A, { query: bad, limit: 5 }),
    code("invalid_request"));
  await assert.rejects(q.save(f.A, { clientId: uuid(),
    query: bad }), code("invalid_request"));
  await assert.rejects(g.glossarySet(f.A, { clientId: uuid(),
    sourceLang: "en", targetLang: "bn", sourceText: bad,
    targetText: "x" }), code("invalid_request"));
  await assert.rejects(g.lookup(f.A, { sourceLang: "en",
    targetLang: "bn", text: bad }), code("invalid_request"));
  await assert.rejects(d.offer(f.A, { clientId: uuid(),
    label: bad, envelope: b64("x"), ttlSeconds: 60 }),
    code("invalid_request"));
  // Code-point caps: exactly at each DB char_length cap.
  const title = EMOJI.repeat(120);
  const added = await m.add(f.A, { clientId: uuid(),
    kind: "note", title, note: EMOJI.repeat(1000),
    sourceRef: EMOJI.repeat(200) });
  assert.equal(added.title, title);
  assert.equal((await q.search(f.A,
    { query: EMOJI.repeat(100), limit: 5 })).results.length, 1);
  const phrase = EMOJI.repeat(500);
  await g.glossarySet(f.A, { clientId: uuid(),
    sourceLang: "en", targetLang: "bn", sourceText: phrase,
    targetText: "x" });
  assert.equal((await g.lookup(f.A, { sourceLang: "en",
    targetLang: "bn", text: phrase })).found, true);
  const made = await d.offer(f.A, { clientId: uuid(),
    label: EMOJI.repeat(80), envelope: b64("x"),
    ttlSeconds: 60 });
  assert.equal(made.label, EMOJI.repeat(80));
  // One code point over each cap still refused.
  await assert.rejects(m.add(f.A, { clientId: uuid(),
    kind: "note", title: EMOJI.repeat(121), note: "",
    sourceRef: "" }), code("invalid_request"));
  await assert.rejects(d.offer(f.A, { clientId: uuid(),
    label: EMOJI.repeat(81), envelope: b64("x"),
    ttlSeconds: 60 }), code("invalid_request"));
});

// BB55-2: F23 reads/writes the F05 opt-in + entries
// tables but took advisory lock namespace 133 while F05
// took 132, so on real PG an opt-out/delete was not
// serialized against a concurrent search/save (embedded
// PGlite serializes transactions, so this guard captures
// the lock SQL each service issues and pins parity).
test("BB55-2 F05/F23 share one advisory lock namespace", async () => {
  const accountId = uuid(), deviceId = uuid();
  const resolve = async () => ({ accountId, deviceId });
  const captureLock = async (make, run) => {
    const seen = [];
    const sentinel = new Error("stop-after-lock");
    const database = { transaction: async (work) => work({
      query: async (sql) => { seen.push(sql); throw sentinel; },
    }) };
    await assert.rejects(run(make(database, resolve, () => NOW)),
      (e) => e === sentinel);
    const lockSql = seen.find((s) =>
      s.includes("pg_advisory_xact_lock"));
    assert.ok(lockSql, "service must take an advisory lock");
    return lockSql.match(/pg_advisory_xact_lock\((\d+),/)[1];
  };
  const engineNs = await captureLock(memoryEngineService,
    (svc) => svc.optInSet("access", { on: true }));
  const searchNs = await captureLock(memorySearchService,
    (svc) => svc.search("access", { query: "x", limit: 1 }));
  assert.equal(searchNs, engineNs);
});

// BB55-3: an expired live draft kept its plaintext
// envelope at rest until cleanup ran -- claim/cancel/
// list/replay all left state='live' + envelope in place,
// despite the documented claim/cancel/expiry nulling.
// Any own-account draft op must lazily expire it; a
// foreign claim must not mutate (or oracle) the row.
test("BB55-3 expired draft envelope nulled lazily on own ops, foreign claim inert", async (t) => {
  const f = await fixture(t);
  const d = f.s.messageTeleport;
  const offer = (label) => ({ clientId: uuid(), label,
    envelope: b64("secret " + label), ttlSeconds: 60 });
  const o1 = offer("one"), o2 = offer("two"), o3 = offer("three");
  const m1 = await d.offer(f.A, o1);
  const m2 = await d.offer(f.A, o2);
  // B's own draft isolates the list sweep from A's ops.
  const m3 = await d.offer(f.B, o3);
  f.setNow(NOW + 61000);
  const row = async (id) => (await f.query(
    "SELECT state, envelope FROM orbit_draft_handovers WHERE id=$1",
    [id]))[0];
  // Foreign claim: uniform unavailable, row untouched.
  await assert.rejects(d.claim(f.B, { id: m1.id }),
    code("unavailable"));
  assert.deepEqual([(await row(m1.id)).state,
    (await row(m1.id)).envelope], ["live", o1.envelope]);
  // Own other-device claim of expired: unavailable + nulled.
  await assert.rejects(d.claim(f.A2, { id: m1.id }),
    code("unavailable"));
  assert.deepEqual([(await row(m1.id)).state,
    (await row(m1.id)).envelope], ["expired", null]);
  // Cancel of expired: cancelled:false + nulled.
  assert.equal((await d.cancel(f.A, { id: m2.id })).cancelled,
    false);
  assert.deepEqual([(await row(m2.id)).state,
    (await row(m2.id)).envelope], ["expired", null]);
  // B's foreign claim above swept B's OWN expired draft
  // (m3) while leaving A's row untouched.
  assert.deepEqual([(await row(m3.id)).state,
    (await row(m3.id)).envelope], ["expired", null]);
  // List sweeps expired own drafts: fresh B draft, expire
  // it, list is the first B op since.
  const o4 = offer("four");
  const m4 = await d.offer(f.B, o4);
  f.setNow(NOW + 122000);
  assert.equal((await row(m4.id)).state, "live");
  assert.equal((await d.list(f.B, {})).drafts.length, 0);
  assert.deepEqual([(await row(m4.id)).state,
    (await row(m4.id)).envelope], ["expired", null]);
  // Replay after lazy expiry: tombstone, envelope never resent.
  const tomb = await d.offer(f.B, o4);
  assert.equal(tomb.state, "expired");
  assert.equal(tomb.envelope, undefined);
});

// BB55-4: F05 title/note may contain tab/newline but
// F23 queryOk refused every control character, so a
// multiline entry could never be searched by its own
// text. Query allows the same whitespace textOk allows;
// other controls stay refused.
test("BB55-4 multiline memory text is searchable by its own text", async (t) => {
  const f = await fixture(t);
  const m = f.s.memoryEngine, q = f.s.memorySearch;
  await m.optInSet(f.A, { on: true });
  await m.add(f.A, { clientId: uuid(), kind: "note",
    title: "line one\nline two", note: "a\tb", sourceRef: "" });
  assert.equal((await q.search(f.A,
    { query: "one\nline", limit: 5 })).results.length, 1);
  assert.equal((await q.search(f.A,
    { query: "a\tb", limit: 5 })).results.length, 1);
  await assert.rejects(q.search(f.A,
    { query: "a\u0007b", limit: 5 }), code("invalid_request"));
});

// BB55-5: B54-C gave identity-store prune/session/actor/
// rotate/invite one clock reading per op, but register()
// still read it four times (prune/seen/deadline/session)
// and authenticate() twice (seen/session): a flipping
// clock stamped a pending device seen/deadline hours
// ahead (approval-code window extended) and minted an
// authenticate session already past `until` at the seen
// time (fresh token sign_in, the B54-C session class).
test("BB55-5 identity register/authenticate one clock reading per op", () => {
  const T = NOW;
  let stable = T;
  const queue = [];
  const clock = () => (queue.length ? queue.shift() : stable);
  const s = store(":memory:", clock);
  const user = s.account("test", "subject-1", "Alias");
  const cred = (id) => ({ id, publicKey: new Uint8Array([1]),
    counter: 0 });
  s.register(user.id, cred("cred-1"), "first");
  queue.push(T, T + 2 * 3600_000, T + 2 * 3600_000,
    T + 2 * 3600_000);
  const pending = s.register(user.id, cred("cred-2"), "second");
  assert.ok(pending.code);
  queue.length = 0; // post-fix readings left unconsumed
  stable = T;
  const row = s.devices(user.id)
    .find((d) => d.status === "pending");
  assert.equal(row.seen, T);
  assert.equal(row.deadline, T + 5 * 60_000);
  queue.push(T + 2 * 3600_000, T);
  const tokens = s.authenticate(user.id, "cred-1", 0, 1);
  queue.length = 0;
  stable = T + 2 * 3600_000;
  assert.equal(s.actor(tokens.access).uid, user.id);
});
