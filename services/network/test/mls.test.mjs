// MB01 MLS coordination: key packages, epoch/roster validation,
// replay, concurrent commits, removal/revocation rekey suspension.
// Opaque synthetic blobs only; no cryptography is exercised or claimed.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";

async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await db.transaction(async (c) => {
    for (const [i, p] of people.entries()) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
      // C1: enrolled device key (thumbprint unique per device);
      // A3: second active device so revocation tests are not
      // last-device revocations. Person 1 thumbprint is "T"*43.
      await c.query("INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
        [p.deviceId, String.fromCharCode(83 + i).repeat(43)]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [uuid(), p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, people[0].accountId]);
    for (const p of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const tokens = await Promise.all(people.map(issue));
  return { db, people, group, s, tokens, advance: (ms) => { now += ms; } };
}
const blob = (n) => Buffer.from("synthetic-" + n).toString("base64url");

test("key packages: register, claim once, expiry, duplicate replayed",
  async (t) => {
    const { people, s, tokens, advance } = await setup(t);
    const kp1 = await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp1"), ttlMinutes: 60, credentialThumbprint: "T".repeat(43) });
    // B17-B AM2: exact retry replays duplicate (was id_conflict
    // pin); consumed packages still conflict (b17-b-adv).
    const kp1Retry = await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp1"), ttlMinutes: 60, credentialThumbprint: "T".repeat(43) });
    assert.equal(kp1Retry.id, kp1.id);
    assert.equal(kp1Retry.duplicate, true);
    const claimed = await s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId });
    assert.equal(claimed.package, blob("kp1"));
    await assert.rejects(s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId }), (e) => e.code === "unavailable");
    await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp2"), ttlMinutes: 5, credentialThumbprint: "T".repeat(43) });
    advance(6 * 60000);
    await assert.rejects(s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId }), (e) => e.code === "unavailable");
  });

test("epochs: add, stale, replay, concurrent conflict, removal rekey",
  async (t) => {
    const { db, people, group, s, tokens } = await setup(t);
    const created = await s.mls.createGroup(tokens[0], { room: group });
    assert.equal(created.epoch, 0);
    // B13-B AI4: creator's own retry is duplicate:true, not
    // room_conflict (contract change, see b13-b-adv AI4).
    const recreated = await s.mls.createGroup(tokens[0], { room: group });
    assert.equal(recreated.duplicate, true);
    assert.equal(recreated.epoch, 0);
    // Non-roster device cannot commit.
    await assert.rejects(s.mls.commit(tokens[1], {
      room: group, commitId: uuid(), epoch: 0, commit: blob("c0"),
      add: [{ accountId: people[1].accountId, deviceId: people[1].deviceId }],
    }), (e) => e.code === "unavailable");
    const c1 = uuid();
    const added = await s.mls.commit(tokens[0], {
      room: group, commitId: c1, epoch: 0, commit: blob("c1"),
      add: [{ accountId: people[1].accountId, deviceId: people[1].deviceId },
            { accountId: people[2].accountId, deviceId: people[2].deviceId }],
    });
    assert.equal(added.epoch, 1);
    assert.equal(added.suspended, false);
    // Stale epoch rejected.
    await assert.rejects(s.mls.commit(tokens[0], {
      room: group, commitId: uuid(), epoch: 0, commit: blob("stale"),
    }), (e) => e.code === "cursor_ahead");
    // Replay of same commit id at current epoch rejected.
    await assert.rejects(s.mls.commit(tokens[0], {
      room: group, commitId: c1, epoch: 1, commit: blob("c1"),
    }), (e) => e.code === "id_conflict");
    // Concurrent commits for epoch 1: exactly one lands.
    const results = await Promise.allSettled([0, 1].map((i) =>
      s.mls.commit(tokens[i], {
        room: group, commitId: uuid(), epoch: 1, commit: blob("race" + i),
      })));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
    // Removal commit completes its rekey and unsuspends.
    const state = await s.mls.state(tokens[0], { room: group });
    const removed = await s.mls.commit(tokens[0], {
      room: group, commitId: uuid(), epoch: state.epoch,
      commit: blob("remove"), remove: [people[2].deviceId],
    });
    assert.equal(removed.suspended, false);
    const after = await s.mls.state(tokens[0], { room: group });
    assert.equal(after.members.length, 2);
    assert.equal(after.pendingRekeys, 0);
    // C2: sender-bound, in-transaction assert.
    const ok = await db.transaction((conn) => s.mls.assertSendAllowed(
      conn, group, after.epoch, people[0].accountId, people[0].deviceId));
    assert.equal(ok.epoch, after.epoch);
    await assert.rejects(db.transaction((conn) => s.mls.assertSendAllowed(
      conn, group, after.epoch - 1, people[0].accountId, people[0].deviceId)),
      (e) => e.code === "unavailable");
  });

test("revocation suspends group until removal commit; RPC gated off",
  async (t) => {
    const { db, people, group, s, tokens } = await setup(t);
    await s.mls.createGroup(tokens[0], { room: group });
    await s.mls.commit(tokens[0], {
      room: group, commitId: uuid(), epoch: 0, commit: blob("add"),
      add: [{ accountId: people[1].accountId, deviceId: people[1].deviceId }],
    });
    // Revoking own second... revoke person1 device via person1 session.
    await s.revokeDevice(tokens[1], people[1].deviceId);
    const state = await s.mls.state(tokens[0], { room: group });
    assert.equal(state.suspended, true);
    assert.equal(state.pendingRekeys, 1);
    await assert.rejects(db.transaction((conn) => s.mls.assertSendAllowed(
      conn, group, state.epoch, people[0].accountId, people[0].deviceId)),
      (e) => e.code === "unavailable");
    // Removal commit by remaining member clears suspension:
    const done = await s.mls.commit(tokens[0], {
      room: group, commitId: uuid(), epoch: state.epoch,
      commit: blob("rekey"), remove: [people[1].deviceId],
    });
    assert.equal(done.suspended, false); // removal completes rekey queue
    // A05 RPC ops are default-off.
    const handler = rpc(s, featureFlags(""));
    const res = await handler(tokens[0],
      { version: 1, op: "mls_state", data: { room: group } });
    assert.equal(res.body.error.code, "unavailable");
    const on = rpc(s, featureFlags("a05:on"));
    const ok = await on(tokens[0],
      { version: 1, op: "mls_state", data: { room: group } });
    assert.equal(ok.status, 200);
  });

test("welcome queue: member queues, target claims once", async (t) => {
  const { people, group, s, tokens } = await setup(t);
  await s.mls.createGroup(tokens[0], { room: group });
  await s.mls.commit(tokens[0], {
    room: group, commitId: uuid(), epoch: 0, commit: blob("add"),
    add: [{ accountId: people[1].accountId, deviceId: people[1].deviceId }],
  });
  const welcome1 = await s.mls.queueWelcome(tokens[0], { room: group,
    deviceId: people[1].deviceId, epoch: 1, welcome: blob("welcome1") });
  // B17-B AM1: exact retry replays duplicate (was id_conflict
  // pin); a different blob for the slot still conflicts.
  const welcomeRetry = await s.mls.queueWelcome(tokens[0], { room: group,
    deviceId: people[1].deviceId, epoch: 1, welcome: blob("welcome1") });
  assert.equal(welcomeRetry.id, welcome1.id);
  assert.equal(welcomeRetry.duplicate, true);
  // Non-member device gets nothing; target claims, with REV-02
  // 10-minute redelivery grace (client dedupes by welcome id).
  assert.deepEqual(await s.mls.claimWelcomes(tokens[2]), []);
  const claimed = await s.mls.claimWelcomes(tokens[1]);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].welcome, blob("welcome1"));
  assert.deepEqual((await s.mls.claimWelcomes(tokens[1])).map(w => w.id),
    [claimed[0].id]);
});

test("only active peers can consume packages and revocation invalidates them", async t => {
  const {db, people, group, s, tokens} = await setup(t);
  await s.mls.registerKeyPackage(tokens[1], { package: blob("restricted"), ttlMinutes: 10, credentialThumbprint: "T".repeat(43) });
  await db.transaction(c => c.query(
    "UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
    [group, people[2].accountId]));
  const claim = i => s.mls.claimKeyPackage(tokens[i], {deviceId: people[1].deviceId});
  await assert.rejects(claim(2), {code:"unavailable"});
  await s.revokeDevice(tokens[1], people[1].deviceId);
  await assert.rejects(claim(0), {code:"unavailable"});
});

test("welcome bound to admission epoch and stale welcomes never survive rejoin", async t => {
  const {people, group:room, s, tokens} = await setup(t);
  const deviceId = people[1].deviceId;
  await s.mls.createGroup(tokens[0], {room});
  const commit = (epoch, changes) => s.mls.commit(tokens[0],
    {room, epoch, commitId:uuid(), commit:blob(epoch), ...changes});
  await assert.rejects(commit(0, {add:[null]}), {code:"invalid_request"});
  await assert.rejects(commit(0, {add:[people[1]], remove:[deviceId]}), {code:"invalid_request"});
  await commit(0, {add:[people[1]]});
  const welcome = epoch => s.mls.queueWelcome(tokens[0], {room, deviceId, epoch, welcome:blob(epoch)});
  await assert.rejects(welcome(2), {code:"unavailable"});
  await welcome(1);
  await commit(1, {remove:[deviceId]});
  assert.deepEqual(await s.mls.claimWelcomes(tokens[1]), []);
  await commit(2, {add:[people[1]]});
  await welcome(3);
  assert.deepEqual((await s.mls.claimWelcomes(tokens[1])).map(w => w.epoch), [3]);
  await commit(3, {remove:[deviceId]});
});

test("failed rekey scheduling rolls back the device revocation", async t => {
  const {db, people, group:room, s, tokens} = await setup(t);
  await s.mls.createGroup(tokens[0], {room});
  await db.transaction(c => c.query(
    "ALTER TABLE orbit_mls_rekey_queue ADD CONSTRAINT simulate_failure CHECK (false)"));
  await assert.rejects(s.revokeDevice(tokens[0], people[0].deviceId), {code:"23514"});
  assert.equal((await s.mls.state(tokens[0], {room})).suspended, false);
});
