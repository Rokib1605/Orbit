// B63-B remaining closable CP gaps: F13 Message Layers
// (CP07-08, new flag f13_message_layers) + F24 Friendship
// Vault (CP16-17, registered flag p3_vault) coordination
// backends. Both default OFF every mode incl. lab, staging
// synthetic-ack opt-in only, production/unknown forced off
// + startup-refused. COORDINATION ONLY: F13 records an
// intended audience + consent, stores NO layer content and
// enforces NO visibility (per-member cryptographic
// visibility stays blocked on CP02 MLS); F24 records a
// recovery quorum policy + guardian consent/approvals,
// stores NO vault item/key and executes NO recovery
// (encrypted items + two-key recovery + audit stay
// blocked). No fake encryption/auth claim. 0/56 promoted.
// Embedded PGlite only.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
const LAYER_OPS = ["layer_create", "layer_list", "layer_state",
  "layer_consent", "layer_revoke", "layer_close"];
const VAULT_OPS = ["vault_propose", "vault_state",
  "vault_consent", "vault_recovery_approve",
  "vault_recovery_cancel", "vault_revoke"];
const NOW = Date.UTC(2026, 11, 29, 0, 0);

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  const room = uuid(), direct = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    const pair = (x, y) => x < y ? [x, y] : [y, x];
    await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      pair(a, b));
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all(
    [issue(a), issue(b), issue(c), issue(d)]);
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const rev = async (r) => (await query(
    "SELECT revision FROM orbit_rooms WHERE id=$1", [r]))[0].revision;
  return { db, s, a, b, c, d, A, B, C, D, room, direct, query,
    issue, rev, setNow: (v) => { now = v; }, now: () => now };
}

test("flags: f13_message_layers + p3_vault default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86);
  for (const [flag, ops] of [["f13_message_layers", LAYER_OPS],
      ["p3_vault", VAULT_OPS]]) {
    assert.equal(parseFlags(`${flag}:on`).get(flag), true);
    for (const mode of ["lab", "staging", "production"])
      for (const ack of [false, true]) {
        const fl = featureFlags("", mode, ack);
        assert.equal(fl.enabled(flag), false, `${flag} ${mode}`);
        for (const op of ops)
          assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
      }
    for (const op of ops) {
      assert.equal(featureFlags(`${flag}:on`, "lab", false)
        .opEnabled(op), true, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", false)
        .opEnabled(op), false, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", true)
        .opEnabled(op), true, op);
      for (const mode of ["production", "unknown"])
        assert.equal(featureFlags(`${flag}:on`, mode, true)
          .opEnabled(op), false, `${mode} ${op}`);
    }
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const flag of ["f13_message_layers", "p3_vault"]) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F13 layer activates only when every intended-audience member consents; non-audience sees nothing", async (t) => {
  const f = await fixture(t);
  const layers = f.s.messageLayers;
  assert.ok(layers, "messageLayers facade wired in sessions");
  const r = await f.rev(f.room);
  // Audience must include creator, be >=2 distinct active
  // members, at current roster revision; no content field.
  await assert.rejects(layers.create(f.A,
    { room: f.room, rev: r, audience: [f.a] }),
    code("invalid_request"));
  await assert.rejects(layers.create(f.A,
    { room: f.room, rev: r, audience: [f.b, f.c] }),
    code("invalid_request"));
  await assert.rejects(layers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.a] }),
    code("invalid_request"));
  await assert.rejects(layers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.d] }),
    code("unavailable"));
  await assert.rejects(layers.create(f.A,
    { room: f.room, rev: r + 9, audience: [f.a, f.b] }),
    code("roster_changed"));
  await assert.rejects(layers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.b],
      envelope: "x" }), code("invalid_request"));
  await assert.rejects(layers.create(f.D,
    { room: f.room, rev: r, audience: [f.d, f.a] }),
    code("unavailable"));
  let st = await layers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.b] });
  assert.deepEqual([st.state, st.consentCount, st.audienceCount,
    st.ownConsent, st.room],
    ["pending", 1, 2, true, f.room]);
  assert.deepEqual([...st.audience].sort(), [f.a, f.b].sort());
  const layer = st.layer;
  // Non-audience room member + outsider: uniform unavailable,
  // and list never reveals the layer to them.
  await assert.rejects(layers.state(f.C, { room: f.room, layer }),
    code("unavailable"));
  await assert.rejects(layers.consent(f.C,
    { room: f.room, layer, rev: r }), code("unavailable"));
  assert.deepEqual(
    (await layers.list(f.C, { room: f.room })).layers, []);
  assert.equal(
    (await layers.list(f.B, { room: f.room })).layers.length, 1);
  // Audience consent activates; idempotent re-consent.
  st = await layers.consent(f.B, { room: f.room, layer, rev: r });
  assert.deepEqual([st.state, st.consentCount], ["active", 2]);
  st = await layers.consent(f.B, { room: f.room, layer, rev: r });
  assert.equal(st.consentCount, 2);
  // Revoke deactivates immediately; re-consent reactivates.
  st = await layers.revoke(f.B, { room: f.room, layer });
  assert.deepEqual([st.state, st.consentCount, st.ownConsent],
    ["pending", 1, false]);
  st = await layers.consent(f.B, { room: f.room, layer, rev: r });
  assert.equal(st.state, "active");
  // Only creator closes; close deletes layer + audience rows.
  await assert.rejects(layers.close(f.B, { room: f.room, layer }),
    code("unavailable"));
  st = await layers.close(f.A, { room: f.room, layer });
  assert.equal(st.state, "closed");
  await assert.rejects(layers.state(f.A, { room: f.room, layer }),
    code("unavailable"));
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_message_layers"))[0].n, 0);
});

test("F13 roster change resets layers; direct block refuses; rpc flag gate", async (t) => {
  const f = await fixture(t);
  const layers = f.s.messageLayers;
  const r = await f.rev(f.room);
  const st = await layers.create(f.A,
    { room: f.room, rev: r, audience: [f.a, f.b, f.c] });
  await layers.consent(f.B, { room: f.room, layer: st.layer, rev: r });
  // Roster revision bump: prior audience/consent never carries.
  await f.query(
    "UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1",
    [f.room]);
  assert.deepEqual(
    (await layers.list(f.A, { room: f.room })).layers, []);
  await assert.rejects(
    layers.state(f.A, { room: f.room, layer: st.layer }),
    code("unavailable"));
  // Direct-room block either way refuses uniformly.
  const rd = await f.rev(f.direct);
  await f.query(
    "INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.b, f.a]);
  await assert.rejects(layers.create(f.A,
    { room: f.direct, rev: rd, audience: [f.a, f.b] }),
    code("unavailable"));
  await assert.rejects(layers.list(f.A, { room: f.direct }),
    code("unavailable"));
  // RPC: flag off = unavailable, flag on (lab) dispatches.
  const off = rpc(f.s, featureFlags("", "lab", false));
  const denied = await off(f.A, { version: 1,
    op: "layer_list", data: { room: f.room } });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  const on = rpc(f.s,
    featureFlags("f13_message_layers:on", "lab", false));
  const viaRpc = await on(f.A, { version: 1,
    op: "layer_list", data: { room: f.room } });
  assert.equal(viaRpc.status, 200, JSON.stringify(viaRpc.body));
  assert.deepEqual(viaRpc.body.result.layers, []);
  const extra = await on(f.A, { version: 1,
    op: "layer_list", data: { room: f.room, extra: 1 } });
  assert.equal(extra.status, 400, JSON.stringify(extra.body));
});

test("F24 vault policy activates only with every member consent; recovery needs threshold fresh approvals, executes nothing", async (t) => {
  const f = await fixture(t);
  const vault = f.s.vault;
  assert.ok(vault, "vault facade wired in sessions");
  const r = await f.rev(f.room);
  let st = await vault.state(f.A, { room: f.room });
  assert.deepEqual([st.state, st.threshold, st.consentCount,
    st.recoveryReady], ["none", null, 0, false]);
  // Two-key floor + ceiling at member count; no item/key field.
  await assert.rejects(vault.propose(f.A,
    { room: f.room, rev: r, threshold: 1 }),
    code("invalid_request"));
  await assert.rejects(vault.propose(f.A,
    { room: f.room, rev: r, threshold: 4 }),
    code("invalid_request"));
  await assert.rejects(vault.propose(f.A,
    { room: f.room, rev: r, threshold: 2, item: "x" }),
    code("invalid_request"));
  await assert.rejects(vault.propose(f.D,
    { room: f.room, rev: r, threshold: 2 }),
    code("unavailable"));
  st = await vault.propose(f.A,
    { room: f.room, rev: r, threshold: 2 });
  assert.deepEqual([st.state, st.threshold, st.consentCount,
    st.memberCount, st.ownConsent],
    ["pending", 2, 1, 3, true]);
  // Conflicting re-propose refused; identical is idempotent.
  await assert.rejects(vault.propose(f.B,
    { room: f.room, rev: r, threshold: 3 }),
    code("unavailable"));
  st = await vault.propose(f.A,
    { room: f.room, rev: r, threshold: 2 });
  assert.equal(st.consentCount, 1);
  st = await vault.consent(f.B, { room: f.room, rev: r });
  assert.equal(st.state, "pending");
  st = await vault.consent(f.C, { room: f.room, rev: r });
  assert.deepEqual([st.state, st.consentCount], ["active", 3]);
  // One approval is not recovery-ready (threshold 2).
  st = await vault.recoveryApprove(f.A, { room: f.room });
  assert.deepEqual([st.recoveryApprovals, st.recoveryReady,
    st.recoveryUntil], [1, false, null]);
  // Stale approval (>5 min) does not count.
  f.setNow(NOW + 6 * 60_000);
  f.A = await f.issue(f.a); f.B = await f.issue(f.b);
  f.C = await f.issue(f.c);
  st = await vault.recoveryApprove(f.B, { room: f.room });
  assert.deepEqual([st.recoveryApprovals, st.recoveryReady],
    [1, false]);
  st = await vault.recoveryApprove(f.A, { room: f.room });
  assert.deepEqual([st.recoveryReady, st.recoveryUntil],
    [true, new Date(NOW + 6 * 60_000 + 15 * 60_000).toISOString()]);
  // Any member cancels the recovery window immediately.
  st = await vault.recoveryCancel(f.C, { room: f.room });
  assert.deepEqual([st.recoveryReady, st.recoveryApprovals],
    [false, 0]);
  // Revoke drops to pending; last revoke deletes the policy.
  st = await vault.revoke(f.C, { room: f.room });
  assert.deepEqual([st.state, st.consentCount], ["pending", 2]);
  await vault.revoke(f.B, { room: f.room });
  st = await vault.revoke(f.A, { room: f.room });
  assert.deepEqual([st.state, st.threshold], ["none", null]);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_vault_policies"))[0].n, 0);
  // RPC flag gate.
  const off = rpc(f.s, featureFlags("", "lab", false));
  const denied = await off(f.A, { version: 1,
    op: "vault_state", data: { room: f.room } });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  const on = rpc(f.s, featureFlags("p3_vault:on", "lab", false));
  const viaRpc = await on(f.A, { version: 1,
    op: "vault_state", data: { room: f.room } });
  assert.equal(viaRpc.status, 200, JSON.stringify(viaRpc.body));
  assert.equal(viaRpc.body.result.state, "none");
});

test("privacy counts own layer audiences + vault consents; cleanup reaps stale pending only", async (t) => {
  const f = await fixture(t);
  const r = await f.rev(f.direct);
  const layer = await f.s.messageLayers.create(f.A,
    { room: f.direct, rev: r, audience: [f.a, f.b] });
  await f.s.vault.propose(f.A,
    { room: f.direct, rev: r, threshold: 2 });
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.equal(preview.categories.messageLayerAudiences, 1);
  assert.equal(preview.categories.vaultConsents, 1);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  assert.equal(deletion.wouldDelete.messageLayerAudiences, 1);
  assert.equal(deletion.wouldDelete.vaultConsents, 1);
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const section = manifest.sections.find(
    (s) => s.name === "messages_and_activity");
  assert.equal(section.counts.messageLayerAudiences, 1);
  assert.equal(section.counts.vaultConsents, 1);
  // Fresh pending rows survive cleanup; 91-day-old reaped.
  // (Layer is pending: b never consented. Vault pending: 1<2.)
  let counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.deepEqual([counts.messageLayersReaped,
    counts.vaultPoliciesReaped], [0, 0]);
  await f.query(
    "UPDATE orbit_message_layers SET created_at=$1, updated_at=$1",
    [new Date(NOW - 91 * 86400_000)]);
  await f.query(
    "UPDATE orbit_vault_policies SET created_at=$1, updated_at=$1",
    [new Date(NOW - 91 * 86400_000)]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.deepEqual([counts.messageLayersReaped,
    counts.vaultPoliciesReaped], [1, 1]);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_message_layer_audience"))[0].n,
    0);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_vault_consents"))[0].n, 0);
  assert.ok(layer.layer);
});
