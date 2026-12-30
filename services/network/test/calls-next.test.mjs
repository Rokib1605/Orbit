// MB19 signalling exchange: offer/answer/ICE, party-only,
// reconnect transitions. No media/NAT/TURN exercised or claimed.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("offer answer ice poll and reconnect", async (t) => {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b, c] = people;
  await db.transaction(async (conn) => {
    for (const p of people) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    const pair = a.accountId < b.accountId ? [a, b] : [b, a];
    await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [pair[0].accountId, pair[1].accountId]);
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [ta, tb, tc] = await Promise.all(people.map(issue));
  const call = await s.calls.invite(ta, { callee: b.accountId });
  const payload = Buffer.from("synthetic-sdp").toString("base64url");
  await assert.rejects(s.calls.signal(ta, { id: call.id, kind: "offer", payload }),
    (e) => e.code === "unavailable"); // not accepted yet
  await s.calls.accept(tb, { id: call.id });
  await assert.rejects(s.calls.signal(tb, { id: call.id, kind: "offer", payload }),
    (e) => e.code === "unavailable"); // offer is caller's
  await assert.rejects(s.calls.signal(tc, { id: call.id, kind: "ice", payload }),
    (e) => e.code === "unavailable"); // unrelated account
  assert.equal((await s.calls.signal(ta, { id: call.id, kind: "offer", payload })).state,
    "connecting");
  const seen = await s.calls.signalPoll(tb, { id: call.id });
  assert.deepEqual(seen.signals.map((x) => x.kind), ["offer"]);
  assert.equal((await s.calls.signal(tb, { id: call.id, kind: "answer", payload })).state,
    "connected");
  await s.calls.signal(ta, { id: call.id, kind: "ice", payload });
  const ice = await s.calls.signalPoll(tb, { id: call.id, after: seen.next });
  assert.deepEqual(ice.signals.map((x) => x.kind), ["ice"]);
  assert.equal((await s.calls.reconnect(tb, { id: call.id })).state, "reconnecting");
  assert.equal((await s.calls.reconnect(ta, { id: call.id })).state, "connected");
  // A second device on the caller account is not a call participant.
  const second = uuid();
  await db.transaction(c => c.query(
    "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [second, a.accountId]));
  const otherDevice = await issue({accountId: a.accountId, deviceId: second});
  await assert.rejects(s.calls.signal(otherDevice, {id: call.id, kind: "ice", payload}),
    e => e.code === "unavailable");
  await assert.rejects(s.calls.signalPoll(otherDevice, {id: call.id}),
    e => e.code === "unavailable");
  // 51 messages must yield two pages without cursor skipping.
  for (let i = 0; i < 51; i++)
    await s.calls.signal(ta, {id: call.id, kind: "ice", payload});
  const firstPage = await s.calls.signalPoll(tb, {id: call.id, after: ice.next});
  const secondPage = await s.calls.signalPoll(tb, {id: call.id, after: firstPage.next});
  assert.equal(firstPage.signals.length, 50);
  assert.equal(secondPage.signals.length, 1);
  assert.equal(secondPage.signals[0].seq, firstPage.next + 1);
  await s.calls.hangup(ta, { id: call.id });
  await assert.rejects(s.calls.signal(ta, { id: call.id, kind: "ice", payload }),
    (e) => e.code === "unavailable");
});
