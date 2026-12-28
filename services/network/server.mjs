// MB21 staging entrypoint. Fail-closed: deployed modes require the
// full validated config (database, OIDC issuer/client/secret and
// redirect URI) and bind loopback only, behind the TLS reverse
// proxy in docs/staging/Caddyfile.template. This process serves
// the RPC/refresh HTTP adapter and runs the worker tick; it does
// perform enrollment only behind the oidc_ceremony flag
// (INT-next4, default OFF everywhere; staging synthetic-ack
// only; production/unknown forced off + explicit ":on"
// startup-refused in config.mjs) and must not be exposed
// publicly until identity/CP02/owner gates pass.
import { loadConfig, logLine, readiness, workerTickMs } from "./config.mjs";
import { postgres, migrate } from "./database.mjs";
import { sessions } from "./sessions.mjs";
import { featureFlags } from "./flags.mjs";
import { createNetworkServer } from "./http.mjs";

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
// REV-08A: MLS retention pruning is armed only by the flag
// (default off; production/unknown startup-refused in
// config.mjs, runtime forced off in flags.mjs) plus the
// owner-set retention days; dry-run unless explicitly armed.
const flags = featureFlags(config.flags, config.mode,
  process.env.ADDA_SYNTHETIC_DATA === "1");
const session = sessions(database, Date.now, {
  // B1-A F26/F09 reminder wiring prep: synthetic dispatcher only,
  // default OFF (f26_reminders), staging synthetic-ack only,
  // production forced off in flags.mjs + startup-refused in
  // config.mjs. Requires b05 too (meetups/availability ops).
  // Real FCM/APNs absent: enabling proves no push/alarm delivery.
  f26Reminders: flags.enabled("f26_reminders") && flags.enabled("b05"),
  // REV-09B: default off (see flags.mjs/config.mjs). This
  // session serves RPC/refresh and never calls issue(); the
  // notice reaches a client only via the enrollment /
  // device-approval issue paths, which thread the same flag.
  evictionNotice: flags.enabled("eviction_notice"),
  mlsRetention: {
    enabled: flags.enabled("mls_retention"),
    retentionDays: config.mlsRetentionDays,
    dryRun: config.mlsRetentionDryRun,
  },
});
// INT-next4 SEC-02 ceremony wiring (synthetic, flag-off): only
// an explicit oidc_ceremony opt-in constructs enrollment() --
// which runs OIDC discovery against the configured issuer, so
// an unreachable/misconfigured IdP fails startup closed instead
// of serving a broken ceremony. Flag-off (the default) never
// imports enrollment/provider and the routes do not exist.
// Fixture identities are never wired here (fixture:false;
// enrollment/provider refuse fixture outside lab regardless).
// Registration policy stays config-owned (closed by default
// deployed); http.mjs re-checks the flag per request.
let ceremony = null;
if (flags.enabled("oidc_ceremony")) {
  const { enrollment } = await import("./enrollment.mjs");
  ceremony = await enrollment(database, { env: process.env, fixture: false });
  console.log(logLine("info", "oidc_ceremony_enabled_synthetic"));
}
const app = createNetworkServer(session, {
  host: "127.0.0.1", port: config.port,
  readiness: () => readiness(database),
  ceremony,
  // P01: empty unless ADDA_TRUSTED_PROXIES configured (then XFF
  // honoured only from those edge peers); redacted error logs.
  trustedProxies: config.trustedProxies,
  logger: (line) => console.error(line),
  // REV-11: validated-config flags, never env re-derivation in
  // http.mjs/rpc.mjs (lab default when ADDA_MODE is unset).
  flags,
});
if (flags.enabled("f26_reminders"))
  console.log(logLine("info", "f26_reminders_enabled_synthetic"));
const address = await app.listen();
console.log(logLine("info", "listening", { count: address.port }));

const tickMs = workerTickMs(process.env); // REV-05: NaN-safe, clamped
let ticking = false; // REV-06: never overlap worker ticks in-process
const timer = setInterval(() => {
  if (ticking) return;
  ticking = true;
  session.workers.runOnce({})
    .catch(() => console.error(logLine("error", "worker_tick_failed")))
    .finally(() => { ticking = false; });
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
