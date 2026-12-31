// B52-A adversarial: F12 blind-typing / F19 interactive
// (B51-B, latest feature) + provider wiring residuals
// (B51-C). Embedded PGlite + test doubles only; flags/gates
// unchanged OFF, 0/56 promoted, no provider/crypto claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { blindTypingService } from "../blind-typing.mjs";
import { presenceService } from "../presence.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { notificationDispatcher } from "../notifications.mjs";

const code = (c) => (e) => e?.code === c;
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const env = (text) => Buffer.from(text).toString("base64url");

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b] = [uuid(), uuid()];
  const dev = new Map([a, b].map((id) => [id, uuid()]));
  const direct = uuid();
  await db.transaction(async (q) => {
    for (const id of [a, b]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
  });
  const s = sessions(db, () => NOW);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B] = await Promise.all([issue(a), issue(b)]);
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  return { db, s, a, b, A, B, direct, dev, rows };
}

test("BA52-1 blind snap fake code pinned; absurd clock unavailable, no writes; presence suppression clock fail-closed", async (t) => {
  const f = await fixture(t);
  // Getter throwing a fake {code} must not choose the error
  // code (BA51-2 parity: pulse/delivery/live-thoughts fixed,
  // blind-typing snap still rethrew any e.code).
  await assert.rejects(f.s.blind.open(f.A, {
    get room() { throw { code: "rate_limited" }; },
    rev: 1, clientId: uuid() }), code("invalid_request"));
  await assert.rejects(f.s.blind.state(f.A, {
    get room() { throw new Error("raw boom"); } }),
    code("invalid_request"));
  // Absurd-but-finite clock: |now| <= 8.64e15 let the Date
  // maximum through, then now+5min overflowed Date / left pg
  // timestamptz range as a raw error (BA51-3 parity).
  const resolve = async () => ({ accountId: f.a,
    deviceId: f.dev.get(f.a) });
  for (const clock of [() => 8.64e15, () => -8.64e15,
      () => Date.UTC(10000, 0, 1), () => Date.UTC(999, 0, 1)]) {
    const svc = blindTypingService(f.db, resolve, clock);
    await assert.rejects(svc.open("x",
      { room: f.direct, rev: 1, clientId: uuid() }),
      code("unavailable"));
    await assert.rejects(svc.state("x", { room: f.direct }),
      code("unavailable"));
    await assert.rejects(svc.revoke("x", { room: f.direct }),
      code("unavailable"));
  }
  assert.equal(await f.rows("orbit_blind_rounds"), 0);
  // Presence typing suppression reads the same round table
  // with a finite-only clock: past the Date maximum the
  // blindLive query param is an Invalid Date (raw RangeError
  // from pg serialization), not pinned unavailable.
  const presence = presenceService(f.db, resolve, () => 9e15);
  await assert.rejects(presence.setTyping("x", { room: f.direct }),
    code("unavailable"));
  await assert.rejects(presence.roomState("x", { room: f.direct }),
    code("unavailable"));
});

test("BA52-2 interactive append getter throws pinned invalid_request, zero writes", async (t) => {
  const f = await fixture(t);
  // delivery append() read fields/destructure/envelope with
  // no snapshot guard: a throwing getter escaped raw (or
  // with a caller-chosen fake code) instead of the pinned
  // invalid_request every sibling service returns.
  await assert.rejects(f.s.delivery.interactiveSend(f.A, {
    room: f.direct, rev: 1, clientId: uuid(),
    get envelope() { throw { code: "rate_limited" }; } }),
    code("invalid_request"));
  await assert.rejects(f.s.delivery.interactiveRespond(f.B, {
    get room() { throw new Error("raw boom"); },
    rev: 1, clientId: uuid(), target: uuid(),
    envelope: env("x") }), code("invalid_request"));
  await assert.rejects(f.s.delivery.send(f.A, {
    room: f.direct, rev: 1, clientId: uuid(),
    get envelope() { throw new Error("raw boom"); } }),
    code("invalid_request"));
  assert.equal(await f.rows("orbit_events"), 0);
  // Happy path unchanged.
  const sent = await f.s.delivery.interactiveSend(f.A,
    { room: f.direct, rev: 1, clientId: uuid(),
      envelope: env("card") });
  assert.equal(sent.event.kind, "interactive");
});

test("BA52-3 rpc pins blind + interactive wiring; swap inert, missing/throwing unavailable", async () => {
  const flags = featureFlags(
    "f12_blind_typing:on,f19_interactive:on", "lab", false);
  const room = uuid();
  let evil = 0;
  const session = {
    blind: { open: async () => ({ state: "waiting_peer" }),
      state: async () => ({ state: "off" }),
      commit: async () => ({ state: "committed" }),
      revoke: async () => ({ revoked: true }) },
    delivery: { interactiveSend: async () => ({ ok: "send" }),
      interactiveRespond: async () => ({ ok: "respond" }) },
    scope: async () => ({ accountId: uuid(), deviceId: uuid() }),
  };
  const call = rpc(session, flags);
  // Swap both facades after wiring: dispatch must stay with
  // the validated wiring (B51-C provider-facade parity; F12
  // re-read session.blind per op, F19 re-read the method on
  // the captured delivery object).
  session.blind = { open: async () => { evil++; return {}; } };
  session.delivery.interactiveSend = async () => { evil++; };
  const opened = await call("tok", { version: 1, op: "blind_open",
    data: { room, rev: 1, clientId: uuid() } });
  assert.equal(opened.status, 200, JSON.stringify(opened));
  assert.equal(opened.body.result.state, "waiting_peer");
  const sent = await call("tok", { version: 1,
    op: "interactive_send",
    data: { room, rev: 1, clientId: uuid(), envelope: env("x") } });
  assert.equal(sent.status, 200, JSON.stringify(sent));
  assert.deepEqual(sent.body.result, { ok: "send" });
  assert.equal(evil, 0);
  // Missing / throwing wiring is pinned 403 unavailable,
  // never a 500 internal_error.
  for (const broken of [{}, { get blind() { throw new Error("x"); },
      delivery: {} },
      { blind: { get open() { throw new Error("x"); } },
        delivery: { get interactiveSend() {
          throw new Error("x"); } } }]) {
    broken.scope = async () => ({ accountId: uuid(),
      deviceId: uuid() });
    const res = await rpc(broken, flags)(
      "tok", { version: 1, op: "blind_open",
        data: { room, rev: 1, clientId: uuid() } });
    assert.equal(res.status, 403, JSON.stringify(res));
    assert.equal(res.body.error.code, "unavailable");
    const res2 = await rpc(broken, flags)(
      "tok", { version: 1, op: "interactive_send",
        data: { room, rev: 1, clientId: uuid(),
          envelope: env("x") } });
    assert.equal(res2.status, 403, JSON.stringify(res2));
    assert.equal(res2.body.error.code, "unavailable");
  }
});

test("BA52-4 provider own-bind cannot substitute the validated send/targets", async () => {
  // B51-C residual: notifications/reminders/sessions push
  // snapshots used the provider function's own .bind, so a
  // send whose bind returns a different function substituted
  // an unvalidated function for the validated one.
  let evil = 0, sent = 0;
  const send = async () => { sent++; return { ok: true }; };
  send.bind = () => async () => { evil++; return { ok: true }; };
  const targets = async () => [{ deviceId: "d1", provider: "fcm" }];
  targets.bind = () => async () => { evil++; return []; };
  const disp = notificationDispatcher({ database: null,
    pushTokens: { targets }, provider: { send },
    clock: () => 1000 });
  assert.deepEqual(await disp.dispatch("a1", "k1", "message"),
    { sent: 1, expired: 0, targets: 1 });
  assert.equal(sent, 1);
  assert.equal(evil, 0);
});
