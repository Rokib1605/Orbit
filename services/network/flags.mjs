// Feature flags for B01-B07 prototypes. Lab: default on for synthetic
// testing. Staging: default OFF, explicit ADDA_FLAGS="b05:on" opt-in
// for synthetic staging only. Production: forced OFF until each gate
// in docs/B08_VERIFICATION.md passes and the feature is promoted here.
// Production promotion requires each gate in docs/B08_VERIFICATION.md.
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
const DEFAULT_OFF = new Set(["a05", "p3_double_lock", "p3_parallel_chat",
  "p3_ghost", "p3_vault", "p3_memory", "p3_fair_meet"]);
const OP_FEATURE = new Map(
  Object.entries(FEATURES).flatMap(([feature, ops]) =>
    ops.map((op) => [op, feature])),
);

const PROTOTYPE = ["b01", "b03", "b05", "b06", "b07", "a07"];
export function featureFlags(env = process.env.ADDA_FLAGS ?? "", mode = process.env.ADDA_MODE ?? "lab") {
  const disabled = new Set(DEFAULT_OFF);
  if (mode !== "lab") for (const f of PROTOTYPE) disabled.add(f);
  for (const part of env.split(",")) {
    const [name, value] = part.split(":").map(token => token.trim());
    if (name && value === "off" && FEATURES[name]) disabled.add(name);
    // Explicit opt-in works in lab/staging (synthetic) only; production
    // and a05 outside lab can never be enabled by env alone.
    if (name && value === "on" && FEATURES[name] && mode !== "production" &&
        !(name === "a05" && mode !== "lab")) disabled.delete(name);
  }
  if (mode !== "lab") disabled.add("a05");
  if (mode === "production") for (const f of PROTOTYPE) disabled.add(f);
  return {
    enabled: (feature) => !disabled.has(feature),
    opEnabled: (op) => {
      const feature = OP_FEATURE.get(op);
      return !feature || !disabled.has(feature);
    },
    snapshot: () => Object.fromEntries(
      Object.keys(FEATURES).map((f) => [f, !disabled.has(f)]),
    ),
  };
}
