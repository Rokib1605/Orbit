// Feature flags. Lab: prototypes default on for synthetic testing.
// Staging: default OFF, explicit ADDA_FLAGS="b05:on" opt-in for
// synthetic staging only (config also requires ADDA_SYNTHETIC_DATA=1).
// Production: forced OFF until each gate passes and the feature is
// promoted here in code.
//
// REV-03 independent review X1/A5/A6: the registry previously failed
// OPEN — every op not listed (send/sync/history/...) was enabled in
// every mode, so a production deploy accepted server-readable
// base64 envelopes with no MLS group. Now every RPC op is explicitly
// classified: CORE_CONTENT_OPS (message content path) are gated by
// mode+synthetic-ack, ACCOUNT_OPS (no content) stay available, and
// anything unknown is disabled. Flag-string parsing is strict and
// shared with config.mjs so the synthetic-data gate cannot be
// bypassed by parser differentials (e.g. "b05:on:extra").
const FEATURES = {
  b01: ["presence_set", "typing_set", "typing_clear", "room_state"],
  b03: ["call_incoming", "call_invite", "call_accept", "call_decline", "call_cancel",
    "call_hangup", "call_state", "call_signal", "call_signal_poll", "call_reconnect"],
  b05: ["availability_set", "availability_clear", "availability_friends",
    "poll_create", "poll_vote", "poll_close", "poll_get", "poll_convert",
    "meetup_create", "meetup_list", "meetup_rsvp", "meetup_cancel"],
  b06: ["schedule", "schedule_reschedule", "schedule_cancel", "schedule_list"],
  b07: ["chat_pref_set", "chat_pref_list", "saved_set", "saved_list"],
  a07: ["attachment_reserve", "attachment_complete", "attachment_list",
    "attachment_remove", "attachment_grant", "attachment_grant_redeem",
    "push_register", "push_unregister"],
  // A05 MLS coordination: default OFF until CP02 gates pass.
  a05: ["mls_key_package_register", "mls_key_package_claim",
    "mls_group_create", "mls_commit", "mls_state",
    "mls_welcome_queue", "mls_welcome_claim", "mls_key_package_status",
    "mls_commit_fetch"],
  // REV-07/08 privacy previews: counts/categories only, no content,
  // no actual deletion/export. Default OFF in every mode (incl.
  // lab); explicit opt-in works in lab, or in staging only with
  // the synthetic-data ack; production is forced OFF in code
  // until the deletion/export policy gates pass (owner decisions:
  // grace period, retained/anonymized categories, IdP subject
  // handling). Unlike the prototype features it is NOT in
  // PROTOTYPE_FEATURES, so lab never enables it by default.
  privacy: ["account_export_preview", "account_deletion_preview",
    "account_export_manifest_preview",
    "account_deletion_schedule_preview"],
  // REV-07 MLS retention pruning (mls.mjs pruneMlsRetention):
  // no RPC ops; a worker/cleanup caller must check
  // enabled("mls_retention") and pass enabled:true explicitly.
  // Default OFF everywhere, staging opt-in is synthetic-only,
  // production forced OFF until retention-days policy and the
  // closed_at schema gap are decided (see NOTES-B.md).
  mls_retention: [],
  // REV-09B session-eviction notice: no RPC ops; sessions.mjs
  // issue() adds evictedSessions only when the entrypoint passes
  // enabled("eviction_notice") explicitly (server.mjs,
  // enrollment.mjs, device-approval.mjs). Default OFF everywhere
  // (incl. lab, NOT a prototype feature); explicit opt-in works
  // in lab, or in staging only with the synthetic-data ack;
  // production/unknown forced OFF until the eviction-UX policy
  // (client wording, when to surface) is decided by the owner.
  eviction_notice: [],
  // INT-next4 SEC-02 ceremony wiring: no RPC ops; the deployed
  // entrypoint (server.mjs) constructs enrollment() and passes it
  // to http.mjs only when enabled("oidc_ceremony") is true, and
  // http.mjs re-checks the flag per request. Default OFF in every
  // mode (incl. lab, NOT a prototype feature); explicit opt-in
  // works in lab, or in staging only with the synthetic-data ack;
  // production/unknown forced OFF until the real IdP tenant,
  // App Links and ChatGPT/owner promotion gates pass. Flag-off
  // means the ceremony routes do not exist (404), exactly as
  // before this wiring; no fixture identity is ever wired here.
  oidc_ceremony: [],
  // AUTONOMOUS-NEXT2-B P04 wiring prep: real flag tokens for the
  // synthetic P04 prototypes (durable outbox / sealed vault /
  // attachment bytes in prod-b-p04). Previously P04_*_FLAGS were
  // informational frozen-false and no ADDA_FLAGS token existed, so
  // integrator wiring had nothing real to gate on. No RPC ops:
  // the integrator constructs a P04 module / starts its worker /
  // mounts byte routes ONLY when enabled("p04_*") === true (see
  // prod-b-p04/src/p04-wiring.synthetic.mjs), re-checked per
  // dispatch like oidc_ceremony. Default OFF in every mode (incl.
  // lab, NOT prototype features); explicit opt-in works in lab,
  // or in staging only with the synthetic-data ack; production/
  // unknown forced OFF until FCM/APNs/KMS/object-store, real-PG
  // contention proof and owner promotion gates pass. Enabling a
  // flag alone wires nothing and promotes nothing (0/56).
  p04_outbox: [], p04_vault: [], p04_attachment_bytes: [],
  // B1-A F26/F09 reminder wiring prep: no RPC ops; the entrypoint
  // (server.mjs) passes enabled("f26_reminders") && enabled("b05")
  // into sessions(), which then enqueues meetup reminders on
  // create/RSVP/convert, invalidates on cancel/RSVP-off, and ticks
  // a SYNTHETIC dispatcher (content-free wake-up payload only;
  // push tokens are hashed-only, real FCM/APNs absent). Default
  // OFF in every mode (incl. lab, NOT a prototype feature);
  // explicit opt-in works in lab, or in staging only with the
  // synthetic-data ack; production/unknown forced OFF. Enabling
  // it proves no push delivery and no OS alarm (0/56 promoted).
  f26_reminders: [],
  // Phase 3 foundations (MB10): registered, default OFF, no ops yet.
  // Prerequisites (identity + CP02 encryption) must pass first.
  p3_double_lock: [], p3_parallel_chat: [], p3_ghost: [],
  p3_vault: [], p3_memory: [], p3_fair_meet: [],
};
// X1: ops that create/read message content or room history. Until
// real IdP + MLS/CP02 gates pass these run only in lab, or in
// staging with explicit synthetic-data acknowledgement. Production
// is hard-off in code; ADDA_FLAGS cannot enable them there.
// REV-19 adversarial: these exported policy tables were mutable
// (same class as REV-18's CALL_STALE_MS). Emptying
// PROTOTYPE_FEATURES in-process re-enabled every prototype
// feature in production (verified snapshot b01..a07 true), and
// pushing to ACCOUNT_OPS/KNOWN_FEATURES widened what the gates
// below accept. Freeze them; classification is policy, not config.
export const CORE_CONTENT_OPS = Object.freeze([
  "send", "edit", "delete", "heart", "sync", "sync_all", "history",
  "inbox", "read", "create", "add_member", "remove", "transfer_owner",
  "rooms",
]);
// Non-content account/graph/session ops. Still authenticated and
// rate-limited; they expose no message content.
export const ACCOUNT_OPS = Object.freeze([
  "friends", "invite", "accept", "block", "unblock", "scope",
  "devices", "device_rename", "device_revoke", "logout",
  "logout_all", "sessions_list",
]);
const OP_FEATURE = new Map(
  Object.entries(FEATURES).flatMap(([feature, ops]) =>
    ops.map((op) => [op, feature])),
);
export const PROTOTYPE_FEATURES = Object.freeze(
  ["b01", "b03", "b05", "b06", "b07", "a07"]);
export const KNOWN_FEATURES = Object.freeze(
  [...Object.keys(FEATURES), "core"]);

// Strict shared parser: "name:on|off" tokens only, known names only.
// Throws on anything else so config and runtime can never disagree.
export function parseFlags(env = "") {
  // REV-12 adversarial: String() coercion let a programmatic
  // non-string (["privacy:on"], {toString}) enable features.
  // Env values are strings; anything else is malformed.
  if (typeof env !== "string")
    throw new Error("ADDA_FLAGS: invalid token (expected known feature:on|off)");
  const parsed = new Map();
  for (const raw of String(env).split(",")) {
    const part = raw.trim();
    if (!part) continue;
    const match = /^([a-z][a-z0-9_]*):(on|off)$/.exec(part);
    if (!match || !KNOWN_FEATURES.includes(match[1]))
      // B18-B AN2: never echo the invalid token -- a secret
      // pasted into ADDA_FLAGS by mistake (or a multi-KB value)
      // landed verbatim in the startup error / logs, the one
      // config value config.mjs otherwise never prints.
      throw new Error("ADDA_FLAGS: invalid token (expected known feature:on|off)");
    // B23-B AS5: duplicates were last-wins, so a contradictory
    // "privacy:on,privacy:off" (or a later token re-enabling
    // what an earlier one disabled) silently resolved instead
    // of refusing ambiguous security config at startup.
    if (parsed.has(match[1]))
      throw new Error("ADDA_FLAGS: invalid token (expected known feature:on|off)");
    parsed.set(match[1], match[2] === "on");
  }
  return parsed;
}

export function featureFlags(env = process.env.ADDA_FLAGS ?? "",
  mode = process.env.ADDA_MODE ?? "lab",
  syntheticAck = process.env.ADDA_SYNTHETIC_DATA === "1") {
  // REV-06: an unrecognised mode (typo/case) must fail closed like
  // production, never re-enable prototypes via the staging opt-in arm.
  if (!["lab", "staging", "production"].includes(mode)) mode = "production";
  // REV-11 adversarial: the synthetic-data ack is a boolean
  // contract (callers pass env === "1"). A truthy non-boolean
  // ("false", "0", 1) previously enabled staging core/privacy;
  // only exact true counts now.
  syntheticAck = syntheticAck === true;
  const parsed = parseFlags(env);
  const disabled = new Set(["a05", "privacy", "mls_retention",
    "eviction_notice", "oidc_ceremony",
    "p04_outbox", "p04_vault", "p04_attachment_bytes", "f26_reminders",
    "p3_double_lock", "p3_parallel_chat",
    "p3_ghost", "p3_vault", "p3_memory", "p3_fair_meet"]);
  if (mode !== "lab") for (const f of PROTOTYPE_FEATURES) disabled.add(f);
  for (const [name, on] of parsed) {
    if (!on) { disabled.add(name); continue; }
    // Explicit opt-in works in lab/staging (synthetic) only;
    // production and a05 outside lab can never be enabled by env.
    if (mode !== "production" && !(name === "a05" && mode !== "lab") &&
        name !== "core")
      disabled.delete(name);
  }
  if (mode !== "lab") disabled.add("a05");
  if (mode === "production") for (const f of PROTOTYPE_FEATURES) disabled.add(f);
  // REV-07/09B: privacy previews, MLS retention pruning and the
  // session-eviction notice are synthetic-only opt-ins.
  // Staging without the synthetic-data ack and production (including an unrecognised mode coerced
  // to production above) can never enable them via ADDA_FLAGS.
  if (mode === "production" || (mode === "staging" && !syntheticAck)) {
    // AUTONOMOUS-B adversarial: prototype features were missing
    // from this arm, so featureFlags("b05:on","staging",false)
    // enabled plaintext prototype ops at runtime; only config.mjs
    // startup refusal stood in the way. Any caller deriving flags
    // without loadConfig (rpc/http defaults, future wiring) failed
    // open. Prototypes are synthetic-only in staging, like core.
    for (const f of PROTOTYPE_FEATURES) disabled.add(f);
    disabled.add("privacy");
    disabled.add("mls_retention");
    disabled.add("eviction_notice");
    disabled.add("oidc_ceremony");
    // AUTONOMOUS-NEXT2-B: P04 prototypes same synthetic-only arm.
    for (const f of ["p04_outbox", "p04_vault", "p04_attachment_bytes",
        "f26_reminders"])
      disabled.add(f);
    // REV-20 adversarial: p3_* foundations same synthetic-only arm.
    for (const f of ["p3_double_lock", "p3_parallel_chat",
        "p3_ghost", "p3_vault", "p3_memory", "p3_fair_meet"])
      disabled.add(f);
  }
  // X1 core gate: lab on (synthetic), staging only with synthetic
  // ack, production hard-off until MLS+IdP promotion in code.
  // "core:off" can always disable it further.
  const coreEnabled = parsed.get("core") !== false &&
    (mode === "lab" || (mode === "staging" && syntheticAck));
  return {
    enabled: (feature) => feature === "core" ? coreEnabled
      : KNOWN_FEATURES.includes(feature) && !disabled.has(feature),
    opEnabled: (op) => {
      if (CORE_CONTENT_OPS.includes(op)) return coreEnabled;
      if (ACCOUNT_OPS.includes(op)) return true;
      const feature = OP_FEATURE.get(op);
      return feature !== undefined && !disabled.has(feature);
    },
    snapshot: () => Object.fromEntries(
      [...Object.keys(FEATURES), "core"].map((f) => [f,
        f === "core" ? coreEnabled : !disabled.has(f)]),
    ),
  };
}
