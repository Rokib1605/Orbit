# MA08 Integration — Voice Messages (B02)

Android side is complete behind injectable interfaces in
`lib/m04/voice.dart`. No microphone is opened, no audio is
captured or played, and no bytes move in this build: the
default recorder/player/permission implementations are
labelled synthetic fakes, transfers reuse the MA05 synthetic
attachment queue, and platform-channel implementations fail
honestly. This file is the contract for making it real.

## Native recorder (`adda/voice_recorder`)

- `start({format, bitrateKbps})` — primary spec Opus in Ogg,
  32 kbps mono, 16–24 kHz; fallback AAC-LC in M4A, 64 kbps.
  Record into app-private cache (`cacheDir/voice/`), never
  shared storage. Return/emit amplitude (0..1, ~10 Hz) on an
  event channel for the live waveform.
- `pause` / `resume` — MediaRecorder pause (API 24+) or
  AudioRecord + encoder pause; paused time must not count
  toward duration (controller already enforces this).
- `stop` → `{durationMs, sizeBytes, tempRef, waveform[36]}`
  where waveform is peak-downsampled amplitudes (the Dart
  `downsampleAmplitudes` is the reference algorithm).
- `cancel` — stop and delete the temp file.
- Audio focus: request transient focus on record/play;
  on focus loss / incoming call / backgrounding, call the
  Dart `interrupt(reason)` path (recover ≥1 s to preview,
  discard shorter, always clean temp on discard).
- Max duration 5:00 and min 1 s are enforced in Dart;
  native side must also hard-stop at 5:00.
- Low storage: check `StatFs` free bytes before start
  (Dart gate is 8 MiB via `StorageSpaceCheck`).

## Microphone permission (`adda/mic_permission`)

- `state` / `request` → `granted | denied |
  permanentlyDenied | unknown`. Request only on deliberate
  record action, with the Dart rationale copy shown first.
  `RECORD_AUDIO` manifest permission; no background mic.

## Native player

- MediaPlayer/ExoPlayer behind `VoicePlayerController` API:
  single active clip, seek, 1x/1.5x/2x speed, completion →
  played state. Audio focus + ducking for other apps.
- Earpiece/speaker routing: proximity sensor switches to
  earpiece when held to ear (labelled in UI today); manual
  route toggle must remain. Respect silent/vibrate policy
  for playback start feedback.

## Temp-file custody

- Recordings/downloads live in app-private cache with
  opaque refs (`TempFileStore`, MA05). Delete on cancel,
  delete, send-failure discard, logout and revocation
  (`VoiceRecorderController.wipe`, queue `wipe`). Never
  expose via FileProvider until explicit user share.

## Backend / Muse 1 media contract

- Voice notes are `AttachmentKind.voice` manifests
  (`audio/ogg` primary, duration required, ≤25 MB) over the
  A07 attachment ops: reserve → resumable chunk upload
  (64 KiB chunks per network_dart `VoiceNoteSession`) →
  complete → message event referencing blob + waveform +
  duration. Stable clientId dedupe end-to-end (already in
  the queue).
- Encrypted media via the reviewed library (CP02/A05)
  before any real voice content leaves the device; until
  then synthetic fixtures only and UI must keep the
  "Synthetic transfer — not uploaded" label.
- Server: stale-roster rejection on complete, expiry/quota
  for unclaimed blobs, download authorization per room
  membership, rate limits on reserve/complete.
- Played receipts: if product wants them, they must follow
  the MA07 read-receipt privacy rules (private progress vs
  public receipts); do not publish played state by default.

## Physical-device verification still required

Real mic capture quality/levels on inexpensive phones,
permission denial paths, interruption by call/alarm,
proximity earpiece switching, Bluetooth headset routing,
low-storage behaviour, backgrounding during record/play,
and upload resume on weak networks.
