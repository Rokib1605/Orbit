// MB06 staging smoke: config validation + readiness against a real
// DATABASE_URL. Synthetic/disposable databases only. Exits non-zero
// on any failure. See docs/ADDA_STAGING.md for the disposable configuration.
import { disposableStagingUrl, readiness } from "../services/network/config.mjs";
import { postgres, migrate } from "../services/network/database.mjs";

const db = postgres(disposableStagingUrl(process.env));
try {
  await migrate(db);
  const r = await readiness(db);
  console.log(JSON.stringify({ mode: "staging", ...r }));
  if (!r.ready) process.exitCode = 1;
} finally {
  await db.close();
}
