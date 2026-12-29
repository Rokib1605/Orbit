// B42-B F31 Fair Meet (flag p3_fair_meet, default OFF,
// migration 038). Embedded PGlite only; no real-PG, device,
// or two-phone claim, 0/56 promoted. Self-reported travel
// minutes + candidate labels are server-readable plaintext;
// no GPS/coordinates/address book anywhere in the shape.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";

const code = (c) => (e) => e.code === c;
const OPS = ["fairmeet_create", "fairmeet_list", "fairmeet_report",
  "fairmeet_get", "fairmeet_cancel"];

async function fixture(t, clock) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  const room = uuid(), direct = uuid();
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
  });
  const s = clock ? sessions(db, clock) : sessions(db);
  const issue = async (svc, id) => (await svc.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all(
    [a, b, c, d].map((id) => issue(s, id)));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  return { db, s, a, b, c, d, room, direct, A, B, C, D, issue, rows };
}
const create = (f, access = f.A, over = {}) =>
  f.s.fairMeet.create(access, { room: f.room, clientId: uuid(),
    candidates: [{ label: "Mirpur 10" }, { label: "Dhanmondi" },
      { label: "Uttara" }], ...over });

test("p3_fair_meet flag: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B) // +039 date keeper (B43-B) + 040 since-left (B44-B)
  assert.equal(parseFlags("p3_fair_meet:on").get("p3_fair_meet"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const f = featureFlags("", mode, ack);
      assert.equal(f.enabled("p3_fair_meet"), false, mode);
      for (const op of OPS)
        assert.equal(f.opEnabled(op), false, `${mode} ${op}`);
    }
  for (const op of OPS) {
    assert.equal(featureFlags("p3_fair_meet:on", "lab", false)
      .opEnabled(op), true, op);
    assert.equal(featureFlags("p3_fair_meet:on", "staging", false)
      .opEnabled(op), false, op);
    assert.equal(featureFlags("p3_fair_meet:on", "staging", true)
      .opEnabled(op), true, op);
    for (const mode of ["production", "unknown"])
      assert.equal(featureFlags("p3_fair_meet:on", mode, true)
        .opEnabled(op), false, `${mode} ${op}`);
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "p3_fair_meet:on" }),
    /p3_fair_meet in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "p3_fair_meet:on" }), /p3_fair_meet/);
});

test("create/report/get: worst-first honest ranking, incomplete below complete, replay + conflict, restart", async (t) => {
  const f = await fixture(t);
  const clientId = uuid();
  const made = await create(f, f.A, { clientId });
  assert.equal(made.duplicate, false);
  assert.equal(made.fairMeet.room, f.room);
  assert.equal(made.fairMeet.createdBy, f.a);
  assert.equal(made.fairMeet.candidates.length, 3);
  assert.ok(made.fairMeet.candidates.every(
    (x) => x.reportedCount === 0 && x.worstMinutes === null &&
      x.medianMinutes === null && x.complete === false &&
      x.memberCount === 3 && x.myMinutes === null));
  assert.equal("winner" in made.fairMeet, false);
  const id = made.fairMeet.id;
  const [mirpur, dhanmondi, uttara] =
    [...made.fairMeet.candidates]
      .sort((x, y) => x.position - y.position).map((x) => x.candidate);
  // Exact replay dedupes; same clientId, other labels conflicts.
  const replay = await create(f, f.A, { clientId });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.fairMeet.id, id);
  await assert.rejects(create(f, f.A, { clientId,
    candidates: [{ label: "X" }, { label: "Y" }] }),
    code("id_conflict"));
  // A+B report all three; C reports only Mirpur.
  // Mirpur: 10,20,30 complete worst30 median20.
  // Dhanmondi: 5,15 incomplete worst15. Uttara: 60,60 incomplete.
  // Incomplete Dhanmondi (worst 15) must rank BELOW complete
  // Mirpur (worst 30): missing is never treated as 0/final.
  await f.s.fairMeet.report(f.A, { id, reports: [
    { candidate: mirpur, minutes: 10 },
    { candidate: dhanmondi, minutes: 5 },
    { candidate: uttara, minutes: 60 }] });
  await f.s.fairMeet.report(f.B, { id, reports: [
    { candidate: mirpur, minutes: 20 },
    { candidate: dhanmondi, minutes: 15 },
    { candidate: uttara, minutes: 60 }] });
  const afterC = await f.s.fairMeet.report(f.C, { id, reports: [
    { candidate: mirpur, minutes: 30 }] });
  assert.deepEqual(afterC.fairMeet.candidates.map((x) => x.label),
    ["Mirpur 10", "Dhanmondi", "Uttara"]);
  const [m, dh, u] = afterC.fairMeet.candidates;
  assert.deepEqual([m.worstMinutes, m.medianMinutes,
    m.reportedCount, m.complete, m.myMinutes], [30, 20, 3, true, 30]);
  assert.deepEqual([dh.worstMinutes, dh.medianMinutes,
    dh.reportedCount, dh.complete, dh.myMinutes],
    [15, 10, 2, false, null]);
  assert.equal(u.medianMinutes, 60);
  assert.ok(afterC.fairMeet.asOf);
  // Replace own report idempotently; abstain (minutes null)
  // withdraws it and the candidate becomes incomplete again.
  await f.s.fairMeet.report(f.C, { id, reports: [
    { candidate: mirpur, minutes: 30 }] });
  const abstained = await f.s.fairMeet.report(f.C, { id, reports: [
    { candidate: mirpur, minutes: null }] });
  assert.equal(abstained.fairMeet.candidates
    .find((x) => x.candidate === mirpur).reportedCount, 2);
  await f.s.fairMeet.report(f.C, { id, reports: [
    { candidate: mirpur, minutes: 30 }] });
  // List + restart persistence (fresh sessions over same db).
  const listed = await f.s.fairMeet.list(f.B, { room: f.room });
  assert.equal(listed.fairMeets.length, 1);
  assert.equal(listed.fairMeets[0].id, id);
  const s2 = sessions(f.db);
  const A2 = await f.issue(s2, f.a);
  const got = await s2.fairMeet.get(A2, { id });
  assert.equal(got.fairMeet.candidates[0].label, "Mirpur 10");
  // Privacy counts: creator + own reports.
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.fairMeetsCreated, 1);
  assert.equal(exp.categories.fairMeetReports, 3);
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.fairMeetReports, 3);
  assert.equal(del.retainedOrAnonymized.fairMeetsCreated, 1);
  const man = await f.s.privacy.exportManifestPreview(f.A);
  const sectionKeys = man.sections.flatMap(
    (s) => Object.keys(s.counts));
  assert.deepEqual([...sectionKeys].sort(),
    Object.keys(man.categories).sort());
});

test("authz/validation: non-member, direct room, roster move, bad shapes, no account field", async (t) => {
  const f = await fixture(t);
  const made = await create(f);
  const id = made.fairMeet.id;
  const cand = made.fairMeet.candidates[0].candidate;
  // Non-member D: every op indistinguishable unavailable.
  await assert.rejects(f.s.fairMeet.get(f.D, { id }),
    code("unavailable"));
  await assert.rejects(f.s.fairMeet.report(f.D, { id, reports: [
    { candidate: cand, minutes: 1 }] }), code("unavailable"));
  await assert.rejects(f.s.fairMeet.list(f.D, { room: f.room }),
    code("unavailable"));
  await assert.rejects(create(f, f.D), code("unavailable"));
  await assert.rejects(f.s.fairMeet.get(f.A, { id: uuid() }),
    code("unavailable"));
  // Direct rooms refused (group only, meetup parity).
  await assert.rejects(create(f, f.A, { room: f.direct }),
    code("unavailable"));
  // Shapes: candidate count/labels/dupes, minutes range/type,
  // duplicate candidate in one report, unknown candidate,
  // extra fields incl. account/coordinate smuggling.
  for (const bad of [
    { candidates: [{ label: "only" }] },
    { candidates: Array.from({ length: 9 },
      (_, i) => ({ label: "p" + i })) },
    { candidates: [{ label: "x" }, { label: " x " }] },
    { candidates: [{ label: "x".repeat(81) }, { label: "y" }] },
    { candidates: [{ label: "x", lat: 1 }, { label: "y" }] },
    { candidates: "nope" },
    { accountId: f.b },
  ]) await assert.rejects(create(f, f.A, bad),
    code("invalid_request"), JSON.stringify(bad));
  for (const bad of [
    { reports: [] },
    { reports: [{ candidate: cand, minutes: -1 }] },
    { reports: [{ candidate: cand, minutes: 601 }] },
    { reports: [{ candidate: cand, minutes: 1.5 }] },
    { reports: [{ candidate: cand, minutes: "10" }] },
    { reports: [{ candidate: cand, minutes: 1 },
      { candidate: cand, minutes: 2 }] },
    { reports: [{ candidate: cand, minutes: 1, accountId: f.b }] },
  ]) await assert.rejects(
    f.s.fairMeet.report(f.A, { id, ...bad }),
    code("invalid_request"), JSON.stringify(bad));
  await assert.rejects(f.s.fairMeet.report(f.A, { id, reports: [
    { candidate: uuid(), minutes: 1 }] }), code("unavailable"));
  await assert.rejects(f.s.fairMeet.get("garbage", { id }),
    code("sign_in"));
  // Roster move retires the comparison (revision parity with
  // polls/meetups): labels/reports never reach later joiners.
  await f.db.transaction((q) => q.query(
    `UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1`,
    [f.room]));
  await assert.rejects(f.s.fairMeet.get(f.A, { id }),
    code("unavailable"));
  await assert.rejects(f.s.fairMeet.report(f.A, { id, reports: [
    { candidate: cand, minutes: 1 }] }), code("unavailable"));
  assert.equal((await f.s.fairMeet.list(f.A, { room: f.room }))
    .fairMeets.length, 0);
});

test("cancel deletes candidates+reports, creator/owner only, idempotent; cap 50/room", async (t) => {
  const f = await fixture(t);
  const made = await create(f);
  const id = made.fairMeet.id;
  const cand = made.fairMeet.candidates[0].candidate;
  await f.s.fairMeet.report(f.B, { id, reports: [
    { candidate: cand, minutes: 25 }] });
  // B is neither creator nor owner.
  await assert.rejects(f.s.fairMeet.cancel(f.B, { id }),
    code("unavailable"));
  assert.deepEqual(await f.s.fairMeet.cancel(f.A, { id }),
    { id, cancelled: true });
  assert.equal(await f.rows("orbit_fairmeet_candidates"), 0);
  assert.equal(await f.rows("orbit_fairmeet_reports"), 0);
  await assert.rejects(f.s.fairMeet.get(f.A, { id }),
    code("unavailable"));
  // Exact cancel replay by creator still succeeds (tombstone).
  assert.deepEqual(await f.s.fairMeet.cancel(f.A, { id }),
    { id, cancelled: true });
  // Cap: 50 open current-revision comparisons per room.
  for (let i = 0; i < 50; i++) await create(f);
  await assert.rejects(create(f), code("rate_limited"));
});

test("expiry: 180-day bound fails closed for get/report/list", async (t) => {
  let now = Date.now();
  const f = await fixture(t, () => now);
  const made = await create(f);
  const id = made.fairMeet.id;
  now += 181 * 24 * 3600 * 1000;
  // Session itself is long expired at +181d; re-issue at the
  // advanced clock so only the fair-meet expiry is exercised.
  const A2 = await f.issue(f.s, f.a);
  await assert.rejects(f.s.fairMeet.get(A2, { id }),
    code("unavailable"));
  assert.equal((await f.s.fairMeet.list(A2, { room: f.room }))
    .fairMeets.length, 0);
});

test("rpc: flag-off uniform unavailable + zero writes, flag-on round-trip, extra field refused", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  const call = (h, op, data) =>
    h(f.A, { version: 1, op, data });
  for (const [op, data] of [
    ["fairmeet_create", { room: f.room, clientId: uuid(),
      candidates: [{ label: "x" }, { label: "y" }] }],
    ["fairmeet_create", { bogus: true }],
    ["fairmeet_get", { id: uuid() }],
    ["fairmeet_report", { id: uuid(), reports: [] }],
    ["fairmeet_list", { room: f.room }],
    ["fairmeet_cancel", { id: uuid() }],
  ]) {
    const res = await call(off, op, data);
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_fairmeets"), 0);
  const on = rpc(f.s, featureFlags("p3_fair_meet:on", "lab", false));
  const made = await call(on, "fairmeet_create",
    { room: f.room, clientId: uuid(),
      candidates: [{ label: "x" }, { label: "y" }] });
  assert.equal(made.status, 200);
  const id = made.body.result.fairMeet.id;
  const cand = made.body.result.fairMeet.candidates[0].candidate;
  const rep = await call(on, "fairmeet_report", { id, reports: [
    { candidate: cand, minutes: 12 }] });
  assert.equal(rep.status, 200);
  const extra = await call(on, "fairmeet_get",
    { id, accountId: f.b });
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error.code, "invalid_request");
});
