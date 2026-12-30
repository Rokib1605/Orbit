// B83-C MLS interop/negative hardening beyond B75.
// Gaps reproduced on the pristine B80 base (each fails
// there, passes after the fix):
// - adapter accepted a caller-asserted library identity
//   claiming OpenMLS/mls-rs/audited/reviewed in status();
// - processWelcome accepted a Welcome merely encoding
//   the room/device id (produced Welcomes/commits were
//   already echo-checked, the consumed one was not);
// - decrypt at an epoch before the device's admission
//   (add / processWelcome / re-add) was passed to the
//   library and plaintext returned;
// - addMembers key-package entries could not carry the
//   credentialThumbprint/ciphersuite binding mls.mjs
//   claim returns (exact-shape refused them, and the
//   credential stem is forbidden), so binding could
//   never reach the library;
// - mls.mjs commit accepted the identical commit blob
//   in another room / at a later epoch under a fresh
//   commit id (cross-room replay), and queueWelcome
//   accepted the identical Welcome blob for a later
//   admission slot;
// - claimKeyPackage handed out packages whose
//   credential thumbprint no longer matches the
//   enrolled device key (key rotation / legacy NULL);
// - fetchCommits silently skipped a NULL/missing
//   commit row and advanced `next` past the gap;
// - queueWelcome fresh path accepted a sender who had
//   removed themselves in the admission commit (no
//   longer on the roster).
// Already-closed cases are pinned and labelled as such.
// Opaque synthetic blobs / test doubles only; no crypto
// claimed, a05 OFF, 0/56, production 48.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { rosterHash } from "../mls.mjs";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const code = (c) => (e) => e?.code === c;
const uid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from("synthetic-" + s)
  .toString("base64url");
let seq = 0;
const fakeLibrary = (overrides = {}) => ({
  name: "test-double", version: "0.0.0", ciphersuite: 1,
  createGroup: async ({ memberDeviceIds }) => ({
    epoch: 0, commit: blob("commit-" + (++seq)),
    welcomes: memberDeviceIds.map((d) => ({
      deviceId: d, welcome: blob("welcome-" + (++seq)) })) }),
  addMembers: async ({ epoch, deviceIds }) => ({
    epoch: epoch + 1, commit: blob("commit-" + (++seq)),
    welcomes: deviceIds.map((d) => ({
      deviceId: d, welcome: blob("welcome-" + (++seq)) })) }),
  removeMembers: async ({ epoch }) => ({
    epoch: epoch + 1, commit: blob("commit-" + (++seq)),
    welcomes: [] }),
  update: async ({ epoch }) => ({
    epoch: epoch + 1, commit: blob("commit-" + (++seq)),
    welcomes: [] }),
  processWelcome: async ({ deviceId }) =>
    ({ epoch: 3, roster: [deviceId, uid(9)] }),
  encrypt: async ({ epoch }) => ({
    epoch, ciphertext: blob("ciphertext-" + (++seq)) }),
  decrypt: async () => ({ plaintext: "hello" }),
  ...overrides,
});
const adapter = (overrides) => mlsGroupLifecycle(
  { enabled: true, library: fakeLibrary(overrides) });

test("adapter: library identity spoofing refused",
  async () => {
    for (const identity of [
      { name: "OpenMLS" }, { name: "open-mls" },
      { name: "open_mls" }, { name: "mls-rs" },
      { name: "Reviewed MLS" },
      { name: "test-double", version: "audited-1.0" },
      { name: "certified-mls" },
    ]) {
      const a = adapter(identity);
      assert.equal(a.status().enabled, false,
        JSON.stringify(identity));
      assert.equal(a.status().library, null);
    }
    // Honest test-double identity still mints.
    const ok = adapter();
    assert.equal(ok.status().enabled, true);
    assert.equal(ok.status().library.name, "test-double");
  });

test("adapter: processWelcome id-echo welcome refused",
  async () => {
    const a = adapter();
    for (const [i, welcome] of [
      Buffer.from(uid(1)).toString("base64url"),
      Buffer.from(uid(2)).toString("hex"),
      uid(1),
    ].entries()) {
      await assert.rejects(a.processWelcome({
        roomId: uid(1), deviceId: uid(2), welcome }),
        code("invalid_request"), "echo " + i);
      assert.throws(() => a.state(uid(1)),
        code("unavailable"));
    }
    const joined = await a.processWelcome({
      roomId: uid(1), deviceId: uid(2),
      welcome: blob("real-welcome") });
    assert.equal(joined.epoch, 3);
    assert.equal(joined.rosterHash,
      rosterHash([uid(2), uid(9)]));
  });

test("adapter: decrypt before admission refused",
  async () => {
    const a = adapter();
    await a.createGroup({ roomId: uid(1),
      creatorDeviceId: uid(2) });
    await a.addMembers({ roomId: uid(1),
      deviceIds: [uid(3)],
      keyPackages: [{ deviceId: uid(3),
        package: blob("kp3") }] });
    // uid(3) admitted at epoch 1: epoch 0 is pre-join.
    await assert.rejects(a.decrypt({ roomId: uid(1),
      deviceId: uid(3), epoch: 0,
      ciphertext: blob("ct0") }), code("invalid_request"));
    assert.equal((await a.decrypt({ roomId: uid(1),
      deviceId: uid(3), epoch: 1,
      ciphertext: blob("ct1") })).plaintext, "hello");
    // Creator (epoch 0) may still decrypt epoch 0.
    assert.equal((await a.decrypt({ roomId: uid(1),
      deviceId: uid(2), epoch: 0,
      ciphertext: blob("ct0") })).plaintext, "hello");
    // processWelcome joiner admitted at the welcome epoch.
    const b = adapter();
    await b.processWelcome({ roomId: uid(1),
      deviceId: uid(2), welcome: blob("w") });
    await assert.rejects(b.decrypt({ roomId: uid(1),
      deviceId: uid(2), epoch: 2,
      ciphertext: blob("ct2") }), code("invalid_request"));
    assert.equal((await b.decrypt({ roomId: uid(1),
      deviceId: uid(2), epoch: 3,
      ciphertext: blob("ct3") })).plaintext, "hello");
    // Remove + re-add: absence epochs stay refused.
    await a.removeMembers({ roomId: uid(1),
      deviceIds: [uid(3)] }); // epoch 2
    await a.addMembers({ roomId: uid(1),
      deviceIds: [uid(3)],
      keyPackages: [{ deviceId: uid(3),
        package: blob("kp3b") }] }); // epoch 3
    await assert.rejects(a.decrypt({ roomId: uid(1),
      deviceId: uid(3), epoch: 2,
      ciphertext: blob("ct2") }), code("invalid_request"));
    assert.equal((await a.decrypt({ roomId: uid(1),
      deviceId: uid(3), epoch: 3,
      ciphertext: blob("ct3") })).plaintext, "hello");
  });

test("adapter: key-package binding fields reach library",
  async () => {
    let seen = null;
    const a = adapter({ addMembers: async (arg) => {
      seen = arg;
      return fakeLibrary().addMembers(arg); } });
    await a.createGroup({ roomId: uid(1),
      creatorDeviceId: uid(2) });
    const thumb = "T".repeat(43);
    const added = await a.addMembers({ roomId: uid(1),
      deviceIds: [uid(3)],
      keyPackages: [{ deviceId: uid(3),
        package: blob("kp3"), credentialThumbprint: thumb,
        ciphersuite: 1 }] });
    assert.equal(added.epoch, 1);
    assert.deepEqual(seen.keyPackages, [{
      deviceId: uid(3), package: blob("kp3"),
      credentialThumbprint: thumb, ciphersuite: 1 }]);
    // Half-binding, wrong suite, malformed thumbprint and
    // one thumbprint bound to two devices all refuse
    // before the library; epoch is unchanged.
    for (const keyPackages of [
      [{ deviceId: uid(4), package: blob("kp4"),
        credentialThumbprint: thumb }],
      [{ deviceId: uid(4), package: blob("kp4"),
        ciphersuite: 1 }],
      [{ deviceId: uid(4), package: blob("kp4"),
        credentialThumbprint: thumb, ciphersuite: 2 }],
      [{ deviceId: uid(4), package: blob("kp4"),
        credentialThumbprint: "short", ciphersuite: 1 }],
    ]) {
      await assert.rejects(a.addMembers({ roomId: uid(1),
        deviceIds: [uid(4)], keyPackages }),
        code("invalid_request"));
    }
    await assert.rejects(a.addMembers({ roomId: uid(1),
      deviceIds: [uid(4), uid(5)],
      keyPackages: [
        { deviceId: uid(4), package: blob("kp4"),
          credentialThumbprint: thumb, ciphersuite: 1 },
        { deviceId: uid(5), package: blob("kp5"),
          credentialThumbprint: thumb, ciphersuite: 1 }] }),
      code("invalid_request"));
    assert.equal(a.state(uid(1)).epoch, 1);
  });

test("adapter: already-closed pins", async () => {
  const a = adapter();
  await a.createGroup({ roomId: uid(1),
    creatorDeviceId: uid(2), memberDeviceIds: [uid(3)] });
  // already-closed: decrypt epoch > current.
  await assert.rejects(a.decrypt({ roomId: uid(1),
    deviceId: uid(2), epoch: 1, ciphertext: blob("ct") }),
    code("invalid_request"));
  // already-closed: second processWelcome (epoch
  // regression attempt) on a known room conflicts.
  await assert.rejects(a.processWelcome({ roomId: uid(1),
    deviceId: uid(2), welcome: blob("w") }),
    code("id_conflict"));
  await a.removeMembers({ roomId: uid(1),
    deviceIds: [uid(3)] });
  // already-closed: removed device encrypt/decrypt.
  await assert.rejects(a.encrypt({ roomId: uid(1),
    deviceId: uid(3), plaintext: "hi" }),
    code("invalid_request"));
  await assert.rejects(a.decrypt({ roomId: uid(1),
    deviceId: uid(3), epoch: 1, ciphertext: blob("ct") }),
    code("invalid_request"));
  // already-closed (by design): failed remove suspends
  // sends/adds; decrypt of existing-epoch ciphertext is
  // the receive path (mls.mjs fetchCommits parity) and
  // stays open.
  const b = adapter({ removeMembers: async () => {
    throw new Error("library down"); } });
  await b.createGroup({ roomId: uid(1),
    creatorDeviceId: uid(2), memberDeviceIds: [uid(3)] });
  await assert.rejects(b.removeMembers({ roomId: uid(1),
    deviceIds: [uid(3)] }), code("unavailable"));
  assert.equal(b.state(uid(1)).suspended, true);
  await assert.rejects(b.encrypt({ roomId: uid(1),
    deviceId: uid(2), plaintext: "hi" }),
    code("unavailable"));
  await assert.rejects(b.addMembers({ roomId: uid(1),
    deviceIds: [uid(4)],
    keyPackages: [{ deviceId: uid(4),
      package: blob("kp4") }] }), code("unavailable"));
  assert.equal((await b.decrypt({ roomId: uid(1),
    deviceId: uid(2), epoch: 0,
    ciphertext: blob("ct") })).plaintext, "hello");
});

async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1, 2, 3].map(() =>
    ({ accountId: uuid(), deviceId: uuid(),
      device2: uuid() }));
  const rooms = [uuid(), uuid()];
  await db.transaction(async (c) => {
    for (const [i, p] of people.entries()) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      for (const d of [p.deviceId, p.device2])
        await c.query(
          "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
          [d, p.accountId]);
      await c.query(
        "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
        [p.deviceId, String.fromCharCode(83 + i).repeat(43)]);
      await c.query(
        "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
        [p.device2, String.fromCharCode(87 + i).repeat(43)]);
    }
    for (const room of rooms) {
      await c.query(
        "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
        [room, people[0].accountId]);
      for (const p of people)
        await c.query(
          "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [room, p.accountId]);
    }
  });
  const s = sessions(db);
  const tokens = await Promise.all(people.map(async (p) =>
    (await s.issue({ issuer: "test",
      subject: p.accountId, deviceId: p.deviceId })).access));
  const token2 = async (p) => (await s.issue({
    issuer: "test", subject: p.accountId,
    deviceId: p.device2 })).access;
  return { db, people, rooms, s, tokens, token2 };
}

test("mls: commit/welcome blob replay across rooms/epochs",
  async (t) => {
    const { people, rooms, s, tokens } = await setup(t);
    const [room, room2] = rooms;
    await s.mls.createGroup(tokens[0], { room });
    await s.mls.commit(tokens[0], { room,
      commitId: uuid(), epoch: 0, commit: blob("shared"),
      add: [{ accountId: people[1].accountId,
        deviceId: people[1].deviceId }] });
    // Same blob, later epoch, fresh id: replay.
    await assert.rejects(s.mls.commit(tokens[0], { room,
      commitId: uuid(), epoch: 1, commit: blob("shared") }),
      code("id_conflict"));
    // Same blob in another room: cross-room replay.
    await s.mls.createGroup(tokens[0], { room: room2 });
    await assert.rejects(s.mls.commit(tokens[0],
      { room: room2, commitId: uuid(), epoch: 0,
        commit: blob("shared") }), code("id_conflict"));
    assert.equal(
      (await s.mls.state(tokens[0], { room: room2 })).epoch, 0);
    // Welcome blob reused for a later admission slot.
    await s.mls.queueWelcome(tokens[0], { room,
      deviceId: people[1].deviceId, epoch: 1,
      welcome: blob("welcome-shared") });
    await s.mls.commit(tokens[0], { room,
      commitId: uuid(), epoch: 1, commit: blob("remove1"),
      remove: [people[1].deviceId] });
    await s.mls.commit(tokens[0], { room,
      commitId: uuid(), epoch: 2, commit: blob("readd1"),
      add: [{ accountId: people[1].accountId,
        deviceId: people[1].deviceId }] });
    await assert.rejects(s.mls.queueWelcome(tokens[0],
      { room, deviceId: people[1].deviceId, epoch: 3,
        welcome: blob("welcome-shared") }),
      code("id_conflict"));
    // Fresh welcome for the slot still queues.
    assert.ok((await s.mls.queueWelcome(tokens[0],
      { room, deviceId: people[1].deviceId, epoch: 3,
        welcome: blob("welcome-fresh") })).id);
  });

test("mls: claim refuses stale credential binding",
  async (t) => {
    const { db, people, s, tokens } = await setup(t);
    // people[1] thumbprint is "T"*43.
    await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp-stale"), ttlMinutes: 60,
        credentialThumbprint: "T".repeat(43) });
    await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp-last"), ttlMinutes: 60,
        lastResort: true,
        credentialThumbprint: "T".repeat(43) });
    // Device key rotates: both packages are now bound to
    // a credential the device no longer holds.
    await db.transaction((c) => c.query(
      "UPDATE orbit_device_keys SET thumbprint=$2 WHERE device_id=$1",
      [people[1].deviceId, "z".repeat(43)]));
    await assert.rejects(s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId }),
      code("unavailable"));
    // A package registered under the current key claims
    // with its binding intact.
    await s.mls.registerKeyPackage(tokens[1],
      { package: blob("kp-fresh"), ttlMinutes: 60,
        credentialThumbprint: "z".repeat(43) });
    const claimed = await s.mls.claimKeyPackage(tokens[0],
      { deviceId: people[1].deviceId });
    assert.equal(claimed.package, blob("kp-fresh"));
    assert.equal(claimed.credentialThumbprint,
      "z".repeat(43));
    assert.equal(claimed.ciphersuite, 1);
  });

test("mls: fetchCommits refuses a ledger gap", async (t) => {
  const { db, people, rooms, s, tokens } = await setup(t);
  const room = rooms[0];
  await s.mls.createGroup(tokens[0], { room });
  await s.mls.commit(tokens[0], { room,
    commitId: uuid(), epoch: 0, commit: blob("c0"),
    add: [{ accountId: people[1].accountId,
      deviceId: people[1].deviceId }] });
  await s.mls.commit(tokens[1], { room,
    commitId: uuid(), epoch: 1, commit: blob("c1") });
  // Legacy NULL-blob row at epoch_from 0: the page must
  // not silently jump to epoch 1 and advance `next`.
  await db.transaction((c) => c.query(
    "UPDATE orbit_mls_commits SET commit=NULL WHERE room_id=$1 AND epoch_from=0",
    [room]));
  await assert.rejects(s.mls.fetchCommits(tokens[1],
    { room, afterEpoch: -1 }), code("unavailable"));
  // Cursor past the gap still fetches contiguously.
  const page = await s.mls.fetchCommits(tokens[1],
    { room, afterEpoch: 0 });
  assert.deepEqual(page.commits.map((c) => c.epochFrom), [1]);
  assert.equal(page.next, 1);
});

test("mls: queueWelcome sender must still be on roster",
  async (t) => {
    const { people, rooms, s, tokens } = await setup(t);
    const room = rooms[0];
    await s.mls.createGroup(tokens[0], { room });
    await s.mls.commit(tokens[0], { room,
      commitId: uuid(), epoch: 0, commit: blob("add1"),
      add: [{ accountId: people[1].accountId,
        deviceId: people[1].deviceId }] });
    // people[1] adds their own second device and removes
    // themselves in the same commit (epoch 1 -> 2).
    await s.mls.commit(tokens[1], { room,
      commitId: uuid(), epoch: 1, commit: blob("selfswap"),
      add: [{ accountId: people[1].accountId,
        deviceId: people[1].device2 }],
      remove: [people[1].deviceId] });
    // The admission-commit sender is no longer rostered:
    // they may not queue the Welcome for it.
    await assert.rejects(s.mls.queueWelcome(tokens[1],
      { room, deviceId: people[1].device2, epoch: 2,
        welcome: blob("welcome-swap") }),
      code("unavailable"));
  });
