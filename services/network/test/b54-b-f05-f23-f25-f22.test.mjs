// B54-B F05 Memory Engine (pri31) + F23 Memory Search
// (pri32) + F25 Live Translation (pri33) + F22 Message
// Teleportation (pri34); pri19-30 implemented earlier,
// F03/F13/F24 blocked design-only, skipped. Embedded
// PGlite only; no real-PG/device/two-phone claim, 0/56.
// F23 is keyword search, NOT AI; F25 is owner-glossary
// lookup, NO machine translation. All text/envelopes
// server-readable plaintext until P01+P02; base64 is
// not encryption.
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
  ["f05_memory_engine", ["memory_opt_in_set", "memory_add",
    "memory_list", "memory_delete"]],
  ["f23_memory_search", ["memory_search",
    "memory_search_save", "memory_search_list",
    "memory_search_delete"]],
  ["f25_live_translation", ["glossary_set", "glossary_list",
    "glossary_delete", "translate_lookup"]],
  ["f22_message_teleport", ["draft_offer", "draft_list",
    "draft_claim", "draft_cancel"]],
];
const ALL_OPS = FLAGS.flatMap(([, ops]) => ops);
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const b64 = (s) => Buffer.from(s).toString("base64url");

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
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, A, A2, B, rows, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("flags: all four default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B)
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

test("F05 memory: opt-in gate, add/replay/conflict, list, delete nulls text, exact fields", async (t) => {
  const f = await fixture(t);
  const m = f.s.memoryEngine;
  const entry = { clientId: uuid(), kind: "moment",
    title: "River picnic", note: "With friends",
    sourceRef: "room-label-1" };
  await assert.rejects(m.add(f.A, entry), code("unavailable"));
  await assert.rejects(m.list(f.A, {}), code("unavailable"));
  assert.deepEqual(await m.optInSet(f.A, { on: true }),
    { on: true });
  const added = await m.add(f.A, entry);
  assert.equal(added.duplicate, false);
  assert.equal(added.title, "River picnic");
  const replay = await m.add(f.A, entry);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, added.id);
  await assert.rejects(m.add(f.A,
    { ...entry, title: "Other" }), code("id_conflict"));
  await assert.rejects(m.add(f.A, { ...entry,
    clientId: uuid(), kind: "secret" }),
    code("invalid_request"));
  await assert.rejects(m.add(f.A, { ...entry,
    clientId: uuid(), extra: 1 }), code("invalid_request"));
  // Getter-flip: title read once (snapshot-once exact).
  let reads = 0;
  const evil = { ...entry, clientId: uuid(),
    get title() { return ++reads === 1 ? "Once" : "Twice"; } };
  assert.equal((await m.add(f.A, evil)).title, "Once");
  assert.equal((await m.list(f.A, {})).entries.length, 2);
  // Foreign delete is uniform unavailable; own delete
  // nulls text and is idempotent; replay shows tombstone.
  await assert.rejects(m.remove(f.B, { id: added.id }),
    code("unavailable"));
  assert.deepEqual(await m.remove(f.A, { id: added.id }),
    { id: added.id, deleted: true });
  assert.deepEqual(await m.remove(f.A, { id: added.id }),
    { id: added.id, deleted: false });
  const row = (await f.query(
    "SELECT title, note, source_ref FROM orbit_memory_entries WHERE id=$1",
    [added.id]))[0];
  assert.deepEqual([row.title, row.note, row.source_ref],
    [null, null, null]);
  const tomb = await m.add(f.A, entry);
  assert.equal(tomb.state, "deleted");
  assert.equal(tomb.title, null);
  // Opt-out blocks list but not delete.
  await m.optInSet(f.A, { on: false });
  await assert.rejects(m.list(f.A, {}), code("unavailable"));
  const rest = (await f.query(
    "SELECT id FROM orbit_memory_entries WHERE state='active'"))[0];
  assert.equal((await m.remove(f.A, { id: rest.id })).deleted,
    true);
});

test("F23 search: keyword only over own opted-in entries, saved searches, wildcard escaped", async (t) => {
  const f = await fixture(t);
  const m = f.s.memoryEngine, q = f.s.memorySearch;
  await assert.rejects(q.search(f.A,
    { query: "river", limit: 10 }), code("unavailable"));
  await m.optInSet(f.A, { on: true });
  await m.optInSet(f.B, { on: true });
  await m.add(f.A, { clientId: uuid(), kind: "note",
    title: "River picnic", note: "100% fun", sourceRef: "" });
  await m.add(f.B, { clientId: uuid(), kind: "note",
    title: "River secret", note: "", sourceRef: "" });
  const hit = await q.search(f.A, { query: "river", limit: 10 });
  assert.equal(hit.method, "keyword");
  assert.equal(hit.results.length, 1);
  assert.equal(hit.results[0].title, "River picnic");
  // % is literal, not a wildcard.
  assert.equal((await q.search(f.A,
    { query: "%", limit: 10 })).results.length, 1);
  assert.equal((await q.search(f.A,
    { query: "_iver", limit: 10 })).results.length, 0);
  await assert.rejects(q.search(f.A,
    { query: "x", limit: 0 }), code("invalid_request"));
  const saved = await q.save(f.A,
    { clientId: uuid(), query: "river" });
  assert.equal(saved.duplicate, false);
  const cid = saved.id;
  assert.equal((await q.list(f.A, {})).searches.length, 1);
  await assert.rejects(q.remove(f.B, { id: cid }),
    code("unavailable"));
  assert.equal((await q.remove(f.A, { id: cid })).deleted, true);
  assert.equal((await q.remove(f.A, { id: cid })).deleted, false);
  const row = (await f.query(
    "SELECT query FROM orbit_memory_searches WHERE id=$1",
    [cid]))[0];
  assert.equal(row.query, null);
});

test("F25 glossary: own entries only, exact lookup, no MT fallback, clash + replay", async (t) => {
  const f = await fixture(t);
  const g = f.s.liveTranslation;
  const entry = { clientId: uuid(), sourceLang: "bn",
    targetLang: "en", sourceText: "বন্ধু",
    targetText: "friend" };
  const added = await g.glossarySet(f.A, entry);
  assert.equal(added.duplicate, false);
  assert.equal((await g.glossarySet(f.A, entry)).duplicate,
    true);
  await assert.rejects(g.glossarySet(f.A,
    { ...entry, targetText: "pal" }), code("id_conflict"));
  await assert.rejects(g.glossarySet(f.A,
    { ...entry, clientId: uuid(), targetText: "pal" }),
    code("id_conflict"));
  await assert.rejects(g.glossarySet(f.A, { ...entry,
    clientId: uuid(), targetLang: "bn" }),
    code("invalid_request"));
  const hit = await g.lookup(f.A, { sourceLang: "bn",
    targetLang: "en", text: "বন্ধু" });
  assert.deepEqual([hit.found, hit.method, hit.translation],
    [true, "glossary", "friend"]);
  // No MT: unknown phrase and other account both miss.
  const miss = await g.lookup(f.A, { sourceLang: "bn",
    targetLang: "en", text: "অজানা" });
  assert.deepEqual([miss.found, miss.translation],
    [false, null]);
  assert.equal((await g.lookup(f.B, { sourceLang: "bn",
    targetLang: "en", text: "বন্ধু" })).found, false);
  assert.equal((await g.glossaryList(f.A, {})).entries.length, 1);
  await assert.rejects(g.glossaryDelete(f.B, { id: added.id }),
    code("unavailable"));
  assert.equal((await g.glossaryDelete(f.A,
    { id: added.id })).deleted, true);
  assert.equal((await g.lookup(f.A, { sourceLang: "bn",
    targetLang: "en", text: "বন্ধু" })).found, false);
});

test("F22 draft teleport: own other-device claim once, envelope nulled, expiry/cancel", async (t) => {
  const f = await fixture(t);
  const d = f.s.messageTeleport;
  const offer = { clientId: uuid(), label: "draft 1",
    envelope: b64("hello draft"), ttlSeconds: 600 };
  const made = await d.offer(f.A, offer);
  assert.equal(made.duplicate, false);
  assert.equal((await d.offer(f.A, offer)).duplicate, true);
  await assert.rejects(d.offer(f.A,
    { ...offer, label: "other" }), code("id_conflict"));
  await assert.rejects(d.offer(f.A, { ...offer,
    clientId: uuid(), ttlSeconds: 30 }),
    code("invalid_request"));
  const listed = await d.list(f.A, {});
  assert.equal(listed.drafts.length, 1);
  assert.equal(listed.drafts[0].envelope, undefined);
  // Same device and foreign account: uniform unavailable.
  await assert.rejects(d.claim(f.A, { id: made.id }),
    code("unavailable"));
  await assert.rejects(d.claim(f.B, { id: made.id }),
    code("unavailable"));
  const claimed = await d.claim(f.A2, { id: made.id });
  assert.equal(claimed.envelope, offer.envelope);
  await assert.rejects(d.claim(f.A2, { id: made.id }),
    code("unavailable"));
  const row = (await f.query(
    "SELECT envelope, state FROM orbit_draft_handovers WHERE id=$1",
    [made.id]))[0];
  assert.deepEqual([row.envelope, row.state],
    [null, "claimed"]);
  // Replay after claim: tombstone, envelope never resent.
  const tomb = await d.offer(f.A, offer);
  assert.equal(tomb.state, "claimed");
  assert.equal(tomb.envelope, undefined);
  // Cancel + expiry paths.
  const second = await d.offer(f.A, { ...offer,
    clientId: uuid(), label: "draft 2" });
  assert.equal((await d.cancel(f.A,
    { id: second.id })).cancelled, true);
  assert.equal((await d.cancel(f.A,
    { id: second.id })).cancelled, false);
  const third = await d.offer(f.A, { ...offer,
    clientId: uuid(), label: "draft 3", ttlSeconds: 60 });
  f.setNow(NOW + 61000);
  await assert.rejects(d.claim(f.A2, { id: third.id }),
    code("unavailable"));
  assert.equal((await d.list(f.A, {})).drafts.length, 0);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ALL_OPS) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  for (const table of ["orbit_memory_optins",
      "orbit_memory_entries", "orbit_memory_searches",
      "orbit_translation_glossary", "orbit_draft_handovers"])
    assert.equal(await f.rows(table), 0, table);
  const on = rpc(f.s, featureFlags(
    "f05_memory_engine:on,f23_memory_search:on," +
    "f25_live_translation:on,f22_message_teleport:on",
    "lab", false));
  for (const [op, data] of [
    ["memory_opt_in_set", { on: true }],
    ["memory_add", { clientId: uuid(), kind: "note",
      title: "T", note: "", sourceRef: "" }],
    ["memory_search_save", { clientId: uuid(), query: "T" }],
    ["glossary_set", { clientId: uuid(), sourceLang: "en",
      targetLang: "bn", sourceText: "friend",
      targetText: "বন্ধু" }],
    ["draft_offer", { clientId: uuid(), label: "d",
      envelope: b64("x"), ttlSeconds: 60 }],
  ]) {
    const r = await on(f.A, { version: 1, op, data });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.equal(preview.categories.memoryEntries, 2);
  assert.equal(preview.categories.memorySearches, 1);
  assert.equal(preview.categories.translationGlossary, 1);
  assert.equal(preview.categories.draftHandovers, 1);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  for (const k of ["memoryEntries", "memorySearches",
      "translationGlossary", "draftHandovers"])
    assert.equal(deletion.wouldDelete[k],
      preview.categories[k], k);
  const manifest =
    await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  for (const k of ["memoryEntries", "memorySearches",
      "translationGlossary", "draftHandovers"])
    assert.ok(picked.includes(k), k);
  // Cleanup: draft expires (envelope nulled); tombstones
  // reaped after backdating past 30 d.
  await f.s.memoryEngine.remove(f.A, { id: (await f.query(
    "SELECT id FROM orbit_memory_entries"))[0].id });
  await f.s.memorySearch.remove(f.A, { id: (await f.query(
    "SELECT id FROM orbit_memory_searches"))[0].id });
  await f.s.liveTranslation.glossaryDelete(f.A,
    { id: (await f.query(
      "SELECT id FROM orbit_translation_glossary"))[0].id });
  f.setNow(NOW + 61000);
  let counts = await databaseCleanup(f.db,
    () => f.now()).runOnce();
  assert.equal(counts.draftsExpired, 1);
  const old = new Date(NOW - 31 * 86400_000);
  for (const table of ["orbit_memory_entries",
      "orbit_memory_searches", "orbit_translation_glossary"])
    await f.query(`UPDATE ${table} SET deleted_at=$1`, [old]);
  await f.query(
    "UPDATE orbit_draft_handovers SET terminal_at=$1", [old]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.memoryReaped, 1);
  assert.equal(counts.memorySearchReaped, 1);
  assert.equal(counts.glossaryReaped, 1);
  assert.equal(counts.draftsReaped, 1);
});
