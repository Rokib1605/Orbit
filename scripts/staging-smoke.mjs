// MB06 staging smoke: config validation + readiness against a real
// DATABASE_URL. Synthetic/disposable databases only. Exits non-zero
// on any failure. Usage: DATABASE_URL=postgres://… node scripts/staging-smoke.mjs
import { loadConfig, readiness } from "../services/network/config.mjs";
import { postgres, migrate } from "../services/network/database.mjs";

const config = loadConfig({ ...process.env, ADDA_MODE: process.env.ADDA_MODE ?? "staging" });
const db = postgres(config.databaseUrl);
try {
  await migrate(db);
  const r = await readiness(db);
  console.log(JSON.stringify({ mode: config.mode, ...r }));
  if (!r.ready) process.exitCode = 1;
} finally {
  await db.close();
}
