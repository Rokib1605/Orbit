// B68-C: B67-B hardened config.mjs only (template-label /
// bare-public-suffix provider hosts, example-UUID / my-* /
// demo-* / descending-sequence credentials, secret built
// from the public client id by containment); the merged
// auth-ceremony contract validator and direct provider()
// copies (B67-A full parity with B66) still accepted those
// shapes non-lab, reaching discovery / minting a contract
// config refuses. MLS: adapter blobs capped at 262144
// while every coordinated blob (commit/welcome/key
// package) caps at 65536 in mls.mjs, so the adapter could
// advance library state on a commit/welcome coordination
// can never store; forbidden-key compounds embedding
// signing/session/chain/root/identity/sender/api/master/
// encryption/decryption/keypair/passphrase/mnemonic/
// private/seed stems crossed; coordination commit roster
// grew past the adapter's 257 cap (B39-A) across commits.
// Test doubles / embedded DB / local refusal only; no
// provider/credential/crypto claim, gates unchanged
// (0/56, flags OFF), lab synthetic preserved.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { validateAuthContract } from "../auth-ceremony.mjs";
import { provider } from "../../identity/provider.mjs";
import { mlsGroupLifecycle } from "../mls-adapter.mjs";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const code = (c) => (e) => e?.code === c;
const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const blob = (s) => Buffer.from(s).toString("base64url");
const REAL = {
  ADDA_MODE: "staging",
  OIDC_ISSUER: "https://id.adda-b68-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123",
  OIDC_REDIRECT_URI: "https://app.adda-b68-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b68-synthetic.com",
};

test("auth contract: template-label / bare public-suffix hosts", () => {
  assert.equal(validateAuthContract(REAL).ok, true);
  for (const host of ["auth.yourdomain.com", "id.your-domain.com",
      "id.yoursite.com", "id.placeholder.com",
      "example.adda-b68-synthetic.com", "co.uk", "github.io",
      "appspot.com", "netlify.app", "com.bd"])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_ISSUER: `https://${host}` }).ok, false, host);
  // Redirect + App-Link pin carry the same rules.
  for (const host of ["app.yourdomain.com", "placeholder.com",
      "github.io"])
    assert.equal(validateAuthContract({ ...REAL,
      OIDC_REDIRECT_URI: `https://${host}/auth/callback`,
      ADDA_APP_LINK_HOST: host }).ok, false, host);
  // A template word inside a longer label is a real host.
  assert.equal(validateAuthContract({ ...REAL,
    OIDC_ISSUER: "https://id.examplecorp.com" }).ok, true);
  // Lab synthetic shapes preserved.
  assert.equal(validateAuthContract({ ADDA_MODE: "lab",
    OIDC_ISSUER: "https://issuer.adda.test",
    OIDC_CLIENT_ID: "client-123",
    OIDC_CLIENT_SECRET: "s".repeat(32),
    OIDC_REDIRECT_URI: "https://app.adda.test/auth/callback" }).ok, true);
});

test("auth contract: B67-B placeholder + containment credentials", () => {
  for (const bad of [
    { OIDC_CLIENT_ID: "123e4567-e89b-12d3-a456-426614174000" },
    { OIDC_CLIENT_SECRET: "00000000-0000-4000-8000-000000000001" },
    { OIDC_CLIENT_SECRET: "11111111-1111-4111-8111-111111111111" },
    { OIDC_CLIENT_ID: "my-client-id" },
    { OIDC_CLIENT_ID: "demo-android-client" },
    { OIDC_CLIENT_SECRET: "zyxwvutsrqponmlk" },
    { OIDC_CLIENT_SECRET: "9876543210987654" },
    { OIDC_CLIENT_SECRET: "1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9" },
    // Secret built from the public client id (containment,
    // either direction; client id >= 8 chars, config parity).
    { OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: "xx-adda-android-yy-123" },
    { OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: "adda-android-secret" },
    { OIDC_CLIENT_ID: "prefix-adda-android-suffix",
      OIDC_CLIENT_SECRET: "adda-android" },
  ])
    assert.equal(validateAuthContract({ ...REAL, ...bad }).ok,
      false, JSON.stringify(bad));
  assert.equal(validateAuthContract(REAL).ok, true);
  // Short client id substring in a generated secret passes
  // (config containment floor), as does a real UUID secret.
  assert.equal(validateAuthContract({ ...REAL,
    OIDC_CLIENT_ID: "adda",
    OIDC_CLIENT_SECRET: "adda-x9f2k7-random-value" }).ok, true);
  assert.equal(validateAuthContract({ ...REAL,
    OIDC_CLIENT_SECRET: "9f2c4a10-7b3d-4e8a-9c1f-2d5b6a7e8f90" }).ok, true);
});

test("provider: template host / B67-B credential refused pre-discovery",
  async () => {
    const base = { ADDA_MODE: "production",
      OIDC_ISSUER: "https://id.adda-b68-synthetic.com",
      OIDC_CLIENT_ID: "adda-android",
      OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" };
    for (const bad of [
      { OIDC_ISSUER: "https://auth.yourdomain.com" },
      { OIDC_ISSUER: "https://github.io" },
      { OIDC_ISSUER: "https://example.adda-b68-synthetic.com" },
      { OIDC_CLIENT_ID: "my-client-id" },
      { OIDC_CLIENT_SECRET: "zyxwvutsrqponmlk" },
      { OIDC_CLIENT_SECRET: "123e4567-e89b-12d3-a456-426614174000" },
      { OIDC_CLIENT_SECRET: "xx-adda-android-yy-123" },
    ])
      await assert.rejects(provider(false, { ...base, ...bad }),
        { message: "missing_config" }, JSON.stringify(bad));
    // Fixture lab path unchanged.
    const fx = await provider(true, { ADDA_MODE: "lab" });
    assert.ok((await fx.begin(
      "https://client.invalid/orbit/callback", "Maya")).url);
  });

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
const BIG = "A".repeat(65537); // one past mls.mjs blobOk cap
const MAX = "A".repeat(65536); // exactly at the cap

test("adapter: coordinated blobs capped at mls.mjs 65536", async () => {
  // Oversize create commit: unavailable, no half-created group.
  let creates = 0;
  const a = adapter({ createGroup: async ({ memberDeviceIds }) => {
    creates++;
    return { epoch: 0, commit: creates === 1 ? BIG : MAX,
      welcomes: memberDeviceIds.map((d) =>
        ({ deviceId: d, welcome: blob("w-" + d) })) };
  } });
  await assert.rejects(a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }),
    code("unavailable"));
  assert.throws(() => a.state(uuid(1)), code("unavailable"));
  // Exactly-at-cap commit still works.
  assert.equal((await a.createGroup({ roomId: uuid(1),
    creatorDeviceId: uuid(2), memberDeviceIds: [uuid(3)] }))
    .commit.length, 65536);
  // Oversize welcome on add: state unchanged (epoch/roster).
  const b = adapter({ addMembers: async ({ epoch, deviceIds }) =>
    ({ epoch: epoch + 1, commit: blob("c"),
      welcomes: deviceIds.map((d) =>
        ({ deviceId: d, welcome: BIG })) }) });
  await b.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(b.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: blob("kp") }] }),
    code("unavailable"));
  assert.equal(b.state(uuid(1)).epoch, 0);
  assert.deepEqual(b.state(uuid(1)).roster, [uuid(2)]);
  // Oversize key package input: refused before the library.
  let calls = 0;
  const c = adapter({ addMembers: async (arg) => {
    calls++; return fakeLibrary().addMembers(arg); } });
  await c.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  await assert.rejects(c.addMembers({ roomId: uuid(1),
    deviceIds: [uuid(4)],
    keyPackages: [{ deviceId: uuid(4), package: BIG }] }),
    code("invalid_request"));
  assert.equal(calls, 0, "library called with oversize key package");
  // Oversize processWelcome input: refused before the library.
  await assert.rejects(c.processWelcome({ roomId: uuid(5),
    deviceId: uuid(2), welcome: BIG }), code("invalid_request"));
  // Ciphertext is NOT a coordinated blob: >65536 still flows
  // (65536 plaintext + library overhead), both directions.
  const d = adapter({
    encrypt: async ({ epoch }) => ({ epoch, ciphertext: BIG }),
    decrypt: async () => ({ plaintext: "hello" }),
  });
  await d.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2) });
  assert.equal((await d.encrypt({ roomId: uuid(1),
    deviceId: uuid(2), plaintext: "hi" })).ciphertext.length, 65537);
  assert.equal((await d.decrypt({ roomId: uuid(1),
    deviceId: uuid(2), epoch: 0, ciphertext: BIG })).plaintext,
    "hello");
});

test("adapter: forbidden compound stems refused", async () => {
  let calls = 0;
  const counting = {};
  for (const m of ["createGroup"]) {
    const inner = fakeLibrary()[m];
    counting[m] = async (arg) => { calls++; return inner(arg); };
  }
  const a = adapter(counting);
  for (const key of ["mySigningKey", "sessionKeyBytes",
      "chainKeyHex", "rootKeyMaterial", "identityKeyPair",
      "senderKeyId", "apiKeyValue", "masterKeyHex",
      "encryptionKeyBytes", "decryptionKeyBytes", "keyPairHex",
      "passphrase", "mnemonicPhrase", "privateBytes",
      "seedWords"])
    await assert.rejects(a.createGroup({ roomId: uuid(1),
      creatorDeviceId: uuid(2), [key]: "secret" }),
      code("invalid_request"), key);
  assert.equal(calls, 0, "library called with forbidden args");
  // Plain op still works (no legitimate field embeds a stem).
  await a.createGroup({ roomId: uuid(1), creatorDeviceId: uuid(2),
    memberDeviceIds: [uuid(3)] });
});

test("coordination: commit roster capped at adapter 257", async (t) => {
  const db = await testDatabase(t);
  const people = Array.from({ length: 258 }, () =>
    ({ accountId: randomUUID(), deviceId: randomUUID() }));
  const group = randomUUID();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
      await c.query(
        "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
        [p.deviceId, blob(p.deviceId).padEnd(43, "x").slice(0, 43)]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, people[0].accountId]);
    for (const p of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
  });
  const s = sessions(db, () => Date.now());
  const token = (await s.issue({ issuer: "test",
    subject: people[0].accountId, deviceId: people[0].deviceId })).access;
  await s.mls.createGroup(token, { room: group });
  // Creator + 256 = 257 roster (adapter cap) still works.
  const added = await s.mls.commit(token, { room: group,
    commitId: randomUUID(), epoch: 0, commit: blob("c1"),
    add: people.slice(1, 257).map((p) =>
      ({ accountId: p.accountId, deviceId: p.deviceId })) });
  assert.equal(added.epoch, 1);
  // One more (258) is a roster no adapter group can hold.
  await assert.rejects(s.mls.commit(token, { room: group,
    commitId: randomUUID(), epoch: 1, commit: blob("c2"),
    add: [{ accountId: people[257].accountId,
      deviceId: people[257].deviceId }] }), code("invalid_request"));
  const state = await s.mls.state(token, { room: group });
  assert.equal(state.epoch, 1);
  assert.equal(state.members.length, 257);
});
