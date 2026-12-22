# MA09 Integration — Voice/Video Calls (B03/B04)

Status: call experience + state machine complete on synthetic
signalling. **No media transport exists in this build.** Calling
must not be described as functional until every item below lands
and physical-device tests pass.

## What exists (Android, apps/mobile)

- `lib/m04/calls.dart`: `CallController` state machine
  (idle/outgoing/incoming/connecting/connected/reconnecting/
  ended/failed; declined/busy/timeout/no-answer/cancelled/
  missed/glare/remote-ended reasons), 45s ring timeout, glare
  (outgoing wins) + duplicate-invite dedupe, reconnect backoff
  (2/4/8/16/32s, 5 attempts), group roster (max 8, speaking/
  mute/organizer), call history.
- Consent: camera off by default; enabling requires explicit
  per-call consent AND camera permission; answering video
  without consent answers audio-only; permission denial and
  poor synthetic quality fall back to audio-only with labels.
- Boundaries: `CallSignallingTransport` (mirrors network_dart
  `call_invite/call_accept/call_decline/call_hangup/call_state`,
  ICE placeholder), `CallMediaTransport` (fake synthetic +
  `UnavailableCallMediaTransport` failing honestly),
  `CameraPermissionGateway` (`adda/camera_permission`),
  `AudioFocusGateway` (`adda/audio_focus`), mic via MA08
  `adda/mic_permission`.
- Existing `lib/call_screen.dart` Network Lab signalling screens
  preserved unchanged.

## Required before real calls

1. **Reviewed WebRTC dependency decision** (ChatGPT/owner):
   plugin choice, licence, Android minSdk/NDK impact, APK size,
   maintenance. No unreviewed plugin was added in MA09.
2. **Muse 1 signalling contract**: SDP offer/answer + ICE
   candidate relay ops (authenticated, rate-limited, call-scoped,
   expiring), group-call roster/mute/speaking events, busy/
   glare server rules, call push wakeup (content-free).
3. **STUN/TURN**: TURN service with short-lived relay
   credentials; strict-NAT behaviour documented; no credentials
   baked into the app.
4. **Native shell**: `RECORD_AUDIO`/`CAMERA` manifest entries,
   foreground-service/call notification (Android 14+ types),
   audio focus + routing (earpiece/speaker/Bluetooth/wired),
   proximity sensor, PiP mode, Telecom/ConnectionService
   decision.
5. **Encryption**: media encryption story (DTLS-SRTP baseline;
   E2EE insertable-streams decision) — no E2EE claim until
   reviewed and shipped. UI currently states encryption is not
   active.
6. **Physical-device test matrix**: two real phones, Wi-Fi/
   mobile/strict NAT, weak network + network switch mid-call,
   GSM interruption, Bluetooth route, permission denial paths,
   camera switch, background/lock screen, battery/thermal,
   group of 4+.

## Notes

- Synthetic stats drive the quality indicator; real
  `getStats()` wiring replaces `CallStats` behind the same UI.
- Add-participant and keypad are labelled prototypes.
- Call history is device-local in this build.
