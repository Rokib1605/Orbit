import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Use the same Dart SDK gate as the two-client transport contract.
test("Dart validates sign-in callbacks, send acknowledgments and transfer completion", {
  skip: process.env.ORBIT_DART_CONTRACT !== "1" && "requires Dart contract runner",
  timeout: 30000,
}, async () => {
  const script = fileURLToPath(new URL("../../../apps/mobile/tool/check_recovery.dart", import.meta.url));
  const result = await promisify(execFile)("dart", [script], { timeout: 25000 });
  assert.match(result.stdout, /recovery contracts passed/);
});
