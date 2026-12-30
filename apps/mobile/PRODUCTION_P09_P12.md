# P09–P12 Android production prep (base 65104b59, flags off)

Pure fail-closed logic in `lib/core/production_p09.dart`; no sign-in,
native, media or push claim:
- P09 OIDC callback/App-Link validation (https, host/path, state, code bounds, error/extra-param/fragment rejection).
- P10 session persistence policy (Keystore-backed only, biometric lock bounds, refresh cap 5).
- P11 content-free notification channel plan (messages/calls/reminders, no preview).
- P12 media permission recovery state machine EN/BN.

Gated unchanged: real IdP/browser flow, native Keystore/biometric,
reviewed MLS, media bytes, FCM dispatch, WebRTC/TURN, two-phone.
