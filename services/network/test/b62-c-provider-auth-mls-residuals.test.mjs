// B62-C: snapshot-once / fail-closed residuals not covered by
// B61-C: b37 integrator array provider/flags wiring, MLS-adapter
// function key-package spread-laundering, privacy/teleport/audit
// array/function database+principal+callsApi, sessions
// array/function provider containers/store/provider/options/db,
// reminders array provider/pushTokens/target/job. Direct
// construction only; integrated wiring passes plain objects.
// Test doubles only; no provider/credential/crypto claim,
// gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { createB37Integrator } from "../b37-integrator.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { privacyService } from "../privacy.mjs";
import { teleportService } from "../teleport.mjs";
import { audit } from "../audit.mjs";
import { sessions } from "../sessions.mjs";
import { createReminderDispatcher } from "../reminders.mjs";

const code = (c) => (e) => e?.code === c;
const arrayWith = (fields) => Object.assign([], fields);
const fnWith = (fields) => {
  const fn = () => {};
  for (const [k, v] of Object.entries(fields))
    Object.defineProperty(fn, k, { value: v, enumerable: true });
  return fn;
};
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = 1_700_000_000_000;
const blob = (s) => Buffer.from(s).toString("base64url");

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

test("b37 integrator: array library/store + shapeless flags absent", async () => {
  const flags = { enabled: () => true };
  const store = { put: async () => ({}), get: async () => Buffer.alloc(0),
    remove: async () => ({}) };
  for (const shape of [arrayWith, fnWith]) {
    const seam = createB37Integrator({ mode: "lab", flags,
      providers: { mlsLibrary: shape(fakeLibrary()),
        mediaObjectStore: shape(store),
        mediaAuthorize: async () => true,
        pushVaultKey: Buffer.alloc(32, 7) } });
    const kinds = seam.status().kinds;
    assert.equal(kinds.mls.providerPresent, false, "shapeless library present");
    assert.equal(kinds.media.providerPresent, false, "shapeless store present");
    await assert.rejects(seam.mls(), code("unavailable"));
    await assert.rejects(seam.media(), code("unavailable"));
  }
  // Shapeless flags container must not open any gate.
  for (const shape of [arrayWith, fnWith]) {
    const seam = createB37Integrator({ mode: "lab",
      flags: shape({ enabled: () => true }),
      providers: { mlsLibrary: fakeLibrary() } });
    assert.equal(seam.status().kinds.mls.gateOpen, false);
    await assert.rejects(seam.mls(), code("unavailable"));
  }
  // Plain wiring still works.
  const ok = createB37Integrator({ mode: "lab", flags,
    providers: { mlsLibrary: fakeLibrary() } });
  assert.equal(ok.status().kinds.mls.providerPresent, true);
  assert.equal((await ok.mls()).status().enabled, true);
});

test("mls adapter: function key-package entry not spread-laundered", async () => {
  let adds = 0;
  const a = mlsGroupLifecycle({ enabled: true,
    library: fakeLibrary({ addMembers: async (arg) => {
      adds++;
      return { epoch: arg.epoch + 1, commit: blob("c"),
        welcomes: arg.deviceIds.map((d) =>
          ({ deviceId: d, welcome: blob("w-" + d) })) };
    } }) });
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [fnWith({ deviceId: uuid(4), package: blob("kp") })] }),
    code("invalid_request"));
  assert.equal(adds, 0, "library called with laundered key package");
  assert.deepEqual(a.state(uuid(1)).roster, [uuid(2)]);
  const added = await a.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] });
  assert.equal(added.epoch, 1);
});

test("privacy/teleport/audit: shapeless db/principal/callsApi refuse", async () => {
  for (const shape of [arrayWith, fnWith]) {
    let tx = 0;
    const db = shape({ transaction: async (fn) => {
      tx++; return fn({ query: async () => ({ rows: [] }) });
    } });
    const resolve = async () => ({ accountId: uuid(1), deviceId: uuid(2) });
    const privacy = privacyService(db, resolve, () => NOW);
    await assert.rejects(privacy.exportPreview("tok"), code("unavailable"));
    const teleport = teleportService(db, resolve, () => NOW,
      { teleportBinding: () => ({ device: uuid(2) }),
        moveDevice: () => true });
    await assert.rejects(teleport.offer("tok",
      { call: uuid(3), targetDevice: uuid(4), clientId: uuid(5) }),
      code("unavailable"));
    assert.equal(tx, 0, "shapeless database pinned");

    // Shapeless principal bound identity in both services.
    const plainDb = { transaction: async (fn) =>
      fn({ query: async () => ({ rows: [] }) }) };
    const shapelessResolve = async () =>
      shape({ accountId: uuid(1), deviceId: uuid(2) });
    await assert.rejects(
      privacyService(plainDb, shapelessResolve, () => NOW)
        .exportPreview("tok"), code("sign_in"));
    await assert.rejects(
      teleportService(plainDb, shapelessResolve, () => NOW,
        { teleportBinding: () => ({ device: uuid(2) }),
          moveDevice: () => true })
        .offer("tok", { call: uuid(3), targetDevice: uuid(4),
          clientId: uuid(5) }), code("sign_in"));

    // Shapeless callsApi wired teleport binding/move.
    let bound = 0;
    const shapelessCalls = shape({
      teleportBinding: () => { bound++; return { device: uuid(2) }; },
      moveDevice: () => true });
    await assert.rejects(
      teleportService(plainDb, resolve, () => NOW, shapelessCalls)
        .offer("tok", { call: uuid(3), targetDevice: uuid(4),
          clientId: uuid(5) }), code("unavailable"));
    assert.equal(bound, 0, "shapeless callsApi bound");

    // Shapeless audit client / guard result / row.
    let queries = 0;
    const auditDb = shape({ query: async () => {
      queries++; return { rows: [{ present: "orbit_security_audit" }] };
    } });
    await assert.rejects(audit(auditDb, "logout_all", uuid(1)),
      /audit_table_check_failed/);
    assert.equal(queries, 0, "shapeless audit db queried");
    const fnResult = { query: async (sql) => sql.includes("to_regclass")
      ? fnWith({ rows: [{ present: null }] }) : { rows: [] } };
    await assert.rejects(audit(fnResult, "logout_all", uuid(1)),
      /audit_table_check_failed/);
  }
});

const fakeDb = () => ({ transaction: async (fn) => fn({
  query: async (sql, params) => {
    if (sql.includes("FROM orbit_accounts"))
      return { rows: [{ id: uuid(1) }] };
    if (sql.includes("FROM orbit_devices") &&
        !sql.includes("orbit_push_tokens"))
      return { rows: [{ id: params[0] }] };
    if (sql.includes("to_regclass"))
      return { rows: [{ present: null }] };
    if (sql.includes("orbit_push_tokens"))
      return { rows: [{ deviceId: uuid(2), provider: "fcm",
        tokenHash: "A".repeat(43) }] };
    return { rows: [] };
  } }) });

test("sessions: shapeless provider containers/store/provider/options/db", async () => {
  const store = { put: async () => ({}), get: async () => Buffer.alloc(0),
    remove: async () => ({}) };
  const provider = { synthetic: true, send: async () => ({ ok: true }) };
  for (const shape of [arrayWith, fnWith]) {
    // Shapeless containers: enabled-but-unwired, never wired.
    const vault = sessions(fakeDb(), () => NOW,
      { pushVault: shape({ enabled: true, key: Buffer.alloc(32, 7) }) });
    await assert.rejects(vault.pushTokens.register("A".repeat(43),
      { provider: "fcm", token: "t".repeat(20) }), code("unavailable"));
    const media = sessions(fakeDb(), () => NOW,
      { mediaGrants: shape({ enabled: true, mode: "lab",
          objectStore: store }) });
    assert.equal(media.media, null, "shapeless media container wired");
    const push = sessions(fakeDb(), () => NOW,
      { pushDispatch: shape({ enabled: true, mode: "lab", provider }) });
    assert.deepEqual(push.pushDispatch.status(),
      { enabled: true, wired: false, synthetic: false });
    // Shapeless nested store/provider laundered into plain snapshots.
    const media2 = sessions(fakeDb(), () => NOW,
      { mediaGrants: { enabled: true, mode: "lab",
          objectStore: shape(store) } });
    assert.equal(media2.media, null, "shapeless object store wired");
    const push2 = sessions(fakeDb(), () => NOW,
      { pushDispatch: { enabled: true, mode: "lab",
          provider: shape(provider) } });
    assert.equal(push2.pushDispatch.status().wired, false,
      "shapeless push provider wired");
    // Shapeless options container honoured provider fields.
    const opts = sessions(fakeDb(), () => NOW, shape({
      pushDispatch: { enabled: true, mode: "lab", provider } }));
    assert.equal(opts.pushDispatch?.status().wired ?? false, false,
      "shapeless options wired push");
    // Shapeless database pinned its transaction.
    let tx = 0;
    const db = shape({ transaction: async (fn) => {
      tx++; return fakeDb().transaction(fn);
    } });
    assert.throws(() => sessions(db, () => NOW),
      /mls database\/resolve/);
    assert.equal(tx, 0);
  }
  // Plain wiring still works.
  const ok = sessions(fakeDb(), () => NOW, {
    pushDispatch: { enabled: true, mode: "lab", provider } });
  assert.equal(ok.pushDispatch.status().wired, true);
});

test("reminders: array provider/pushTokens/target/job refuse or drop", async () => {
  const targets = async () =>
    [{ deviceId: uuid(2), provider: "fcm" }];
  const provider = { synthetic: true, send: async () => ({ ok: true }) };
  for (const shape of [arrayWith, fnWith]) {
    assert.throws(() => createReminderDispatcher({
      pushTokens: { targets, removeTarget: async () => {} },
      provider: shape(provider) }),
      /reminder dispatch requires the synthetic provider/);
    assert.throws(() => createReminderDispatcher({
      pushTokens: shape({ targets, removeTarget: async () => {} }),
      provider }),
      /reminder dispatch requires the synthetic provider/);
  }
  // Array/function target entries and job are dropped/refused,
  // never dispatched to.
  let sent = 0;
  const notify = createReminderDispatcher({
    pushTokens: { targets: async () => [
        arrayWith({ deviceId: uuid(2), provider: "fcm" }),
        fnWith({ deviceId: uuid(3), provider: "fcm" })],
      removeTarget: async () => {} },
    provider: { synthetic: true,
      send: async () => { sent++; return { ok: true }; } } });
  const r = await notify({ jobId: "j1", accountId: uuid(1) });
  assert.equal(sent, 0, "shapeless target dispatched");
  assert.equal(r.sent, 0);
  for (const shape of [arrayWith, fnWith]) {
    const suppressed = await notify(
      shape({ jobId: "j2", accountId: uuid(1) }));
    assert.deepEqual(suppressed, { sent: 0, suppressed: "no_targets" });
  }
  assert.equal(sent, 0);
});
