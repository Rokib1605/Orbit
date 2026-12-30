// REV-10 adversarial: unknown ADDA_MODE (typo/case) must fail
// closed for fixture identities everywhere, not only in the
// exact "staging"/"production" strings. Previously
// ADDA_MODE=Production bypassed the fixture refusal in
// enrollment/provider/enrollment-lab and defaulted registration
// open. Embedded/unit only; flags off; no production claim.
import assert from "node:assert/strict";
import test from "node:test";
import { enrollment } from "../enrollment.mjs";
import { createEnrollmentLab } from "../enrollment-lab.mjs";
import { provider } from "../../identity/provider.mjs";

for (const mode of ["Production", "STAGING", "prod", " staging", ""]) {
  test(`REV-10 fixture refused for ADDA_MODE=${JSON.stringify(mode)}`, async () => {
    await assert.rejects(
      enrollment({}, { fixture: true, env: { ADDA_MODE: mode } }),
      /fixture enrollment refused/);
    await assert.rejects(
      provider(true, { ADDA_MODE: mode }),
      (e) => e?.code === "fixture_refused_in_deployed_mode" ||
        /fixture_refused/.test(String(e?.message ?? e)));
    const prev = process.env.ADDA_MODE;
    process.env.ADDA_MODE = mode;
    try {
      await assert.rejects(createEnrollmentLab({}, { fixture: true }),
        /Enrollment lab requires/);
    } finally {
      if (prev === undefined) delete process.env.ADDA_MODE;
      else process.env.ADDA_MODE = prev;
    }
  });
}

test("REV-10 fixture still allowed in explicit lab mode (provider)", async () => {
  const id = await provider(true, { ADDA_MODE: "lab" });
  assert.equal(typeof id.begin, "function");
});
