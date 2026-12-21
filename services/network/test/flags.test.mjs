import assert from "node:assert/strict";
import test from "node:test";
import { featureFlags } from "../flags.mjs";

test("flags default on, env disables per feature", () => {
  assert.equal(featureFlags("").opEnabled("typing_set"), true);
  const flags = featureFlags("b01:off,b06:off,unknown:off");
  assert.equal(flags.opEnabled("typing_set"), false);
  assert.equal(flags.opEnabled("schedule"), false);
  assert.equal(flags.opEnabled("send"), true);
  assert.equal(flags.snapshot().b07, true);
});
