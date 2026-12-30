// B40-A adversarial fold tests: B39-B mood + B39-C integrator +
// privacy export partition on the merged 267-file tree.
// Embedded PGlite only; gates off; 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { moodService } from "../mood.mjs";
import { privacyService } from "../privacy.mjs";
import { loadConfig } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { NetworkFailure } from "../delivery.mjs";

async function seed(t) {
  const db = await testDatabase(t);
  const a = uuid(), da = uuid(), room = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [da, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, a]);
  });
  return { db, a, da, room };
}

test("mood set snapshots validated fields: caller mutation during resolve cannot retarget scope/mood/expectedVersion", async (t) => {
  const f = await seed(t);
  let mutate = null;
  const resolve = async () => {
    if (mutate) { const m = mutate; mutate = null; m(); }
    return { accountId: f.a, deviceId: f.da };
  };
  const mood = moodService(f.db, resolve);
  // Validated as self/calm; mutation to chat/invalid mood during
  // the resolve await must not reach the store (pre-fix: CHECK
  // violation surfaced as an uncaught DB error, or stored night).
  const data = { scope: "self", mood: "calm" };
  mutate = () => { data.scope = "chat"; data.mood = "not-a-mood"; };
  assert.deepEqual(await mood.set("tok", data),
    { scope: "self", room: null, mood: "calm", version: 1 });
  // expectedVersion conflict cannot be mutated away mid-flight.
  const stale = { scope: "self", mood: "bright", expectedVersion: 99 };
  mutate = () => { stale.expectedVersion = 1; };
  await assert.rejects(mood.set("tok", stale),
    (e) => e.code === "id_conflict");
  assert.deepEqual((await mood.list("tok")).self,
    { mood: "calm", version: 1 });
});

test("export manifest sections partition categories incl. moodPrefs", async (t) => {
  const f = await seed(t);
  const resolve = async () => ({ accountId: f.a, deviceId: f.da });
  const mood = moodService(f.db, resolve);
  await mood.set("tok", { scope: "self", mood: "night" });
  await mood.set("tok", { scope: "chat", room: f.room, mood: "calm" });
  const privacy = privacyService(f.db, resolve);
  const man = await privacy.exportManifestPreview("tok");
  assert.equal(man.categories.moodPrefs, 2);
  const sectionCounts = Object.assign({},
    ...man.sections.map((s) => s.counts));
  assert.deepEqual(sectionCounts, man.categories);
});

test("folded flags: f20_mood + b37_* default off, production startup-refused together", () => {
  for (const mode of ["lab", "staging", "production", "unknown"])
    for (const ack of [false, true]) {
      const flags = featureFlags("", mode, ack);
      assert.equal(flags.enabled("f20_mood"), false, mode);
      for (const name of ["b37_mls_adapter", "b37_media_grants",
        "b37_push_vault", "b37_webrtc_hardening"])
        assert.equal(flags.enabled(name), false, `${mode} ${name}`);
    }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "0123456789abcdef",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging, ADDA_MODE: "production",
    ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "f20_mood:on,b37_mls_adapter:on" }), /f20_mood/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f20_mood:on,b37_push_vault:on" }),
    /requires ADDA_SYNTHETIC_DATA=1/);
});
