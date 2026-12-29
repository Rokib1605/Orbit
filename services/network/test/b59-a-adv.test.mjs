// B59-A adversarial: F37/F41/F48/F42/F38 (B58-B residuals)
// + direct-construction wiring. Embedded PGlite only;
// flags OFF in rpc, 0/56, all text plaintext synthetic.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { multiverseService } from "../multiverse.mjs";
import { fusionService } from "../fusion.mjs";
import { groupShotService } from "../group-shot.mjs";
import { nearbyMeshService } from "../nearby-mesh.mjs";
import { mysteryService } from "../mystery.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 29, 2, 0);

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid(), uuid(), uuid()];
  const [a, b, c, d, e] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid();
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
    for (const id of [a, b, c, d])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(ids.map(issue));
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, issue, a, b, c, d, e, A, B, C, D, E, room, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("BA59-1 join duplicate must not swallow a reused clientId (F37/F41/F48/F38)", async (t) => {
  const f = await fixture(t);
  const svcs = [
    [f.s.multiverse, { ttlSeconds: 3600 }],
    [f.s.fusion, { ttlSeconds: 3600 }],
    [f.s.groupShot, { label: "shot", ttlSeconds: 3600 }],
    [f.s.mystery, { ttlSeconds: 3600 }],
  ];
  for (const [svc, extra] of svcs) {
    const one = await svc.open(f.A,
      { room: f.room, clientId: uuid(), ...extra });
    const spent = uuid();
    await svc.join(f.B,
      { room: f.room, session: one.id, clientId: spent });
    await svc.end(f.A, { room: f.room, session: one.id });
    const two = await svc.open(f.A,
      { room: f.room, clientId: uuid(), ...extra });
    const own = uuid();
    await svc.join(f.B,
      { room: f.room, session: two.id, clientId: own });
    // Replaying this session's own join id / a fresh id
    // is a duplicate; a clientId spent on another
    // session is id_conflict (BA58-1 parity).
    assert.equal((await svc.join(f.B,
      { room: f.room, session: two.id, clientId: own }))
      .duplicate, true);
    assert.equal((await svc.join(f.B,
      { room: f.room, session: two.id, clientId: uuid() }))
      .duplicate, true);
    await assert.rejects(svc.join(f.B,
      { room: f.room, session: two.id, clientId: spent }),
      code("id_conflict"));
    await svc.end(f.A, { room: f.room, session: two.id });
  }
});

test("BA59-2 expired sessions/envelopes pre-settled on refused open/post; mesh cap ignores expired", async (t) => {
  const f = await fixture(t);
  // F37: foreign refused open neither settles nor
  // oracles; host's refused (id_conflict) open settles.
  const v = f.s.multiverse;
  const vopen = { room: f.room, clientId: uuid(),
    ttlSeconds: 300 };
  const vs = await v.open(f.A, vopen);
  await v.scene(f.A, { room: f.room, session: vs.id,
    clientId: uuid(), scene: "canyon" });
  f.setNow(NOW + 301_000);
  await assert.rejects(v.open(f.E,
    { room: f.room, clientId: uuid(), ttlSeconds: 300 }),
    code("unavailable"));
  let row = (await f.query(
    "SELECT state, scene FROM orbit_verse_sessions WHERE id=$1",
    [vs.id]))[0];
  assert.equal(row.state, "open"); // foreign: untouched
  await assert.rejects(v.open(f.A,
    { ...vopen, ttlSeconds: 600 }), code("id_conflict"));
  row = (await f.query(
    "SELECT state, scene FROM orbit_verse_sessions WHERE id=$1",
    [vs.id]))[0];
  assert.equal(row.state, "expired");
  assert.equal(row.scene, null);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_verse_scenes"))[0].n, 0);

  // F48 label/photos + F38 posts + F41 samples likewise.
  const sh = f.s.groupShot;
  const sopen = { room: f.room, clientId: uuid(),
    label: "secret label", ttlSeconds: 300 };
  const ss = await sh.open(f.A, sopen);
  await sh.offer(f.A, { room: f.room, session: ss.id,
    clientId: uuid(), photoRef: "sha256:abcdef0123456789" });
  const my = f.s.mystery;
  const mopen = { room: f.room, clientId: uuid(),
    ttlSeconds: 300 };
  const ms = await my.open(f.A, mopen);
  await my.post(f.A, { room: f.room, session: ms.id,
    clientId: uuid(), body: "hidden body" });
  const fu = f.s.fusion;
  const fopen = { room: f.room, clientId: uuid(),
    ttlSeconds: 300 };
  const fs = await fu.open(f.A, fopen);
  await fu.sample(f.A, { room: f.room, session: fs.id,
    clientId: uuid(), offsetMs: 10, driftMs: 1 });
  f.setNow(NOW + 602_000);
  f.A = await f.issue(f.a); // access tokens age out
  await assert.rejects(sh.open(f.A,
    { ...sopen, label: "other" }), code("id_conflict"));
  await assert.rejects(my.open(f.A,
    { ...mopen, ttlSeconds: 600 }), code("id_conflict"));
  await assert.rejects(fu.open(f.A,
    { ...fopen, ttlSeconds: 600 }), code("id_conflict"));
  assert.equal((await f.query(
    "SELECT label FROM orbit_shot_sessions WHERE id=$1",
    [ss.id]))[0].label, null);
  for (const table of ["orbit_shot_photos",
      "orbit_mystery_posts", "orbit_fusion_samples"])
    assert.equal((await f.query(
      `SELECT count(*)::int AS n FROM ${table}`))[0].n, 0, table);

  // F42: refused (id_conflict) post settles own expired
  // envelope; cap counts only live envelopes.
  const m = f.s.nearbyMesh;
  f.B = await f.issue(f.b);
  await m.optin(f.A, { mode: "ble", batteryBudgetPct: 10 });
  await m.optin(f.B, { mode: "ble", batteryBudgetPct: 10 });
  const post = { recipient: f.b, clientId: uuid(),
    payload: "synthetic secret", maxHops: 2,
    ttlSeconds: 300 };
  const env = await m.post(f.A, post);
  f.setNow(NOW + 903_000);
  f.A = await f.issue(f.a);
  await assert.rejects(m.post(f.A,
    { ...post, payload: "changed" }), code("id_conflict"));
  row = (await f.query(
    "SELECT state, payload FROM orbit_mesh_envelopes WHERE id=$1",
    [env.id]))[0];
  assert.equal(row.state, "expired");
  assert.equal(row.payload, null);
  for (let i = 0; i < 20; i++)
    await m.post(f.A, { recipient: f.b, clientId: uuid(),
      payload: `p${i}`, maxHops: 1, ttlSeconds: 300 });
  f.setNow(NOW + 1_204_000);
  f.A = await f.issue(f.a);
  const fresh = await m.post(f.A, { recipient: f.b,
    clientId: uuid(), payload: "after expiry", maxHops: 1,
    ttlSeconds: 300 });
  assert.equal(fresh.state, "queued");
});

test("BA59-3 direct-construction wiring pinned (all five)", async () => {
  const room = uuid(), session = uuid(), clientId = uuid();
  const cases = [
    [multiverseService,
      { room, clientId, ttlSeconds: 300 }],
    [fusionService, { room, clientId, ttlSeconds: 300 }],
    [groupShotService,
      { room, clientId, label: "x", ttlSeconds: 300 }],
    [nearbyMeshService,
      { mode: "ble", batteryBudgetPct: 10 }],
    [mysteryService, { room, clientId, ttlSeconds: 300 }],
  ];
  const opOf = (svc) => svc.open ?? svc.optin;
  for (const [make, data] of cases) {
    const good = async () => {
      throw Object.assign(new Error("GOOD"), { code: "good" });
    };
    const evil = async () => {
      throw Object.assign(new Error("EVIL"), { code: "evil" });
    };
    const database = { transaction: good };
    const svc = make(database, async () => ({}));
    database.transaction = evil; // swap after wiring
    await assert.rejects(opOf(svc)("access", data),
      code("good"));
    // Shapeless wiring refuses pinned, never raw.
    await assert.rejects(opOf(make(null, null))("access", data),
      code("unavailable"));
    await assert.rejects(
      opOf(make({ transaction: good }, null))("access", data),
      code("sign_in"));
    const throwing = {};
    Object.defineProperty(throwing, "transaction", {
      get() { throw new Error("boom"); } });
    await assert.rejects(
      opOf(make(throwing, async () => ({})))("access", data),
      code("unavailable"));
    void session;
  }
});

test("BA59-4 verse rejoin ack reset; shot withdraw replay; mystery host pseudonym not fixed", async (t) => {
  const f = await fixture(t);
  const v = f.s.multiverse;
  const vs = await v.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await v.join(f.B, { room: f.room, session: vs.id,
    clientId: uuid() });
  await v.scene(f.A, { room: f.room, session: vs.id,
    clientId: uuid(), scene: "canyon" });
  await v.ack(f.A, { room: f.room, session: vs.id, seq: 1 });
  await v.ack(f.B, { room: f.room, session: vs.id, seq: 1 });
  assert.equal((await v.state(f.B,
    { room: f.room, session: vs.id })).syncState, "synced");
  await v.leave(f.B, { room: f.room, session: vs.id });
  await v.join(f.B, { room: f.room, session: vs.id,
    clientId: uuid() });
  const st = await v.state(f.B,
    { room: f.room, session: vs.id });
  assert.equal(st.ownAckedSeq, 0); // not applied since rejoin
  assert.equal(st.syncState, "degraded");
  await v.end(f.A, { room: f.room, session: vs.id });

  const sh = f.s.groupShot;
  const ss = await sh.open(f.A, { room: f.room,
    clientId: uuid(), label: "shot", ttlSeconds: 3600 });
  const offer = { room: f.room, session: ss.id,
    clientId: uuid(), photoRef: "sha256:abcdef0123456789" };
  await sh.offer(f.A, offer);
  await sh.withdraw(f.A, { room: f.room, session: ss.id });
  // Replay of the withdrawn offer must not report
  // duplicate success while nothing is offered.
  await assert.rejects(sh.offer(f.A, offer),
    code("id_conflict"));
  assert.equal((await sh.offer(f.A,
    { ...offer, clientId: uuid() })).duplicate, false);
  await sh.end(f.A, { room: f.room, session: ss.id });

  // Host pseudonym must not be a fixed, identifiable
  // value across sessions.
  const names = new Set();
  for (let i = 0; i < 12; i++) {
    const ms = await f.s.mystery.open(f.A,
      { room: f.room, clientId: uuid(), ttlSeconds: 3600 });
    names.add(ms.ownPseudonym);
    await f.s.mystery.end(f.A,
      { room: f.room, session: ms.id });
  }
  assert.ok(names.size > 1,
    `host pseudonym fixed: ${[...names]}`);
});

test("BA59-5 mesh claim/deliver require live opt-in consent (sender, recipient, relayer)", async (t) => {
  const f = await fixture(t);
  const m = f.s.nearbyMesh;
  for (const who of [f.A, f.B, f.C])
    await m.optin(who, { mode: "ble", batteryBudgetPct: 10 });
  const post = async () => (await m.post(f.A,
    { recipient: f.b, clientId: uuid(), payload: "synthetic",
      maxHops: 2, ttlSeconds: 3600 })).id;

  // Recipient opts out: no claim, no deliver.
  let eid = await post();
  await m.optout(f.B, {});
  await assert.rejects(m.claim(f.C, { envelope: eid }),
    code("unavailable"));
  await m.optin(f.B, { mode: "ble", batteryBudgetPct: 10 });
  await m.claim(f.C, { envelope: eid });
  await m.optout(f.B, {});
  await assert.rejects(m.deliver(f.C, { envelope: eid }),
    code("unavailable"));
  await m.optin(f.B, { mode: "ble", batteryBudgetPct: 10 });
  // Relayer opts out: battery consent withdrawn.
  await m.optout(f.C, {});
  await assert.rejects(m.deliver(f.C, { envelope: eid }),
    code("unavailable"));
  await m.optin(f.C, { mode: "ble", batteryBudgetPct: 10 });
  assert.equal((await m.deliver(f.C,
    { envelope: eid })).state, "delivered");

  // Sender opts out: no further relay of their envelope.
  eid = await post();
  await m.optout(f.A, {});
  await assert.rejects(m.claim(f.C, { envelope: eid }),
    code("unavailable"));
  await m.optin(f.A, { mode: "ble", batteryBudgetPct: 10 });
  assert.equal((await m.claim(f.C,
    { envelope: eid })).state, "claimed");
});
