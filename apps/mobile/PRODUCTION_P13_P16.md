# P13–P16 Android production batch (base d9c88dea, flags off)

Pure fail-closed logic in `lib/core/production_p13.dart`; no device
approval, delivery, media transfer or call-media claim:
- P13 device-approval decision (trusted non-revoked approver only,
  no self-approval, 10-minute window, exact thumbprint match).
- P14 offline outbox ordering/recovery (dedupe by clientId, stable
  per-room order, stale-sending recovery, capped backoff; queued is
  never labelled delivered).
- P15 attachment transfer state machine (25 MiB cap, monotonic
  offset, pause/resume/cancel, done only after digest verification).
- P16 call-session policy (mic/camera off by default + consent,
  connected unreachable without media evidence, Bluetooth route
  gated, capped reconnect; signalling-only label EN/BN).

Gated unchanged: real IdP/browser flow, native Keystore/biometric,
reviewed MLS, media bytes/object store, FCM dispatch, WebRTC/TURN
call media, signed APK, two-phone acceptance. Push only on signal
after re-verifying head is still d9c88dea; stop if moved.
