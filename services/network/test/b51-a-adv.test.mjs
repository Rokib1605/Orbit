// B51-A adversarial on B50 union329: F55 pulse / F11
// history_jump / provider callback binding / F01 live
// thoughts (latest, B50-B). Embedded PGlite + fixture
// provider only; flags off by default, 0/56 promoted, no
// production/push/device/two-phone claim. (No F33/F37
// identifier exists in union329; see REPORT.md.)
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { pulseService } from "../pulse.mjs";
import { delivery } from "../delivery.mjs";
import { liveThoughtsService } from "../live-thoughts.mjs";
import { provider } from "../../identity/provider.mjs";

const code = (c) => (e) => e?.code === c &&
  e?.constructor?.name === "NetworkFailure";
const NOW = Date.UTC(2026, 11, 28, 4, 0);

test("BA51-1 provider finish binds callback to begin redirect, garbage does not burn code", async () => {
  const p = await provider(true, { ADDA_MODE: "lab" });
  const { url, proof } = await p.begin(
    "https://client.invalid/orbit/callback", "Rokib");
  const good = new URL(url);
  const pinned = (e) => e.message === "unavailable";
  // Same live code+state, wrong scheme / host / path /
  // userinfo: each must refuse BEFORE the token exchange
  // (BA49-5 parity) -- previously each reached the fixture
  // token endpoint, whose redirect_uri mismatch deleted
  // the single-use code, so the legitimate callback then
  // failed too (real IdPs likewise burn on exchange).
  for (const mutate of [
    (u) => { u.protocol = "http:"; },
    (u) => { u.hostname = "evil.example"; },
    (u) => { u.pathname = "/orbit/other"; },
    (u) => { u.username = "user"; u.password = "pass"; },
    (u) => { u.port = "8443"; },
  ]) {
    const bad = new URL(url);
    mutate(bad);
    await assert.rejects(p.finish(bad, proof), pinned);
  }
  await assert.rejects(p.finish(
    `javascript:alert?code=${good.searchParams.get("code")}` +
    `&state=${proof.state}`, proof), pinned);
  // Legitimate callback still succeeds: nothing above
  // reached the exchange.
  const who = await p.finish(good, proof);
  assert.equal(who.subject, "Rokib");
});

test("BA51-2 snap getters throwing a fake code fail pinned invalid_request", async () => {
  // A getter/Proxy throwing an object with a .code was
  // rethrown verbatim by snap() in pulse/history_jump/
  // live-thoughts, so direct callers saw an attacker-chosen
  // error code (e.g. rate_limited/sign_in) instead of the
  // pinned invalid_request. Only genuine NetworkFailure
  // (the service's own check()) may propagate.
  const fake = () => {
    const e = new Error("getter boom");
    e.code = "rate_limited";
    throw e;
  };
  const noDb = { transaction: async () => { throw new Error("db"); } };
  const pulse = pulseService(noDb, async () => ({}), () => NOW);
  await assert.rejects(pulse.optInSet("x", { get on() { fake(); } }),
    code("invalid_request"));
  await assert.rejects(pulse.send("x",
    { clientId: uuid(), get kind() { fake(); } }),
    code("invalid_request"));
  const jump = delivery(noDb, async () => ({}));
  await assert.rejects(jump.historyJump("x",
    { room: uuid(), at: { get seq() { fake(); } } }),
    code("invalid_request"));
  const thoughts = liveThoughtsService(noDb, async () => ({}),
    () => NOW);
  await assert.rejects(thoughts.update("x",
    { room: uuid(), rev: 1, seq: 1, get text() { fake(); } }),
    code("invalid_request"));
});

test("BA51-3 live thoughts absurd-but-finite clock fails unavailable, no writes", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = [uuid(), uuid()];
  const dev = new Map([a, b].map((id) => [id, uuid()]));
  const room = uuid();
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
      [room, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const resolve = async () => ({ accountId: a, deviceId: dev.get(a) });
  // |now| <= 8.64e15 passed the old bound, then
  // now+consent overflowed Date (RangeError from
  // toISOString) or reached pg outside timestamptz range
  // as a raw error. Pulse/echo BA49-2/BA50-2 parity:
  // unavailable, and no consent row is written.
  for (const clock of [() => 8.64e15, () => -8.64e15,
      () => Date.UTC(10000, 0, 1), () => Date.UTC(999, 0, 1)]) {
    const svc = liveThoughtsService(db, resolve, clock);
    await assert.rejects(svc.optIn("x", { room, rev: 1 }),
      code("unavailable"));
    await assert.rejects(svc.state("x", { room }),
      code("unavailable"));
  }
  const rows = (await db.transaction((q) => q.query(
    "SELECT count(*)::int AS n FROM orbit_thought_consents")))
    .rows[0].n;
  assert.equal(rows, 0);
});
