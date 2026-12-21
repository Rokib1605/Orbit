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
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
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

test("key packages: register, claim once, expiry, duplicate rejected",
  async (t) => {
    const { people, s, tokens, advance } = await setup(t);
    await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp1"), ttlMinutes: 60 });
    await assert.rejects(s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp1"), ttlMinutes: 60 }), (e) => e.code === "id_conflict");
    const claimed = await s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId });
    assert.equal(claimed.package, blob("kp1"));
    await assert.rejects(s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId }), (e) => e.code === "unavailable");
    await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp2"), ttlMinutes: 5 });
    advance(6 * 60000);
    await assert.rejects(s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId }), (e) => e.code === "unavailable");
  });

test("epochs: add, stale, replay, concurrent conflict, removal rekey",
  async (t) => {
    const { people, group, s, tokens } = await setup(t);
    const created = await s.mls.createGroup(tokens[0], { room: group });
    assert.equal(created.epoch, 0);
    await assert.rejects(s.mls.createGroup(tokens[0], { room: group }),
      (e) => e.code === "room_conflict");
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
    await s.mls.assertSendAllowed(group, after.epoch);
    await assert.rejects(s.mls.assertSendAllowed(group, after.epoch - 1),
      (e) => e.code === "unavailable");
  });

test("revocation suspends group until removal commit; RPC gated off",
  async (t) => {
    const { people, group, s, tokens } = await setup(t);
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
    await assert.rejects(s.mls.assertSendAllowed(group, state.epoch),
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
  await s.mls.queueWelcome(tokens[0], { room: group,
    deviceId: people[1].deviceId, epoch: 1, welcome: blob("welcome1") });
  await assert.rejects(s.mls.queueWelcome(tokens[0], { room: group,
    deviceId: people[1].deviceId, epoch: 1, welcome: blob("welcome1") }),
    (e) => e.code === "id_conflict");
  // Non-member device gets nothing; target claims exactly once.
  assert.deepEqual(await s.mls.claimWelcomes(tokens[2]), []);
  const claimed = await s.mls.claimWelcomes(tokens[1]);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].welcome, blob("welcome1"));
  assert.deepEqual(await s.mls.claimWelcomes(tokens[1]), []);
});
