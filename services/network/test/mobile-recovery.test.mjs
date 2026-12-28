import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Use the same Dart SDK gate as the two-client transport contract.
test("Dart validates sign-in callbacks, send acknowledgments and transfer completion", {
  skip: process.env.ORBIT_DART_CONTRACT !== "1" && "requires Dart contract runner",
  timeout: 30000,
}, async t => {
  const mobile = new URL("../../../apps/mobile/", import.meta.url);
  const script = fileURLToPath(new URL("tool/check_recovery.dart", mobile));
  // The network job has Dart only. Resolve the real app package without
  // installing Flutter or writing over the app's own package configuration.
  const dir = await mkdtemp(join(tmpdir(), "adda-dart-contract-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, "package_config.json");
  await writeFile(config, JSON.stringify({
    configVersion: 2,
    packages: [{ name: "orbit", rootUri: mobile.href, packageUri: "lib/", languageVersion: "3.10" }],
  }));
  const result = await promisify(execFile)("dart", ["--packages=" + config, script], { timeout: 25000 });
  assert.match(result.stdout, /recovery contracts passed/);
});
