# MA11 — Phase 3 prototypes: integration requirements

Roadmap source: `ADDA_DEVELOPMENT_PLAN.md`, "Phase 3 — Adda's unique
features". It gives a one-line intended experience and original gate
per feature, not detailed requirements. The Android prototypes in
`lib/m04/phase3.dart` are conservative local/synthetic
interpretations. **All `Phase3Flags` default OFF**; the hub entry
appears only in dev/preview builds with
`--dart-define=ADDA_PHASE3_PREVIEW=true`. Every screen is labelled
Prototype with backend status. Nothing here is in the release path,
and no privacy, encryption, live-media, or translation-accuracy
claim is made.

| Feature | Roadmap line / gate | Prototype built | Backend / native required before promotion |
|---|---|---|---|
| Double Lock | Mutually protected conversations with explicit opt-in · CP07–08 | Second PIN gate for a chat, mutual opt-in record, wrong-attempt lockout, biometric step required (never faked) | Mutual opt-in protocol + revocation, Keystore-backed PIN verifier, real BiometricPrompt channel, server must not learn PIN; threat model (local gate ≠ encryption) reviewed |
| Parallel Chat | Multiple conversation threads within a chat · CP07–08 | Topic lanes, per-lane unread, switch, merge-back to Main | Lane ids in message envelope + `sync_all`, per-lane cursors/unread, merge ordering/conflict rules, notifications per lane |
| Sound Tables | Shared social audio experiences · G02 | Host-controlled queue, play/pause/skip, sync-state label | Licensed audio catalogue/streaming, shared playback sync protocol, host transfer, moderation/reporting |
| Parallel Watching | Watch content together with synchronized playback · CP09–11 | Host play/pause + position sync state, watch chat placeholder | Licensed video source/DRM decision, playback sync + drift correction, content rights, chat moderation |
| Ghost Messages | Conditional and disappearing messages with defined expiry · CP12–13 | TTL picker, countdown, expired tombstone, honest limits copy | Server expiry enforcement, multi-device deletion propagation, backup exclusion, screenshot policy decision (cannot be prevented technically) |
| Friendship Memory Engine | Find shared memories and meaningful moments with consent · CP14–15 | Opt-in, on-this-day + milestones, rule-based only, sharing toggle | Consent model both sides, history access scope, retention/deletion, no-AI vs AI decision with privacy review |
| Live Translation | Bangla and multilingual conversations · CP14–15 | Bangla↔English dictionary prototype, original always visible, inaccuracy label | Reviewed translation provider or on-device model, privacy (text leaving device), quality evaluation for Bangla dialects, offline behaviour |
| Friendship Vault | Protected shared memories and reviewed recovery · CP16–17 | Shared collection, add, both-consent removal | Encrypted storage (CP02 first), reviewed recovery flow, both-consent removal protocol, export/deletion rights |
| Bluff Meter | Interactive social game with reveal and voting tests · X03 | Statement, truth/bluff vote, reveal, scoring | Room game state sync, anti-cheat/rate limits, moderation; entertainment only — never deception detection |
| Fair Meet | Group planning and meetup coordination · G01 | Fairness ranking (spread-penalised) with explanation, prefill into MA06 meetup creation | Real travel-time source + location privacy (coarse/opt-in), availability integration, fairness policy owner approval |

## Promotion rules (all features)

1. Feature stays behind its flag until backend + consent/privacy
   behaviour + rollback/disable path exist (roadmap requirement).
2. No prototype copy may be reused as a product claim; each feature
   needs its own honesty review at promotion.
3. Double Lock, Ghost Messages, Vault and Memory Engine additionally
   wait for the CP02 reviewed-encryption gate before touching real
   conversations.
4. Sound Tables / Parallel Watching need content-licensing decisions
   by the owner before any real media integration.
