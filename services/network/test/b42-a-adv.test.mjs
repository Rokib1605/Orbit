// B42-A adversarial fold probe: B41 merged277 3-way merges
// (sessions mood A + branches B + pushVault C; server b37 seam A
// + pushVault C; flags p3 ops B + vault comment C; database
// 036+037) ran targeted only. These tests pin the overlaps
// interacting in ONE instance/process/DB: mood + branches +
// sealed vault coexisting, mixed rpc flag states, privacy
// previews counting every folded own-data table, migration
// upgrade 035 -> 038 with live rows, combined flag defaults,
// and the server entrypoint seams. Gates off, 0/56 promoted.
import { randomUUID as uuid, randomBytes } from "node:crypto";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { migrate, schemaVersion } from "../database.mjs";

const KEY = randomBytes(32);
const TOKEN = "synthetic-fcm-token-b42a-0123456789";
const env = (s) => Buffer.from(s).toString("base64url");

async function fixture(t, options = {}) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), room = uuid();
  const dev = new Map([[a, uuid()], [b, uuid()]]);
  await db.transaction(async (q) => {
    for (const id of [a, b]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, Date.now, options);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const A = await issue(a), B = await issue(b);
  const anchor = (await s.delivery.send(A, { room, rev: 1,
    clientId: uuid(), envelope: env("anchor") })).event;
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  return { db, s, a, b, dev, room, A, B, anchor, rows };
}

test("fold: mood + branches + sealed vault coexist; privacy previews count all folded tables", async (t) => {
  const f = await fixture(t, {
    webrtcSignalHardening: true,
    pushVault: { enabled: true, key: KEY } });
  assert.equal(typeof f.s.mood?.set, "function");
  assert.equal(typeof f.s.branches?.create, "function");
  await f.s.mood.set(f.A, { scope: "self", mood: "calm" });
  const made = await f.s.branches.create(f.A, { room: f.room,
    rev: 1, clientId: uuid(), anchor: f.anchor.id });
  const branch = made.branch.branch;
  await f.s.branches.send(f.B, { room: f.room, branch, rev: 1,
    clientId: uuid(), envelope: env("branch one") });
  await f.s.pushTokens.register(f.A,
    { provider: "fcm", token: TOKEN });
  assert.equal(await f.rows("orbit_push_vault"), 1);
  const resolved = await f.s.pushTokens.resolveForDispatch(
    { deviceId: f.dev.get(f.a), provider: "fcm" });
  assert.equal(resolved, TOKEN);
  // Privacy previews must count every folded own-data table:
  // mood (B39-B), branches (B41-B) and the sealed vault (B41-C)
  // alongside the hash-only push token row.
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.moodPrefs, 1);
  assert.equal(exp.categories.branchesCreated, 1);
  assert.equal(exp.categories.pushTokens, 1);
  assert.equal(exp.categories.pushVault, 1,
    "sealed vault rows counted in export preview");
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const sectionKeys = manifest.sections
    .flatMap((s) => Object.keys(s.counts)).sort();
  assert.deepEqual(sectionKeys,
    Object.keys(manifest.categories).sort(),
    "manifest sections partition categories exactly");
  const notif = manifest.sections
    .find((s) => s.name === "notifications_and_invites");
  assert.equal(notif.counts.pushVault, 1);
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.moodPrefs, 1);
  assert.equal(del.wouldDelete.pushTokens, 1);
  assert.equal(del.wouldDelete.pushVault, 1,
    "sealed vault rows listed under wouldDelete");
  assert.equal(del.retainedOrAnonymized.branchesCreated, 1);
  // Unregister cascades only the vault/token; mood + branch stay.
  await f.s.pushTokens.unregister(f.A, { provider: "fcm" });
  assert.equal(await f.rows("orbit_push_vault"), 0);
  assert.equal(await f.rows("orbit_branches"), 1);
  assert.equal((await f.s.mood.list(f.A)).self.mood, "calm");
  const exp2 = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp2.categories.pushVault, 0);
  assert.equal(exp2.categories.pushTokens, 0);
});

test("fold: mixed rpc flags gate mood/branches/push independently, zero writes when off", async (t) => {
  const f = await fixture(t,
    { pushVault: { enabled: true, key: KEY } });
  const call = (handler, op, data) =>
    handler(f.A, { version: 1, op, data });
  // Mood on, branches + a07 off.
  const moodOnly = rpc(f.s, featureFlags(
    "f20_mood:on,a07:off,p3_parallel_chat:off", "lab", false));
  const moodRes = await call(moodOnly, "mood_set",
    { scope: "self", mood: "calm" });
  assert.equal(moodRes.status, 200);
  for (const [op, data] of [
    ["branch_create", { room: f.room, rev: 1, clientId: uuid(),
      anchor: f.anchor.id }],
    ["push_register", { provider: "fcm", token: TOKEN }],
  ]) {
    const res = await call(moodOnly, op, data);
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_branches"), 0);
  assert.equal(await f.rows("orbit_push_tokens"), 0);
  assert.equal(await f.rows("orbit_push_vault"), 0);
  // Branches + a07 on, mood off: branch + sealed push work,
  // mood is unavailable and writes nothing new.
  const noMood = rpc(f.s, featureFlags(
    "p3_parallel_chat:on,a07:on,f20_mood:off", "lab", false));
  const made = await call(noMood, "branch_create",
    { room: f.room, rev: 1, clientId: uuid(), anchor: f.anchor.id });
  assert.equal(made.status, 200);
  const push = await call(noMood, "push_register",
    { provider: "fcm", token: TOKEN });
  assert.equal(push.status, 200);
  assert.equal(await f.rows("orbit_push_vault"), 1);
  const moodOff = await call(noMood, "mood_set",
    { scope: "self", mood: "bright" });
  assert.equal(moodOff.status, 403);
  assert.equal((await f.s.mood.list(f.A)).self.mood, "calm");
});

test("fold: migration upgrade 035 -> 038 with live rows, idempotent re-migrate", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-b42a-"));
  const raw = new PGlite(dir);
  t.after(async () => {
    try { await raw.close(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  const db = { transaction: (work) => raw.transaction(work) };
  const migDir = new URL("../migrations/", import.meta.url);
  const files = (await readdir(migDir)).sort();
  assert.equal(files.length, 86); // +086 (B63-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055..058 (B53-B) // +053/+054 (B52-B) // +051/+052 (B51-B) // +050 (B50-B) // +048/+049 (B49-B) // +046/+047 (B48-B) // +044/+045 (B47-B) // +042/+043 (B46-B) // +041 claim-cover (B45-B) // +039 date keeper (B43-B) + 040 since-left (B44-B)
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B) // +039 date keeper (B43-B) + 040 since-left (B44-B)
  // Apply 001..035 exactly as a pre-B41 database would look.
  await db.transaction(async (q) => {
    await q.query(`CREATE TABLE orbit_migrations (
      version integer PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now())`);
    for (const [i, file] of files.slice(0, 35).entries()) {
      const sql = await readFile(new URL(file, migDir), "utf8");
      for (const stmt of sql.split(";").filter((v) => v.trim()))
        await q.query(stmt);
      await q.query(
        "INSERT INTO orbit_migrations(version) VALUES ($1)", [i + 1]);
    }
  });
  const a = uuid(), da = uuid();
  await db.transaction(async (q) => {
    await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [a, a]);
    await q.query(
      "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [da, a]);
    await q.query(`INSERT INTO orbit_push_tokens
      (device_id, account_id, provider, token_hash)
      VALUES ($1,$2,'fcm',$3)`,
      [da, a, "a".repeat(43)]);
  });
  await migrate(db);
  await migrate(db); // re-migrate is a no-op, never re-applies 037
  const check = await db.transaction(async (q) => ({
    versions: (await q.query(
      "SELECT count(*)::int AS n, max(version) AS m FROM orbit_migrations")
    ).rows[0],
    tokens: (await q.query(
      "SELECT count(*)::int AS n FROM orbit_push_tokens")).rows[0].n,
    vault: (await q.query(
      "SELECT count(*)::int AS n FROM orbit_push_vault")).rows[0].n,
    branches: (await q.query(
      "SELECT count(*)::int AS n FROM orbit_branches")).rows[0].n,
  }));
  assert.deepEqual(check.versions, { n: 86, m: 86 }); // +086 (B63-B) // +085 double-lock (B62-B) // +084 xg-gates (B61-B, pin missed in merge; B62-A) // +069/070 (B57-B) // +063..066 (B55-B) // +055..058 (B53-B) // +053/+054 (B52-B) // +051/+052 (B51-B) // +050 (B50-B) // +048/+049 (B49-B) // +046/+047 (B48-B) +044/+045 (B47-B) +042/+043 (B46-B)
  assert.equal(check.tokens, 1, "pre-upgrade hash row survives");
  assert.equal(check.vault, 0);
  assert.equal(check.branches, 0);
});

test("fold: combined flags default off; production/staging-no-ack forced off", () => {
  const names = ["f20_mood", "p3_parallel_chat", "b37_push_vault",
    "b37_webrtc_hardening"];
  for (const mode of ["lab", "staging", "production", "unknown"])
    for (const ack of [false, true]) {
      const f = featureFlags("", mode, ack);
      for (const n of names)
        assert.equal(f.enabled(n), false, `${n} ${mode} default`);
    }
  const on = names.map((n) => `${n}:on`).join(",");
  for (const mode of ["production", "unknown"]) {
    const f = featureFlags(on, mode, true);
    for (const n of names)
      assert.equal(f.enabled(n), false, `${n} ${mode} :on`);
  }
  const noAck = featureFlags(on, "staging", false);
  for (const n of names)
    assert.equal(noAck.enabled(n), false, `${n} staging no-ack`);
  const lab = featureFlags(on, "lab", false);
  for (const n of names)
    assert.equal(lab.enabled(n), true, `${n} lab opt-in`);
});

test("fold: server.mjs constructs b37 integrator + pushVault seam together", async () => {
  const src = await readFile(
    new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(src, /createB37Integrator\(\{ flags, mode: config\.mode,/);
  assert.match(src,
    /pushVault: \{ enabled: flags\.enabled\("b37_push_vault"\) &&\s*flags\.enabled\("a07"\), key: null \}/);
  assert.match(src, /b37_push_vault_key_absent_fail_closed/);
  assert.match(src, /b37_integrator_provider_absent_fail_closed/);
  const sess = await readFile(
    new URL("../sessions.mjs", import.meta.url), "utf8");
  assert.match(sess, /mood: moodService\(database, resolve\)/);
  assert.match(sess, /branches: branchService\(database, resolve\)/);
  assert.match(sess, /vaultEnabled = pushVault\?\.enabled === true/); // B45-A snapshot-once
});
