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
  // B38-B IQ-06/F09 durable availability: no RPC ops (the b05
  // availability ops are unchanged); server.mjs passes
  // enabled("f09_durable_availability") && enabled("b05") into
  // sessions(), which then persists entry/tombstone/version in
  // orbit_availability (migration 033) instead of process
  // memory. Default OFF in every mode (incl. lab, NOT a
  // prototype feature); explicit opt-in works in lab, or in
  // staging only with the synthetic-data ack; production/
  // unknown forced OFF. Status stays server-readable plaintext
  // metadata; enabling promotes nothing (0/56).
  f09_durable_availability: [],
  // B39-B IQ-09/F20 mood appearance prefs (mood.mjs, migration
  // 034): user-chosen closed-enum mood, self/chat scope, own
  // rows only, never inferred, appearance only. Default OFF in
  // every mode (incl. lab, NOT a prototype feature); explicit
  // opt-in works in lab, or in staging only with the
  // synthetic-data ack; production/unknown forced OFF until
  // P01 + metadata-leakage review + owner promotion. Flag off
  // = mood ops unavailable, client-local appearance only.
  f20_mood: ["mood_set", "mood_list"],
  // B40-B IQ-09/F14 live reactions (delivery.mjs reactionSet,
  // migration 035): versioned closed-enum reactions as ordered
  // events, one active reaction per account per target, legacy
  // heart op unchanged. Default OFF in every mode (incl. lab,
  // NOT a prototype feature); explicit opt-in works in lab, or
  // in staging only with the synthetic-data ack; production/
  // unknown forced OFF until P01 + P02 (reaction choice inside
  // the MLS envelope) + owner promotion. Reaction choice is
  // server-readable plaintext metadata until then. Flag off =
  // reaction_set unavailable, heart/sync/history unchanged.
  f14_reactions: ["reaction_set"],
  // Phase 3 foundations (MB10): registered, default OFF.
  // Prerequisites (identity + CP02 encryption) must pass first.
  // B41-B IQ-09/F07 parallel chat (branches.mjs, migration
  // 036): branch threads anchored to a parent message, own
  // ordered log per branch. Default OFF in every mode incl.
  // lab, staging synthetic-ack opt-in only, production/unknown
  // forced OFF until P01 + P02 (per-branch MLS groups) +
  // owner promotion. Branch metadata and lab envelopes are
  // server-readable plaintext until then. Flag off = branch
  // ops unavailable, main log unchanged.
  // B62-B F03 Double Lock coordination (double-lock.mjs,
  // migration 085): mutual opt-in + unlock approvals only,
  // NO encryption/content gating until P01+P02+promotion.
  p3_double_lock: ["double_lock_opt_in", "double_lock_state",
    "double_lock_unlock", "double_lock_relock",
    "double_lock_revoke"],
  p3_parallel_chat: ["branch_create", "branch_list",
    "branch_close", "branch_send", "branch_sync",
    "branch_history"],
  // B53-B F06 Ghost (ghost.mjs, migration 057) reuses this
  // registered flag (F07/F11 parity): disappearing room
  // messages, sender named (NOT anonymous), envelope nulled
  // at expiry/revoke. Synthetic-only like the other p3_*.
  p3_ghost: ["ghost_send", "ghost_list", "ghost_revoke"],
  // B63-B F13 Message Layers coordination
  // (message-layers.mjs, migration 086): intended audience
  // + consent only, NO layer content/visibility until
  // CP02+P01+promotion. Same synthetic-only arm as p3_*.
  f13_message_layers: ["layer_create", "layer_list",
    "layer_state", "layer_consent", "layer_revoke",
    "layer_close"],
  // B63-B F24 Friendship Vault coordination
  // (friendship-vault.mjs, migration 086) reuses this
  // registered flag: recovery quorum policy + consent/
  // approvals only, NO item/key/recovery until CP02+audit.
  p3_vault: ["vault_propose", "vault_state", "vault_consent",
    "vault_recovery_approve", "vault_recovery_cancel",
    "vault_revoke"],
  // B48-B F11 Message Time Travel (delivery.historyJump,
  // migration 047 index-only, no new table): date/seq resolver
  // over existing history, reusing this registered flag per
  // contract. Synthetic-only like the other p3_* flags:
  // default OFF in every mode incl. lab, staging synthetic-ack
  // opt-in only, production/unknown forced OFF until CP14-15/
  // P02 + P03 + owner promotion. history_jump ALSO inherits
  // the core content gate (opEnabled below): p3_memory on with
  // core off never widens history access. Envelopes are lab
  // plaintext-labelled until P02, exactly as history serves
  // them. Flag off = history_jump unavailable, history/sync
  // unchanged.
  // B49-B F15 Friendship Wrapped (wrapped.mjs, migration
  // 049) reuses this flag: per-source consent rows only,
  // generation on-device, server never aggregates or reads
  // envelope content. Wrapped consent ops are metadata and do
  // NOT inherit the core gate (only history_jump does).
  p3_memory: ["history_jump", "wrapped_consent_set",
    "wrapped_consent_get", "wrapped_consented_friends"],
  // B42-B F31 Fair Meet (fairmeet.mjs, migration 038):
  // candidate place labels + self-reported travel minutes,
  // worst-journey-first honest ranking, no GPS/coordinates,
  // no winner/score. Same synthetic-only arm as the other
  // p3_* flags: default OFF in every mode incl. lab, staging
  // synthetic-ack opt-in only, production/unknown forced OFF
  // until P01 + P06 (F21/F26 promotion) + owner promotion.
  // Labels/minutes are server-readable plaintext until then.
  // Flag off = fairmeet ops unavailable, meetups unchanged.
  p3_fair_meet: ["fairmeet_create", "fairmeet_list",
    "fairmeet_report", "fairmeet_get", "fairmeet_cancel"],
  // B43-B F44 Date Keeper (datekeeper.mjs, migration 039):
  // owner-owned dates, per-date opt-in visibility, year hidden
  // from viewers, viewer reminder opt-in separate from
  // visibility. Synthetic-only like f20_mood/f14_reactions:
  // default OFF in every mode incl. lab, staging synthetic-ack
  // opt-in only, production/unknown forced OFF until P01 + P06
  // + owner promotion. Dates are server-readable plaintext
  // metadata until then. Flag off = date ops unavailable.
  f44_date_keeper: ["date_set", "date_list", "date_delete",
    "date_remind_set", "date_timezone_set"],
  // B44-B F30 Since You Left (since-left.mjs, migration 040):
  // confirmed-changes-only, metadata-only digest (meetup/poll/
  // member transitions; no titles, questions or snippets).
  // Synthetic-only like f44_date_keeper: default OFF in every
  // mode incl. lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF until P03 + P06 + owner
  // promotion. Change log is server-readable plaintext
  // metadata until then. Flag off = digest ops unavailable
  // and source ops write no change log.
  f30_since_left: ["digest_get", "digest_ack"],
  // B45-B F32 Claim & Cover (claim-cover.mjs, migration 041):
  // responsibility handover inside a group (meetup host duties
  // or a named plan task), counterparty acceptance required,
  // never account/device/session takeover. Synthetic-only like
  // f30_since_left: default OFF in every mode incl. lab,
  // staging synthetic-ack opt-in only, production/unknown
  // forced OFF until P03 + P06 + owner promotion. Task labels
  // are server-readable plaintext metadata until then. Flag
  // off = cover ops unavailable and no meetup cancel right.
  f32_claim_cover: ["cover_offer", "cover_claim", "cover_accept",
    "cover_decline", "cover_end", "cover_list"],
  // B46-B F10 Friendship Universe (universe.mjs, migration
  // 042): per-source consent (node/availability/meetup),
  // default none, server-filtered view, viewer-local appearance
  // overrides. Synthetic-only like f32_claim_cover: default OFF
  // in every mode incl. lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF until P01 + P03 + P06 +
  // owner promotion. Consent metadata is server-readable
  // plaintext until then. Flag off = universe ops unavailable.
  f10_universe: ["universe_consent_set", "universe_consent_list",
    "universe_view", "universe_appearance_set",
    "universe_appearance_list"],
  // B46-B F36 Home Circle (home-circle.mjs, migration 043):
  // voluntary invite+accept circle, explicit-tap check-ins,
  // no location/streaks/scores, missed check-in never implies
  // emergency. Synthetic-only like f10_universe: default OFF
  // in every mode incl. lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF until P01 + P06 + #12
  // safety-wording + owner promotion. Labels/status plaintext
  // metadata until then. Flag off = circle ops unavailable.
  f36_home_circle: ["circle_create", "circle_invite",
    "circle_respond", "circle_leave", "circle_pause",
    "circle_checkin", "circle_list", "circle_view",
    "circle_remind_set", "circle_delete"],
  // B47-B F51 Sky Clock (sky-clock.mjs, migration 044):
  // coarse division-level zone label + manual override offset
  // preference sync; sunset computed on the client, no GPS/
  // coordinates in any shape, manual override always wins.
  // Synthetic-only like f36_home_circle: default OFF in every
  // mode incl. lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF until P01 + P06 + owner
  // promotion. Zone/offset plaintext metadata until then.
  // Flag off = sky ops unavailable.
  f51_sky_clock: ["sky_pref_set", "sky_pref_get"],
  // B47-B F47 Focus Orbit (focus-orbit.mjs, migration 045):
  // own-account server-timed focus session, daily limits
  // server-counted per Asia/Dhaka day, no label, no
  // friend-visible state; quietCheck composition wired only
  // under the exact-true sessions option. Synthetic-only like
  // f51_sky_clock: default OFF in every mode incl. lab,
  // staging synthetic-ack opt-in only, production/unknown
  // forced OFF until P01 + P06 + owner promotion. Session
  // metadata plaintext until then. Flag off = focus ops
  // unavailable and dispatch ignores focus.
  f47_focus_orbit: ["focus_start", "focus_end", "focus_state"],
  // B48-B F55 Pulse (pulse.mjs, migration 046): opt-in
  // once-per-Asia/Dhaka-day self-declared tap, closed kind
  // enum, no free text/score/streak/count-of-who-didn't, no
  // mood/health inference. Synthetic-only like
  // f47_focus_orbit: default OFF in every mode incl. lab,
  // staging synthetic-ack opt-in only, production/unknown
  // forced OFF until P01 + P03 + P06 + owner promotion.
  // Who/when/kind plaintext metadata until then. Flag off =
  // pulse ops unavailable.
  f55_pulse: ["pulse_opt_in_set", "pulse_send", "pulse_today"],
  // B49-B F46 Daily Echo (echo.mjs, migration 048): one
  // prompt per Asia/Dhaka day per group room, others' answers
  // unlock only after own submission, no participation counts.
  // Synthetic-only like f55_pulse: default OFF in every mode
  // incl. lab, staging synthetic-ack opt-in only, production/
  // unknown forced OFF until P01 + P02 (MLS ciphertext
  // answers, P02 hard gate) + P03/P04 + owner promotion.
  // Answer text is server-readable plaintext in lab only.
  // Flag off = echo ops unavailable.
  f46_daily_echo: ["echo_today", "echo_submit", "echo_answers",
    "echo_delete"],
  // B50-B F01 Live Thoughts (live-thoughts.mjs, migration
  // 050): mutual-opt-in direct-room live drafts, consent rows
  // only in DB, draft text process-memory only (no-persist),
  // 10 min consent, 30 s draft expiry, revoke instant.
  // Synthetic-only like f46_daily_echo: default OFF in every
  // mode incl. lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF until P01 + P02 (MLS
  // ephemeral frames, hard gate) + no-persist audit + owner
  // promotion. Lab drafts server-readable plaintext in memory.
  // Flag off = thoughts ops unavailable, typing unchanged.
  f01_live_thoughts: ["thoughts_opt_in", "thoughts_state",
    "thoughts_update", "thoughts_revoke"],
  // B51-B F12 Blind Typing (blind-typing.mjs, migration
  // 051): mutual-opt-in direct-room blind rounds, commit
  // escrow, atomic reveal as normal messages or neither,
  // revoke/timeout discards both, typing suppressed
  // in-round. Synthetic-only like f01_live_thoughts:
  // default OFF in every mode incl. lab, staging
  // synthetic-ack opt-in only, production/unknown forced
  // OFF until P01 + P02 (MLS commit/reveal, hard gate) +
  // threat model + owner promotion. Lab escrow envelopes
  // server-readable base64 plaintext, not blind to server.
  // Flag off = blind ops unavailable, typing unchanged
  // (live rounds from a flag-on period stay suppressed).
  f12_blind_typing: ["blind_open", "blind_state",
    "blind_commit", "blind_revoke"],
  // B51-B F19 Interactive Messages (delivery.mjs
  // interactiveSend/interactiveRespond, migration 052):
  // versioned payload inside the opaque envelope, server
  // never parses it, one result per account per target.
  // Synthetic-only like f12_blind_typing: default OFF in
  // every mode incl. lab, staging synthetic-ack opt-in
  // only, production/unknown forced OFF until P01 + P02
  // (payload inside MLS envelope) + schema freeze/fuzz +
  // owner promotion. Lab envelopes server-readable base64
  // plaintext. Flag gates sending/responding only:
  // sync/history still serve interactive events flag-off
  // so rollback never blanks history (client fallback).
  f19_interactive: ["interactive_send",
    "interactive_respond"],
  // B52-B F02 Invisible Call (invisible-call.mjs,
  // migration 053): durable own pref; invisible + in a
  // live call hides online/typing presence from other
  // room members (presence.mjs, regardless of flag once
  // opted in), joinMuted default true. Never hides caller
  // identity from the callee. Synthetic-only like
  // f19_interactive: default OFF in every mode incl. lab,
  // staging synthetic-ack opt-in only, production/unknown
  // forced OFF until P01 + P05 (call media) + owner
  // promotion. Pref plaintext metadata until then.
  f02_invisible_call: ["invisible_call_set",
    "invisible_call_get"],
  // B52-B F08 Teleport (teleport.mjs, migration 054):
  // one-time hashed-token device handover for a live
  // call, 60 s expiry, claim moves the device binding
  // and clears the signal queue. Synthetic-only like
  // f02_invisible_call. Handover metadata plaintext
  // until P01 + P05. Flag off = teleport ops unavailable,
  // calls unchanged.
  f08_teleport: ["teleport_offer", "teleport_pending",
    "teleport_claim", "teleport_cancel"],
  // B53-B F16 Digital Touch (digital-touch.mjs, migration
  // 055): mutual-opt-in friend touch signals, 5-min inbox.
  // Synthetic-only like f08_teleport: default OFF in every
  // mode incl. lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF until P01 + P02 + owner
  // promotion. Metadata plaintext until then.
  f16_digital_touch: ["touch_opt_in_set", "touch_send",
    "touch_inbox", "touch_ack"],
  // B53-B F17 Parallel Watching (parallel-watch.mjs,
  // migration 056): host-controlled synchronized playback
  // state over an opaque mediaRef; no media/streaming/DRM
  // claim. Synthetic-only like f16_digital_touch.
  f17_parallel_watching: ["watch_start", "watch_join",
    "watch_control", "watch_state", "watch_leave"],
  // B53-B F18 Secret Mutual Wishes (mutual-wishes.mjs,
  // migration 058): catalogue wish revealed only on mutual
  // same-kind match, 7-day anti-probing lock/cooldown,
  // mismatch indistinguishable from absence. Server stores
  // plaintext (not secret from server). Synthetic-only
  // like f16_digital_touch.
  f18_mutual_wishes: ["wish_set", "wish_state",
    "wish_clear"],
  // B54-B F05 Memory Engine (memory-engine.mjs, migration
  // 059, pri31) + F23 Memory Search (memory-search.mjs,
  // 060, pri32) + F25 Live Translation (live-
  // translation.mjs, 061, pri33) + F22 Message
  // Teleportation (message-teleport.mjs, 062, pri34):
  // opt-in curated memories, keyword (NOT AI) search,
  // owner-glossary (NO MT) lookup, own-device draft
  // handover. Synthetic-only like f18_mutual_wishes:
  // default OFF every mode incl. lab, staging synthetic-
  // ack opt-in only, production/unknown forced OFF until
  // P01 + P02 + owner AI/MT/pairing decisions. All text/
  // envelopes server-readable plaintext until then.
  f05_memory_engine: ["memory_opt_in_set", "memory_add",
    "memory_list", "memory_delete"],
  f23_memory_search: ["memory_search",
    "memory_search_save", "memory_search_list",
    "memory_search_delete"],
  f25_live_translation: ["glossary_set", "glossary_list",
    "glossary_delete", "translate_lookup"],
  f22_message_teleport: ["draft_offer", "draft_list",
    "draft_claim", "draft_cancel"],
  // B55-B F28 Adda Switch (adda-switch.mjs, migration
  // 063, pri36) + F35 Who Said It? (who-said-it.mjs,
  // 064, pri37) + F33 Inside Joke Dictionary (inside-
  // joke.mjs, 065, pri38) + F34 Pass the Mic (pass-the-
  // mic.mjs, 066, pri39): private-threshold switch,
  // consent-submitted quotes with session-only results
  // (server never reads message history), consent-to-add
  // dictionary with withdrawal-removes-everywhere, turn-
  // order text mic (no audio/recording). Synthetic-only
  // like f22_message_teleport: default OFF every mode
  // incl. lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF until P01 + P02 (+P05
  // for F34). All text server-readable plaintext.
  f28_adda_switch: ["switch_propose", "switch_state",
    "switch_vote", "switch_unvote", "switch_cancel"],
  f35_who_said_it: ["said_open", "said_join",
    "said_submit", "said_start", "said_state",
    "said_guess", "said_reveal", "said_next",
    "said_leave", "said_end"],
  f33_inside_joke: ["joke_propose", "joke_consent",
    "joke_list", "joke_withdraw"],
  f34_pass_the_mic: ["mic_open", "mic_join", "mic_start",
    "mic_state", "mic_pass", "mic_leave", "mic_end"],
  // B56-B F27 Same Minute (same-minute.mjs, 067, pri40)
  // + F29 Sound Tables (sound-tables.mjs, 068, pri41):
  // four concurrent consented text-token clips in one
  // 60 s sync window; isolated text-note tables with
  // clean join/move/leave. No media/audio/recording.
  // Synthetic-only like f34_pass_the_mic: default OFF
  // every mode incl. lab, staging synthetic-ack opt-in
  // only, production/unknown forced OFF until
  // P01 + P02 + P05. All text plaintext.
  f27_same_minute: ["minute_open", "minute_join",
    "minute_clip", "minute_start", "minute_state",
    "minute_withdraw", "minute_leave", "minute_end"],
  f29_sound_tables: ["table_open", "table_list",
    "table_join", "table_state", "table_note",
    "table_leave", "table_close"],
  // B57-B F56 Bluff Meter (bluff-meter.mjs, 069, pri42)
  // + F40 Time Shield (time-shield.mjs, 070, pri43):
  // group-vote game only (no lie inference/biometrics/
  // face scanning; private votes, counts at reveal);
  // spoiler body held until unlock timestamp (no
  // preview leak). Synthetic-only like f29_sound_tables:
  // default OFF every mode incl. lab, staging
  // synthetic-ack opt-in only, production/unknown
  // forced OFF until P01 + P02 (+P04 for F40). All text
  // plaintext.
  f56_bluff_meter: ["bluff_open", "bluff_join",
    "bluff_vote", "bluff_state", "bluff_reveal",
    "bluff_leave", "bluff_end"],
  f40_time_shield: ["shield_post", "shield_list",
    "shield_state", "shield_release", "shield_withdraw"],
  // B58-B F37 Multiverse (071, pri44) + F41 Fusion
  // (072, pri45, SIMULATED-labelled) + F48 Group Shot
  // (073, pri46, consent ledger, refs only) + F42
  // Nearby Mesh (074, pri47, synthetic relay,
  // unsupported modes disabled) + F38 Mystery (075,
  // pri48, pseudonymous vs peers). Synthetic-only
  // like f40_time_shield: default OFF every mode incl.
  // lab, staging synthetic-ack opt-in only,
  // production/unknown forced OFF. All text plaintext.
  f37_multiverse: ["verse_open", "verse_join",
    "verse_scene", "verse_ack", "verse_state",
    "verse_leave", "verse_end"],
  f41_fusion: ["fusion_open", "fusion_join",
    "fusion_sample", "fusion_state", "fusion_leave",
    "fusion_end"],
  f48_group_shot: ["shot_open", "shot_join",
    "shot_offer", "shot_consent", "shot_state",
    "shot_withdraw", "shot_leave", "shot_end"],
  f42_nearby_mesh: ["mesh_optin", "mesh_optout",
    "mesh_post", "mesh_claim", "mesh_deliver",
    "mesh_inbox", "mesh_ack", "mesh_state",
    "mesh_withdraw"],
  f38_mystery_mode: ["mystery_open", "mystery_join",
    "mystery_post", "mystery_state", "mystery_leave",
    "mystery_end"],
  // B59-B F43 Surprise Room (076, pri49, hidden
  // membership + consent + reveal) + F39 Favour Loop
  // (077, pri50, cycle detection, no score/money) +
  // F45 Split and Settle (078, pri51, integer minor
  // units, no money movement) + F50 Promise Pact
  // (079, pri52, budget-conflict, aggregate counts) +
  // F53 Fair Draw (080, pri53, commit-reveal
  // transcript, pre-reveal reroll only) + F54 Borrow
  // Board (081, pri54, lend/return, opt-in reminders,
  // nothing dispatched) + F49 Moment Pool (082,
  // pri55, consent + upload window, refs only).
  // Synthetic-only like f38_mystery_mode: default OFF
  // every mode incl. lab, staging synthetic-ack opt-in
  // only, production/unknown forced OFF. Plaintext.
  f43_surprise_room: ["surprise_open", "surprise_invite",
    "surprise_respond", "surprise_state",
    "surprise_reveal", "surprise_leave", "surprise_end"],
  f39_favour_loop: ["favour_offer", "favour_claim",
    "favour_done", "favour_cancel", "favour_state"],
  f45_split_settle: ["split_open", "split_share",
    "split_dispute", "split_edit", "split_state",
    "split_settle", "split_cancel"],
  f50_promise_pact: ["pact_open", "pact_join",
    "pact_checkin", "pact_state", "pact_leave",
    "pact_end"],
  f53_fair_draw: ["draw_open", "draw_join",
    "draw_reroll", "draw_reveal", "draw_state",
    "draw_leave", "draw_end"],
  f54_borrow_board: ["borrow_post", "borrow_claim",
    "borrow_return", "borrow_confirm",
    "borrow_withdraw", "borrow_state"],
  f49_moment_pool: ["pool_open", "pool_join",
    "pool_consent", "pool_submit", "pool_state",
    "pool_withdraw", "pool_leave", "pool_end"],
  // B60-B X01/X02 gate evaluation (083): invariant
  // checks over constituent features, verdict can never
  // be promotion-ready. Synthetic-only like f49.
  x01_gate: ["x01_evaluate", "x01_state"],
  x02_gate: ["x02_evaluate", "x02_state"],
  // B61-B X03-X05 + G01-G03 gate evaluation (084):
  // same synthetic-only, never-promotion-ready pattern.
  x03_gate: ["x03_evaluate", "x03_state"],
  x04_gate: ["x04_evaluate", "x04_state"],
  x05_gate: ["x05_evaluate", "x05_state"],
  g01_gate: ["g01_evaluate", "g01_state"],
  g02_gate: ["g02_evaluate", "g02_state"],
  g03_gate: ["g03_evaluate", "g03_state"],
  // B37-C adapter slices (mls-adapter/media-grants/push-vault/
  // webrtc-signaling): B40-C wires b37_webrtc_hardening into call_signal validation (exact-true, private host/raddr refused); B41-C wires b37_push_vault into push_register (durable sealed vault, migration 037, exact-true + injected key; flag on without a key fails register closed, no dispatch wired); B42-C wires b37_media_grants to the durable attachment manifest (manifest-bound media authorizer + byte-verified attachment_complete + byte deletion on remove, exact-true + injected object store, no migration; flag on without a store fails complete closed, no byte RPC op); B43-C wires TURN credential minting behind call-party authorization as call_ice_servers under b37_webrtc_hardening (exact-true + injected coturn urls/secret, lab/staging only, accepted-call parties only, per-call mint cap; flag on without config mints nothing, no migration); B44-C wires b37_push_dispatch provider dispatch into the worker tick (validated reminders + notification retries + content-free wake-up facade, exact-true + injected provider, lab/staging only; flag on without a provider sends nothing and never synthetic-settles, no migration); integrator constructs each
  // module ONLY when enabled("b37_*") === true and passes that exact
  // boolean as the module's `enabled`. Default OFF in every mode
  // (incl. lab, NOT prototype features); explicit opt-in works in
  // lab, or in staging only with the synthetic-data ack; production/
  // unknown forced OFF until a reviewed MLS library, object-store
  // provider, FCM credentials + KMS key custody, and TURN deployment
  // gates pass. Enabling a flag alone wires nothing (0/56 promoted).
  b37_mls_adapter: [], b37_media_grants: [], b37_push_vault: [],
  b37_webrtc_hardening: ["call_ice_servers"],
  // B44-C push dispatch wiring: no RPC ops; server.mjs passes
  // enabled("b37_push_dispatch") && enabled("a07") into
  // sessions() as pushDispatch {enabled, mode, provider} with
  // provider null (no FCM/APNs credentials exist in the
  // entrypoint: owner gate), so enabling alone sends nothing
  // and never settles a reminder via the synthetic provider.
  // With an integrator-injected provider (lab/staging only)
  // the worker tick dispatches validated reminders and
  // notification retries through it and sessions exposes a
  // content-free message/call wake-up facade. Same
  // synthetic-only arm as the other b37_* flags.
  b37_push_dispatch: [],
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
  // B36-C BF5: bound before split (BE5 trusted-proxy rule).
  // Legitimate values name at most the known features; an
  // unbounded string was split/trimmed in full at startup.
  if (typeof env !== "string" || env.length > 4096)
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
    "f09_durable_availability", "f20_mood", "f14_reactions",
    "f44_date_keeper", "f30_since_left", "f32_claim_cover",
    "f10_universe", "f36_home_circle", "f51_sky_clock",
    "f47_focus_orbit", "f55_pulse", "f46_daily_echo",
    "f01_live_thoughts", "f12_blind_typing",
    "f19_interactive", "f02_invisible_call",
    "f08_teleport", "f16_digital_touch",
    "f17_parallel_watching", "f18_mutual_wishes",
    "f05_memory_engine", "f23_memory_search",
    "f25_live_translation", "f22_message_teleport",
    "f28_adda_switch", "f35_who_said_it",
    "f33_inside_joke", "f34_pass_the_mic",
    "f27_same_minute", "f29_sound_tables",
    "f56_bluff_meter", "f40_time_shield",
    "f37_multiverse", "f41_fusion", "f48_group_shot",
    "f42_nearby_mesh", "f38_mystery_mode",
    "f43_surprise_room", "f39_favour_loop",
    "f45_split_settle", "f50_promise_pact",
    "f53_fair_draw", "f54_borrow_board",
    "f49_moment_pool", "x01_gate", "x02_gate",
    "x03_gate", "x04_gate", "x05_gate",
    "g01_gate", "g02_gate", "g03_gate",
    "p3_double_lock", "p3_parallel_chat",
    "p3_ghost", "p3_vault", "p3_memory", "p3_fair_meet",
    "f13_message_layers",
    "b37_mls_adapter", "b37_media_grants", "b37_push_vault",
    "b37_webrtc_hardening", "b37_push_dispatch"]);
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
        "f26_reminders", "f09_durable_availability", "f20_mood",
        "f14_reactions", "f44_date_keeper", "f30_since_left",
        "f32_claim_cover", "f10_universe", "f36_home_circle", "f51_sky_clock",
        "f47_focus_orbit", "f55_pulse", "f46_daily_echo",
        "f01_live_thoughts", "f12_blind_typing",
        "f19_interactive", "f02_invisible_call",
        "f08_teleport", "f16_digital_touch",
        "f17_parallel_watching", "f18_mutual_wishes",
        "f05_memory_engine", "f23_memory_search",
        "f25_live_translation", "f22_message_teleport",
        "f28_adda_switch", "f35_who_said_it",
        "f33_inside_joke", "f34_pass_the_mic",
        "f27_same_minute", "f29_sound_tables",
        "f56_bluff_meter", "f40_time_shield",
        "f37_multiverse", "f41_fusion",
        "f48_group_shot", "f42_nearby_mesh",
        "f38_mystery_mode", "f43_surprise_room",
        "f39_favour_loop", "f45_split_settle",
        "f50_promise_pact", "f53_fair_draw",
        "f54_borrow_board", "f49_moment_pool",
        "x01_gate", "x02_gate", "x03_gate", "x04_gate",
        "x05_gate", "g01_gate", "g02_gate", "g03_gate"])
      disabled.add(f);
    // REV-20 adversarial: p3_* foundations same synthetic-only arm.
    for (const f of ["p3_double_lock", "p3_parallel_chat",
        "p3_ghost", "p3_vault", "p3_memory", "p3_fair_meet",
        "f13_message_layers",
        "b37_mls_adapter", "b37_media_grants", "b37_push_vault",
        "b37_webrtc_hardening", "b37_push_dispatch"])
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
      // B48-B F11: history_jump returns history envelopes, so
      // it needs BOTH the core gate and p3_memory; either off
      // is unavailable (never a core-off backdoor).
      if (op === "history_jump")
        return coreEnabled && !disabled.has("p3_memory");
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
