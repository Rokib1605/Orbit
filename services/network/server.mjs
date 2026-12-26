// MB21 staging entrypoint. Fail-closed: deployed modes require the
// full validated config (database, OIDC issuer/client/secret and
// redirect URI) and bind loopback only, behind the TLS reverse
// proxy in docs/staging/Caddyfile.template. This process serves
// the RPC/refresh HTTP adapter and runs the worker tick; it does
// not perform enrollment (no provider ceremony here) and must not
// be exposed publicly until identity/CP02/owner gates pass.
import { loadConfig, logLine, readiness, workerTickMs } from "./config.mjs";
import { postgres, migrate } from "./database.mjs";
import { sessions } from "./sessions.mjs";
import { createNetworkServer } from "./http.mjs";
import { startWorkerLoop } from "./worker-loop.mjs";

const config = loadConfig(process.env);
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

const tickMs = workerTickMs(process.env); // REV-05: NaN-safe, clamped
const worker = startWorkerLoop({
  run: () => session.workers.runOnce({}),
  intervalMs: tickMs,
  onError: () => console.error(logLine("error", "worker_tick_failed")),
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // No new ticks or requests; drain both before closing the DB pool.
  // A hard deadline keeps a wedged client/provider from blocking restart.
  const deadline = setTimeout(() => {
    console.error(logLine("error", "shutdown_timeout"));
    process.exit(1);
  }, 30_000);
  try {
    const results = await Promise.allSettled([worker.stop(), app.close()]);
    await database.close();
    if (results.some(r => r.status === "rejected")) throw Error("shutdown failed");
    clearTimeout(deadline);
    process.exit(0);
  } catch {
    clearTimeout(deadline);
    console.error(logLine("error", "shutdown_failed"));
    process.exit(1);
  }
}
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, shutdown);
