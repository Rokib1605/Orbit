// B41-A adversarial fold probe: B40 merged271 took B40-C's
// sessions.mjs/server.mjs wholesale (C base was 262, pre-mood /
// pre-integrator), silently dropping B39-B mood wiring from
// sessions() and the B39-C b37 integrator seam from server.mjs,
// while flags/config/rpc kept advertising both. Mood ops then
// fail closed `unavailable` even flag-on; the integrator seam
// is never constructed. These tests pin the merged wiring:
// mood + signal hardening coexist in one sessions() instance,
// server.mjs constructs both seams, and the three folded flags
// (f20_mood, f14_reactions, b37_webrtc_hardening) stay default
// OFF / production forced OFF. Gates off, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags } from "../flags.mjs";

test("fold: sessions() exposes mood alongside signal hardening", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), da = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [da, a]);
  });
  const s = sessions(db, Date.now, { webrtcSignalHardening: true });
  assert.equal(typeof s.mood?.set, "function");
  assert.equal(typeof s.mood?.list, "function");
  const access = (await s.issue(
    { issuer: "test", subject: a, deviceId: da })).access;
  assert.deepEqual(await s.mood.list(access),
    { self: { mood: "default", version: 0 }, chats: [] });
  assert.deepEqual(
    await s.mood.set(access, { scope: "self", mood: "calm" }),
    { scope: "self", room: null, mood: "calm", version: 1 });
});

test("fold: server.mjs constructs b37 integrator + hardening", async () => {
  const src = await readFile(
    new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(src, /createB37Integrator\(\{ flags, mode: config\.mode,/);
  assert.match(src,
    /webrtcSignalHardening: flags\.enabled\("b37_webrtc_hardening"\)/);
  const sess = await readFile(
    new URL("../sessions.mjs", import.meta.url), "utf8");
  assert.match(sess, /mood: moodService\(database, resolve\)/);
  assert.match(sess, /signalHardening: webrtcSignalHardening === true/);
});

test("fold: f20/f14/b37 flags default off, production forced off", () => {
  const names = ["f20_mood", "f14_reactions", "b37_webrtc_hardening"];
  for (const mode of ["lab", "staging", "production", "unknown"])
    for (const ack of [false, true]) {
      const f = featureFlags("", mode, ack);
      for (const n of names)
        assert.equal(f.enabled(n), false, `${n} ${mode}`);
    }
  const on = names.map((n) => `${n}:on`).join(",");
  for (const mode of ["production", "unknown"]) {
    const f = featureFlags(on, mode, true);
    for (const n of names)
      assert.equal(f.enabled(n), false, `${n} ${mode} :on`);
  }
  assert.equal(featureFlags(on, "staging", false)
    .enabled("f14_reactions"), false);
});
