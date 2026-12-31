# P37–P40 — performance/release logic

Base `9ba655e9` plus local P25–P36. apps/mobile only, flags
off, no fake claims. No device/FPS/store outcome claimed.

- **P37 image decode plan** (`lib/core/production_p37.dart`):
  decode at display size, never upscale, 4 MP decoded-pixel
  cap, RGBA byte estimate for memory budgeting.
- **P38 list window** — virtualization range with overscan,
  clamped to list bounds, invalid geometry builds nothing.
- **P39 polling policy** — foreground/background intervals,
  offline never polls, exponential failure backoff with
  deterministic jitter, 15-minute cap.
- **P40 upgrade policy** — strict semver parse/compare,
  none/optional/required decision, unparseable input fails
  closed to no prompt, downgrade never an upgrade.

Limits: on-device performance still unmeasured. Push only
on signal after re-verifying head.
