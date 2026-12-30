// B65-C: auth/MLS wiring residual -- iterator/length-flip
// snapshot parity (B64-C promotion-evidence: the iterator is
// never invoked, length is read once and capped, entries are
// captured by index reads only) for the MLS adapter caller
// lists and library results and for mls.mjs coordination
// lists/rosterHash, plus forbidden-key boundary exactness
// (non-enumerable plaintext/key material was spread-dropped
// and laundered) and mls.mjs allowed-keys exactness
// (non-enumerable/symbol extras). Provider aud snapshot in
// identity/provider.mjs is the same pattern (plain fixture
// path covered by adjacent suites; no dedicated test --
// claims come from openid-client and cannot be shaped here).
// Test doubles only; no provider/credential/crypto claim, no
// plaintext fallback, gates unchanged (0/56, flags OFF).
import assert from "node:assert/strict";
import test from "node:test";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { mlsService, rosterHash } from "../mls.mjs";

const code = (c) => (e) => e?.code === c;
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");

// Array whose elements say one thing and whose iterator
// yields another (finite here so the pre-fix run terminates;
// an endless iterator hung the pre-fix spread by construction).
const iteratorArray = (elements, yielded) => {
  const arr = [...elements];
  let calls = 0;
  Object.defineProperty(arr, Symbol.iterator, {
    value: function* () { calls++; yield* yielded; },
  });
  return { arr, calls: () => calls };
};
const nonEnum = (obj, key, value) =>
  Object.defineProperty(obj, key, { value, enumerable: false });

const fakeLibrary = (overrides = {}) => ({
  name: "test-double", version: "0.0.0", ciphersuite: 1,
  createGroup: async ({ memberDeviceIds }) => ({ epoch: 0,
    commit: blob("commit0"),
    welcomes: memberDeviceIds.map((d) =>
      ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
  addMembers: async ({ epoch, deviceIds }) => ({ epoch: epoch + 1,
    commit: blob("commit-add"),
    welcomes: deviceIds.map((d) =>
      ({ deviceId: d, welcome: blob("welcome-" + d) })) }),
  removeMembers: async ({ epoch }) =>
    ({ epoch: epoch + 1, commit: blob("commit-remove"), welcomes: [] }),
  update: async ({ epoch }) =>
    ({ epoch: epoch + 1, commit: blob("commit-update"), welcomes: [] }),
  processWelcome: async ({ deviceId }) =>
    ({ epoch: 3, roster: [deviceId, uuid(9)] }),
  encrypt: async ({ epoch }) =>
    ({ epoch, ciphertext: blob("ciphertext-bytes") }),
  decrypt: async () => ({ plaintext: "hello" }),
  ...overrides,
});
const adapter = (overrides) => mlsGroupLifecycle(
  { enabled: true, library: fakeLibrary(overrides) });

test("adapter caller lists: iterator never invoked, elements rule", async () => {
  const a = adapter();
  // Length-0 member list whose iterator yields a member:
  // pre-fix the yielded device joined the roster.
  const members = iteratorArray([], [uuid(3)]);
  const created = await a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: members.arr });
  assert.deepEqual(created.roster, [uuid(2)]);
  assert.equal(members.calls(), 0, "member iterator invoked");
  // Same laundering on add/remove device lists.
  const add = iteratorArray([], [uuid(4)]);
  await assert.rejects(a.addMembers({ roomId: uuid(1),
    deviceIds: add.arr,
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] }),
    code("invalid_request"));
  assert.equal(add.calls(), 0, "add iterator invoked");
  const remove = iteratorArray([], [uuid(2)]);
  await assert.rejects(a.removeMembers({ roomId: uuid(1),
    deviceIds: remove.arr }), code("invalid_request"));
  assert.equal(remove.calls(), 0, "remove iterator invoked");
  assert.deepEqual(a.state(uuid(1)).roster, [uuid(2)]);
  // Plain lists still work end to end.
  const added = await a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] });
  assert.equal(added.epoch, 1);
  assert.deepEqual(added.roster, [uuid(2), uuid(4)]);
});

test("adapter library results: welcomes/roster iterator ignored", async () => {
  // Welcome list with no elements whose iterator yields the
  // expected Welcome: pre-fix the group was minted on a
  // Welcome that was never an element.
  const welcomes = iteratorArray([],
    [{ deviceId: uuid(3), welcome: blob("w") }]);
  let creates = 0;
  const a = adapter({ createGroup: async () => {
    creates++;
    return creates === 1
      ? { epoch: 0, commit: blob("c0"), welcomes: welcomes.arr }
      : { epoch: 0, commit: blob("c0"),
          welcomes: [{ deviceId: uuid(3), welcome: blob("w") }] };
  } });
  await assert.rejects(a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
    code("unavailable"));
  assert.equal(welcomes.calls(), 0, "welcome iterator invoked");
  assert.throws(() => a.state(uuid(1)), code("unavailable"));
  // Plain retry succeeds: no half-created group was retained.
  const created = await a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] });
  assert.deepEqual(created.roster, [uuid(2), uuid(3)]);
  // Roster with one element whose iterator yields a second
  // device: the element roster is the roster.
  const roster = iteratorArray([uuid(5)], [uuid(5), uuid(9)]);
  const b = adapter({ processWelcome: async () =>
    ({ epoch: 3, roster: roster.arr }) });
  const joined = await b.processWelcome({ roomId: uuid(1),
    deviceId: uuid(5), welcome: blob("welcome") });
  assert.deepEqual(joined.roster, [uuid(5)]);
  assert.equal(roster.calls(), 0, "roster iterator invoked");
});

test("adapter args: plaintext/key fields refused at boundary", async () => {
  let libraryCalls = 0;
  const counting = {};
  for (const m of ["createGroup", "addMembers", "removeMembers",
      "update", "processWelcome", "encrypt", "decrypt"]) {
    const inner = fakeLibrary()[m];
    counting[m] = async (arg) => { libraryCalls++; return inner(arg); };
  }
  const a = adapter(counting);
  await assert.rejects(a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), plaintext: "secret" }),
    code("invalid_request"));
  await assert.rejects(a.createGroup(nonEnum(
    { roomId: uuid(1), creatorDeviceId: uuid(2) },
    "privateKey", "secret")), code("invalid_request"));
  assert.equal(libraryCalls, 0, "library called with forbidden args");
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  // encrypt plaintext is the one intended plaintext input;
  // key material alongside it is still refused, and a
  // plaintext field on decrypt args is refused.
  await assert.rejects(a.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi", privateKey: "secret" }),
    code("invalid_request"));
  await assert.rejects(a.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0, ciphertext: blob("ct"),
    plaintext: "secret" }), code("invalid_request"));
  const sealed = await a.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi" });
  assert.equal(sealed.ciphertext, blob("ciphertext-bytes"));
  const opened = await a.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0, ciphertext: sealed.ciphertext });
  assert.equal(opened.plaintext, "hello");
});

test("adapter results/entries: non-enumerable forbidden refused", async () => {
  // Library result carrying non-enumerable key material was
  // spread-dropped before the forbidden check and accepted.
  let creates = 0;
  const a = adapter({ createGroup: async ({ memberDeviceIds }) => {
    creates++;
    const out = { epoch: 0, commit: blob("c0"),
      welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w-" + d) })) };
    return creates === 1 ? nonEnum(out, "privateKey", "secret") : out;
  } });
  await assert.rejects(a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
    code("unavailable"));
  assert.throws(() => a.state(uuid(1)), code("unavailable"));
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: [uuid(3)] });
  // Welcome entry and key-package entry, same laundering.
  const b = adapter({ createGroup: async () => ({ epoch: 0,
    commit: blob("c0"),
    welcomes: [nonEnum({ deviceId: uuid(3), welcome: blob("w") },
      "groupSecret", "secret")] }) });
  await assert.rejects(b.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
    code("unavailable"));
  let adds = 0;
  const c = adapter({ addMembers: async (arg) => {
    adds++;
    return { epoch: arg.epoch + 1, commit: blob("c"),
      welcomes: arg.deviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w-" + d) })) };
  } });
  await c.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(c.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [nonEnum(
      { deviceId: uuid(4), package: blob("kp") },
      "privateKey", "secret")] }), code("invalid_request"));
  assert.equal(adds, 0, "library called with laundered key package");
  assert.deepEqual(c.state(uuid(1)).roster, [uuid(2)]);
});

test("mls lists: length read once, capped, index snapshot", async () => {
  // Proxy array: length 1 on first read, 300 after; every
  // index yields the same uuid. Pre-fix rosterHash looped
  // to the flipped length; snapshotList did the same.
  const flipping = (value) => {
    let lengthReads = 0;
    const arr = new Proxy([value], {
      get(target, key, receiver) {
        if (key === "length") {
          lengthReads++;
          return lengthReads === 1 ? 1 : 300;
        }
        if (typeof key === "string" && /^\d+$/.test(key))
          return value;
        return Reflect.get(target, key, receiver);
      },
    });
    return { arr, lengthReads: () => lengthReads };
  };
  const roster = flipping(uuid(7));
  assert.equal(rosterHash(roster.arr), rosterHash([uuid(7)]));
  assert.equal(roster.lengthReads(), 1, "roster length re-read");
  let tx = 0;
  const svc = mlsService(
    { transaction: async () => { tx++; return "TX"; } },
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }),
    () => 1_700_000_000_000);
  const remove = flipping(uuid(5));
  const out = await svc.commit("access", { room: uuid(1),
    commitId: uuid(3), epoch: 0, commit: blob("commit"),
    remove: remove.arr });
  assert.equal(out, "TX");
  assert.equal(tx, 1);
  assert.equal(remove.lengthReads(), 1, "remove length re-read");
});

test("mls allowed keys: non-enumerable/symbol extras refused", async () => {
  let tx = 0;
  const svc = mlsService(
    { transaction: async () => { tx++; return "TX"; } },
    async () => ({ accountId: uuid(1), deviceId: uuid(2) }),
    () => 1_700_000_000_000);
  const pkg = { package: blob("key-package"), ttlMinutes: 60,
    credentialThumbprint: "a".repeat(43) };
  await assert.rejects(svc.registerKeyPackage("access",
    nonEnum({ ...pkg }, "plaintext", "secret")),
    code("invalid_request"));
  await assert.rejects(svc.registerKeyPackage("access",
    { ...pkg, [Symbol("extra")]: 1 }), code("invalid_request"));
  await assert.rejects(svc.fetchCommits("access",
    nonEnum({ room: uuid(1), afterEpoch: -1 },
      "privateKey", "secret")), code("invalid_request"));
  assert.equal(tx, 0, "shapeless data reached transaction");
  // Plain data still reaches the transaction.
  assert.equal(await svc.registerKeyPackage("access", pkg), "TX");
  assert.equal(tx, 1);
});
