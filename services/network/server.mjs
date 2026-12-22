// MB21 staging entrypoint. Fail-closed: deployed modes require the
// full validated config (database, OIDC issuer/client/secret and
// redirect URI) and bind loopback only, behind the TLS reverse
// proxy in docs/staging/Caddyfile.template. This process serves
// the RPC/refresh HTTP adapter and runs the worker tick; it does
// not perform enrollment (no provider ceremony here) and must not
// be exposed publicly until identity/CP02/owner gates pass.
import { loadConfig, logLine, readiness } from "./config.mjs";
import { postgres, migrate } from "./database.mjs";
import { sessions } from "./sessions.mjs";
import { createNetworkServer } from "./http.mjs";

const config = loadConfig(process.env);
// This entrypoint has no real enrollment or reviewed E2EE. A valid
// configuration is not authorization to activate production messaging.
if (config.mode === "production" ||
    (config.mode === "staging" && process.env.ADDA_ALLOW_SYNTHETIC_STAGING !== "1")) {
  console.error(logLine("error", "refusing_unapproved_real_server"));
  process.exit(2);
}
if (!config.deployed && process.env.ADDA_ALLOW_LAB_SERVER !== "1") {
  console.error(logLine("error", "refusing_lab_server"));
  process.exit(2);
}
const database = postgres(config.databaseUrl);
if (process.env.ADDA_MIGRATE === "1") await migrate(database);
const ready = await readiness(database);
if (!ready.ready) {
  console.error(logLine("error", "not_ready", { count: ready.migrations }));
  process.exit(3);
}
const session = sessions(database);
const app = createNetworkServer(session, {
  host: "127.0.0.1", port: config.port,
  readiness: () => readiness(database),
});
const address = await app.listen();
console.log(logLine("info", "listening", { count: address.port }));

const rawTick = Number(process.env.ADDA_WORKER_TICK_MS ?? 5000);
const tickMs = Number.isFinite(rawTick) ? Math.max(1000, rawTick) : 5000;
let ticking = false;
const timer = setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try { await session.workers.runOnce({}); }
  catch { console.error(logLine("error", "worker_tick_failed")); }
  finally { ticking = false; }
}, tickMs);
timer.unref?.();

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    clearInterval(timer);
    await app.close().catch(() => {});
    await database.close().catch(() => {});
    process.exit(0);
  });
}
