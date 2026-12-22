// MB13 MLS delivery hardening: ciphersuite pin, credential binding,
// last-resort semantics, stock signal, commit fetch for offline
// members. Opaque synthetic blobs only; no cryptography claimed.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const blob = (n) => Buffer.from("synthetic-" + n).toString("base64url");
async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  const thumb = "A".repeat(43);
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)", [people[1].deviceId, thumb]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [group, people[0].accountId]);
    for (const p of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [group, p.accountId]);
  });
  const s = sessions(db);
  const tokens = await Promise.all(people.map(async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access));
  return { db, people, group, s, tokens, thumb };
}

test("ciphersuite pin, credential binding, stock and last-resort", async (t) => {
  const { people, s, tokens, thumb } = await setup(t);
  await assert.rejects(s.mls.registerKeyPackage(tokens[1],
    { package: blob("pq"), ttlMinutes: 60, ciphersuite: 2 }),
    (e) => e.code === "invalid_request");
  await assert.rejects(s.mls.registerKeyPackage(tokens[1],
    { package: blob("badcred"), ttlMinutes: 60, credentialThumbprint: "B".repeat(43) }),
    (e) => e.code === "unavailable");
  const reg = await s.mls.registerKeyPackage(tokens[1],
    { package: blob("kp1"), ttlMinutes: 60, credentialThumbprint: thumb });
  assert.equal(reg.stock, 1); assert.equal(reg.replenish, true);
  await s.mls.registerKeyPackage(tokens[1],
    { package: blob("last"), ttlMinutes: 60, lastResort: true });
  const status = await s.mls.keyPackageStatus(tokens[1]);
  assert.deepEqual([status.stock, status.lastResort], [1, 1]);
  const first = await s.mls.claimKeyPackage(tokens[0], { deviceId: people[1].deviceId });
  assert.equal(first.package, blob("kp1")); assert.equal(first.lastResort, false);
  const last1 = await s.mls.claimKeyPackage(tokens[0], { deviceId: people[1].deviceId });
  assert.equal(last1.package, blob("last")); assert.equal(last1.lastResort, true);
  // Last-resort is reusable until rotated, still flagged.
  const last2 = await s.mls.claimKeyPackage(tokens[0], { deviceId: people[1].deviceId });
  assert.equal(last2.id, last1.id);
});

test("commit blobs stored and fetchable in epoch order by members only", async (t) => {
  const { people, group, s, tokens } = await setup(t);
  await s.mls.createGroup(tokens[0], { room: group });
  // A room member whose device has not yet joined the MLS roster
  // must not obtain historical commit blobs.
  await assert.rejects(s.mls.fetchCommits(tokens[1], {room: group, afterEpoch: -1}),
    e => e.code === "unavailable");
  await s.mls.commit(tokens[0], { room: group, commitId: uuid(), epoch: 0,
    commit: blob("c0"), add: [{ accountId: people[1].accountId, deviceId: people[1].deviceId }] });
  await s.mls.commit(tokens[1], { room: group, commitId: uuid(), epoch: 1, commit: blob("c1") });
  const fetched = await s.mls.fetchCommits(tokens[1], { room: group, afterEpoch: -1 });
  assert.deepEqual(fetched.commits.map((c) => c.commit), [blob("c0"), blob("c1")]);
  assert.equal(fetched.next, 1);
  const page = await s.mls.fetchCommits(tokens[1], { room: group, afterEpoch: 0 });
  assert.deepEqual(page.commits.map((c) => c.epochFrom), [1]);
  await s.mls.commit(tokens[0], {room: group, commitId: uuid(), epoch: 2,
    commit: blob("c2"), remove: [people[1].deviceId]});
  await assert.rejects(s.mls.fetchCommits(tokens[1], {room: group, afterEpoch: 1}),
    e => e.code === "unavailable");
  await s.mls.commit(tokens[0], {room: group, commitId: uuid(), epoch: 3,
    commit: blob("c3"), add: [people[1]]});
  const rejoined = await s.mls.fetchCommits(tokens[1], {room: group, afterEpoch: -1});
  assert.deepEqual(rejoined.commits.map(c => c.epochFrom), [3]);
});
