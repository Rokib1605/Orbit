# P21–P24 — camera/gallery/file, FCM, WebRTC native (priority 6–8)

Base `975d47d0` as assigned. apps/mobile only, flags off, no fake claims.

## Actual code

- **P21 picker/camera/file** — `adda/attachment_picker` in
  `tool/android_native/AddaNativeChannels.kt`: system
  `ACTION_OPEN_DOCUMENT` picker (per-file grant, no broad storage
  permission) for photo/video/file/voice with the Dart manifest mime
  allowlists, plus `capturePhoto` via MediaStore `ACTION_IMAGE_CAPTURE`
  (no CAMERA permission needed for the intent). Picked bytes copy to
  app-private cache under the manifest caps (25/200/100/25 MiB),
  SHA-256 computed, manifest + localRef returned in the exact
  `PlatformChannelAttachmentPicker` shape; cancel → null
  (PickCancelled), oversize/unsupported → bounded error codes.
  `adda/temp_files`: create/delete/deleteAll in app-private cache,
  sanitized names only. Dart `MediaPickPolicy`
  (`lib/core/production_p21.dart`) mirrors caps/mimes fail-closed.
  Bytes stay on device — no upload/encryption claim.
- **P22 FCM/notifications** — `adda/notifications`: permission
  status/request (API 33+ `POST_NOTIFICATIONS`, permanently-denied
  detection), app-settings deep link, and content-free channels
  `adda_messages`/`adda_calls`/`adda_reminders` (private lockscreen
  visibility). `adda/push_token` fails closed with
  `provider_unconfigured`: no Firebase project or google-services
  config exists in this build, so no token is invented and no
  delivery is claimed. `FcmGate` lists the four evidence blockers.
  **For Muse 1:** Firebase project + google-services.json + backend
  dispatch + token lifecycle before delivery can be claimed.
- **P23 permissions** — `adda/camera_permission` /
  `adda/mic_permission`: real runtime state/request with
  permanently-denied detection, matching the existing Dart gateways.
  CAMERA + POST_NOTIFICATIONS injected by `tool/prepare.sh` with
  postconditions.
- **P24 WebRTC support** — `adda/audio_focus` (real AudioManager
  focus request/abandon), `adda/pip` (API 26+ PiP), `adda/call_audio`
  (earpiece/speaker/Bluetooth-SCO routing, MODE_IN_COMMUNICATION).
  No PeerConnection/media: `WebRtcGate` requires reviewed library +
  TURN short-lived credentials + device evidence; synthetic never
  qualifies; DTLS-SRTP is never labelled end-to-end.

`MainActivity.kt` forwards activity/permission results to the
channel registry.

## Limits

Kotlin compile/on-device behaviour unverified here (no Android
SDK/Java) — CI emulator is first compile proof. No encrypted
transfer, FCM delivery, WebRTC media/TURN, signed APK or two-phone
claim. Push only on signal after re-verifying head.
