// MB21 staging entrypoint. Fail-closed: deployed modes require the
// full validated config (database, OIDC issuer/client/secret and
// redirect URI) and bind loopback by default (B96-A: an exact
// private bridge address only via the validated ADDA_BIND_HOST
// opt-in in config.mjs, never wildcard/public), behind the TLS
// reverse proxy in docs/staging/Caddyfile.template. This process serves
// the RPC/refresh HTTP adapter and runs the worker tick; it does
// perform enrollment/recovery only behind the oidc_ceremony flag
// (INT-next4, default OFF everywhere; staging synthetic-ack
// only; production/unknown forced off + explicit ":on"
// startup-refused in config.mjs) and must not be exposed
// publicly until identity/CP02/owner gates pass.
import { loadConfig, logLine, readiness, workerTickMs } from "./config.mjs";
import { postgres, migrate } from "./database.mjs";
import { sessions } from "./sessions.mjs";
import { featureFlags } from "./flags.mjs";
import { createNetworkServer } from "./http.mjs";
import { startWorkerLoop } from "./worker-loop.mjs";
import { createB37Integrator } from "./b37-integrator.mjs";
import {
  createMetrics, createEventLoopMonitor, collectProcessMetrics,
} from "./metrics.mjs";

const config = loadConfig(process.env);
// B75-B startup refusal: the production image sets
// NODE_ENV=production and excludes the fixture/SQLite lab, so
// a lab mode (or the lab opt-in) inside it is a deployment
// defect, refused before any database connection -- the lab
// opt-in must never resurrect lab defaults in the image.
if (process.env.NODE_ENV === "production" &&
    (!config.deployed ||
     process.env.ADDA_ALLOW_LAB_SERVER === "1")) {
  console.error(logLine("error", "refusing_lab_server_in_production"));
  process.exit(2);
}
if (!config.deployed && process.env.ADDA_ALLOW_LAB_SERVER !== "1") {
  console.error(logLine("error", "refusing_lab_server"));
  process.exit(2);
}
// B93-A instrumentation: one bounded, fail-open metrics
// registry for DB pool/tx/query, HTTP in-flight/route latency
// and per-RPC-op latency, plus process/event-loop gauges
// refreshed on the worker tick below. Programmatic snapshot
// only -- no metrics HTTP route is mounted, flags/gates are
// untouched, and nothing here is a capacity claim.
const metrics = createMetrics();
const eventLoopMonitor = createEventLoopMonitor();
const database = postgres(config.databaseUrl, { metrics });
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
  // B38-B IQ-06/F09: durable availability, default OFF
  // (f09_durable_availability), staging synthetic-ack only,
  // production forced off + startup-refused. Requires b05.
  durableAvailability: flags.enabled("f09_durable_availability") &&
    flags.enabled("b05"),
  // B44-B F30 Since You Left, default OFF (f30_since_left),
  // staging synthetic-ack only, production forced off +
  // startup-refused. Requires b05 (meetup/poll sources).
  // Confirmed-change metadata only; no push preview exists.
  f30SinceLeft: flags.enabled("f30_since_left") &&
    flags.enabled("b05"),
  // B45-B F32 Claim & Cover, default OFF (f32_claim_cover),
  // staging synthetic-ack only, production forced off +
  // startup-refused. Requires b05 (meetup host duties).
  // Responsibility handover only, never account takeover.
  f32ClaimCover: flags.enabled("f32_claim_cover") &&
    flags.enabled("b05"),
  // B47-B F47 Focus Orbit quietCheck composition, default OFF
  // (f47_focus_orbit), staging synthetic-ack only, production
  // forced off + startup-refused. Requires b05 (dispatch seam).
  // Synthetic dispatch only; no push/OS claim.
  f47FocusOrbit: flags.enabled("f47_focus_orbit") &&
    flags.enabled("b05"),
  // B40-C: WebRTC signal hardening, default OFF
  // (b37_webrtc_hardening), staging synthetic-ack only,
  // production forced off. Requires b03 (call ops). Validates
  // SDP/ICE before relay.
  webrtcSignalHardening: flags.enabled("b37_webrtc_hardening") &&
    flags.enabled("b03"),
  // B43-C: TURN credential minting behind call-party
  // authorization (same flag; call_ice_servers). No coturn
  // deployment/secret exists in this entrypoint yet (owner
  // gate: TURN host + secret management + private-relay-range
  // denial), so urls/secret are null: enabling the flag alone
  // mints nothing and call_ice_servers fails closed
  // `unavailable` instead of handing out static credentials.
  turnConfig: { enabled: flags.enabled("b37_webrtc_hardening") &&
      flags.enabled("b03"), mode: config.mode,
    urls: null, secret: null },
  // B41-C: durable sealed push-token vault (b37_push_vault,
  // default OFF; staging synthetic-ack only; production forced
  // off). No KMS key source exists in this entrypoint yet
  // (owner gate), so key is null: enabling the flag alone fails
  // push_register closed `unavailable` instead of silently
  // storing hash-only tokens, and wires no FCM/APNs dispatch.
  pushVault: { enabled: flags.enabled("b37_push_vault") &&
      flags.enabled("a07"), key: null },
  // B42-C: encrypted media grants wired to the durable
  // attachment manifest (b37_media_grants, default OFF; staging
  // synthetic-ack only; production forced off). No object-store
  // provider/credentials exist in this entrypoint yet (owner
  // gate), so objectStore is null: enabling the flag alone fails
  // attachment_complete closed `unavailable` instead of silently
  // marking manifests ready without byte verification, exposes
  // no media facade and mounts no byte route/RPC op.
  mediaGrants: { enabled: flags.enabled("b37_media_grants") &&
      flags.enabled("a07"), mode: config.mode, objectStore: null },
  // B44-C: content-free push dispatch (b37_push_dispatch,
  // default OFF; staging synthetic-ack only; production forced
  // off). No FCM/APNs credentials or KMS vault key exist in
  // this entrypoint yet (owner gate), so provider is null:
  // enabling the flag alone sends nothing, dispatchWakeup
  // fails closed `unavailable`, and validated reminders are
  // never settled via the synthetic provider.
  pushDispatch: { enabled: flags.enabled("b37_push_dispatch") &&
      flags.enabled("a07"), mode: config.mode, provider: null },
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
// INT-next4 SEC-02 ceremony wiring (synthetic, flag-off) +
// B37-B P01 real auth wiring: only an explicit oidc_ceremony
// opt-in mounts the ceremony routes (/v1/auth/* +
// /v1/enrollment/* aliases, incl. recovery). Flag-off (the
// default; production/unknown forced off) never imports the
// ceremony and the routes do not exist. Flag-on mounts the
// lazy auth-ceremony facade: PKCE + App Links contract is
// validated synchronously, OIDC discovery runs on first use,
// and a provider that is absent/misconfigured/unreachable
// fails closed per-request with 503 auth_unavailable (no
// session minted, no fake/fixture identity -- fixture:false
// always here) instead of killing the whole process, so
// health/readiness and already-issued sessions keep working
// while the IdP is down. Registration policy stays
// config-owned (closed by default deployed); http.mjs
// re-checks the flag per request.
let ceremony = null;
if (flags.enabled("oidc_ceremony")) {
  // B75-B: a missing ceremony module/package is a deployment
  // defect (the isolated image must contain identity helpers
  // + openid-client), refused at startup with a pinned code --
  // distinct from an unreachable IdP, which stays per-request
  // 503 auth_unavailable below.
  let createAuthCeremony;
  try {
    ({ createAuthCeremony } = await import("./auth-ceremony.mjs"));
  } catch {
    console.error(logLine("error", "oidc_ceremony_unavailable"));
    process.exit(2);
  }
  // B97-B: hand the ceremony the config-resolved secret
  // (direct or OIDC_CLIENT_SECRET_FILE) instead of raw
  // process.env, so the file is read once at startup and the
  // validated value is the one in force; the *_FILE key is
  // cleared so the ceremony's both-set refusal cannot trip on
  // the already-resolved pair.
  ceremony = createAuthCeremony(database,
    { env: { ...process.env,
        OIDC_CLIENT_SECRET: config.oidcClientSecret || undefined,
        OIDC_CLIENT_SECRET_FILE: undefined },
      fixture: false });
  const status = ceremony.status();
  console.log(logLine("info",
    status.configured
      ? "oidc_ceremony_enabled_synthetic"
      : "oidc_ceremony_provider_absent_fail_closed",
    { error_code: status.reason ?? undefined }));
}
// B39-C integrator seam (restored B41-A: B40 merged271 took
// B40-C server.mjs wholesale and dropped this construction):
// the single construction point for the B37-C slices (OpenMLS
// boundary / media grants / push vault / WebRTC hardening).
// Wired here with NO providers, credentials or keys, so every
// gated access fails closed `unavailable` until an
// owner-provisioned provider is injected at this call site;
// nothing is mounted (no routes/RPC/worker), flag-off
// (default; production/unknown forced off + explicit ":on"
// startup-refused in config.mjs) loads none of the modules and
// logs nothing. Enabling a b37_* flag alone promotes nothing.
const b37 = createB37Integrator({ flags, mode: config.mode,
  syntheticAck: process.env.ADDA_SYNTHETIC_DATA === "1" });
{
  const open = Object.entries(b37.status().kinds)
    .filter(([, k]) => k.gateOpen).map(([kind]) => kind);
  if (open.length)
    console.log(logLine("info",
      "b37_integrator_provider_absent_fail_closed",
      { count: open.length }));
}
const app = createNetworkServer(session, {
  // B96-A: validated bind (loopback default; private bridge
  // literal only with ack + trusted edge, see config.mjs).
  host: config.bindHost, port: config.port,
  privateBindAck: config.bindPrivate,
  readiness: () => readiness(database),
  ceremony,
  // P01: empty unless ADDA_TRUSTED_PROXIES configured (then XFF
  // honoured only from those edge peers); redacted error logs.
  trustedProxies: config.trustedProxies,
  logger: (line) => console.error(line),
  // REV-11: validated-config flags, never env re-derivation in
  // http.mjs/rpc.mjs (lab default when ADDA_MODE is unset).
  flags,
  metrics,
});
if (flags.enabled("f26_reminders"))
  console.log(logLine("info", "f26_reminders_enabled_synthetic"));
if (flags.enabled("f09_durable_availability"))
  console.log(logLine("info", "f09_durable_availability_enabled_synthetic"));
if (flags.enabled("b37_webrtc_hardening") && flags.enabled("b03")) {
  console.log(logLine("info", "b37_webrtc_hardening_enabled_synthetic"));
  console.log(logLine("info",
    "b37_turn_config_absent_fail_closed"));
}
if (flags.enabled("b37_push_vault") && flags.enabled("a07"))
  console.log(logLine("info", "b37_push_vault_key_absent_fail_closed"));
if (flags.enabled("b37_media_grants") && flags.enabled("a07"))
  console.log(logLine("info",
    "b37_media_grants_store_absent_fail_closed"));
if (flags.enabled("b37_push_dispatch") && flags.enabled("a07"))
  console.log(logLine("info",
    "b37_push_dispatch_provider_absent_fail_closed"));
const address = await app.listen();
console.log(logLine("info", "listening", { count: address.port }));

const tickMs = workerTickMs(process.env); // REV-05: NaN-safe, clamped
// Codex lifecycle (preserved over union setInterval): fixed-delay
// single-flight loop; stop() cancels the next tick and drains the
// in-flight one, so shutdown never closes the DB under a tick.
const worker = startWorkerLoop({
  run: () => {
    // B93-A: refresh process/event-loop gauges each tick;
    // fail-open, never blocks or fails the worker tick.
    collectProcessMetrics(metrics, eventLoopMonitor);
    return session.workers.runOnce({});
  },
  intervalMs: tickMs,
  onError: () => console.error(logLine("error", "worker_tick_failed")),
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // No new ticks or requests; drain both before closing the DB
  // pool. Hard deadline: a wedged client/provider must not block
  // restart (codex discipline).
  const deadline = setTimeout(() => {
    console.error(logLine("error", "shutdown_timeout"));
    process.exit(1);
  }, 30_000);
  try {
    eventLoopMonitor.stop();
    const results = await Promise.allSettled([worker.stop(), app.close()]);
    await database.close();
    if (results.some(r => r.status === "rejected")) throw Error("shutdown failed");
    clearTimeout(deadline);
    process.exit(0);
  } catch {
    clearTimeout(deadline);
    process.exit(1);
  }
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, shutdown);
