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
  // Phase 3 foundations (MB10): registered, default OFF, no ops yet.
  // Prerequisites (identity + CP02 encryption) must pass first.
  p3_double_lock: [], p3_parallel_chat: [], p3_ghost: [],
  p3_vault: [], p3_memory: [], p3_fair_meet: [],
};
// X1: ops that create/read message content or room history. Until
// real IdP + MLS/CP02 gates pass these run only in lab, or in
// staging with explicit synthetic-data acknowledgement. Production
// is hard-off in code; ADDA_FLAGS cannot enable them there.
export const CORE_CONTENT_OPS = [
  "send", "edit", "delete", "heart", "sync", "sync_all", "history",
  "inbox", "read", "create", "add_member", "remove", "transfer_owner",
  "rooms",
];
// Non-content account/graph/session ops. Still authenticated and
// rate-limited; they expose no message content.
export const ACCOUNT_OPS = [
  "friends", "invite", "accept", "block", "unblock", "scope",
  "devices", "device_rename", "device_revoke", "logout",
  "logout_all", "sessions_list",
];
const OP_FEATURE = new Map(
  Object.entries(FEATURES).flatMap(([feature, ops]) =>
    ops.map((op) => [op, feature])),
);
export const PROTOTYPE_FEATURES = ["b01", "b03", "b05", "b06", "b07", "a07"];
export const KNOWN_FEATURES = [...Object.keys(FEATURES), "core"];

// Strict shared parser: "name:on|off" tokens only, known names only.
// Throws on anything else so config and runtime can never disagree.
export function parseFlags(env = "") {
  const parsed = new Map();
  for (const raw of String(env).split(",")) {
    const part = raw.trim();
    if (!part) continue;
    const match = /^([a-z][a-z0-9_]*):(on|off)$/.exec(part);
    if (!match || !KNOWN_FEATURES.includes(match[1]))
      throw new Error(`ADDA_FLAGS: invalid token "${part}" (expected known feature:on|off)`);
    parsed.set(match[1], match[2] === "on");
  }
  return parsed;
}

export function featureFlags(env = process.env.ADDA_FLAGS ?? "",
  mode = process.env.ADDA_MODE ?? "lab",
  syntheticAck = process.env.ADDA_SYNTHETIC_DATA === "1") {
  const parsed = parseFlags(env);
  const disabled = new Set(["a05", "p3_double_lock", "p3_parallel_chat",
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
