import assert from "node:assert/strict";
import test from "node:test";
import { featureFlags } from "../flags.mjs";

test("flags default on, env disables per feature", () => {
  assert.equal(featureFlags("").opEnabled("typing_set"), true);
  // A5/A6: unknown/malformed flag tokens fail closed at startup.
  assert.throws(() => featureFlags("unknown:off"), /ADDA_FLAGS/);
  assert.throws(() => featureFlags("b05:on:extra"), /ADDA_FLAGS/);
  const flags = featureFlags("b01:off,b06:off");
  assert.equal(flags.opEnabled("typing_set"), false);
  assert.equal(flags.opEnabled("schedule"), false);
  assert.equal(flags.opEnabled("send"), true);
  assert.equal(flags.snapshot().b07, true);
});

test("A07 disable covers push registration and manifests", () => {
  const flags = featureFlags("a07:off");
  for (const op of ["attachment_reserve", "attachment_complete","attachment_list",
    "attachment_remove","push_register","push_unregister"]) {
    assert.equal(flags.opEnabled(op), false);
  }
  assert.equal(flags.opEnabled("room_state"), true);
});

test("disabled calls cannot be discovered or started", () => {
  const flags = featureFlags("b03:off");
  for (const op of ["call_incoming", "call_invite", "call_accept", "call_state"]) {
    assert.equal(flags.opEnabled(op), false);
  }
});
