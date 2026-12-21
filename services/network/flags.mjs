// Feature flags for B01-B07 prototypes. Default on for synthetic
// testing; disable per feature via ADDA_FLAGS="b01:off,b06:off".
// Production promotion requires each gate in docs/B08_VERIFICATION.md.
const FEATURES = {
  b01: ["presence_set", "typing_set", "typing_clear", "room_state"],
  b03: ["call_incoming", "call_invite", "call_accept", "call_decline", "call_cancel",
    "call_hangup", "call_state"],
  b05: ["availability_set", "availability_clear", "availability_friends"],
  b06: ["schedule", "schedule_reschedule", "schedule_cancel", "schedule_list"],
  b07: ["chat_pref_set", "chat_pref_list", "saved_set", "saved_list"],
  a07: ["attachment_reserve", "attachment_complete", "attachment_list",
    "attachment_remove", "push_register", "push_unregister"],
  // A05 MLS coordination: default OFF until CP02 gates pass.
  a05: ["mls_key_package_register", "mls_key_package_claim",
    "mls_group_create", "mls_commit", "mls_state",
    "mls_welcome_queue", "mls_welcome_claim"],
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

export function featureFlags(env = process.env.ADDA_FLAGS ?? "") {
  const disabled = new Set(DEFAULT_OFF);
  for (const part of env.split(",")) {
    const [name, value] = part.trim().split(":");
    if (name && value === "off" && FEATURES[name]) disabled.add(name);
    if (name && value === "on" && FEATURES[name]) disabled.delete(name);
  }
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
