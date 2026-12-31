# P25–P28 — premium UI + remaining features (priority 9–10)

Base `9ba655e9` as assigned. apps/mobile only, flags off, no fake claims.

- **P25 design tokens** (`lib/core/production_p25.dart`): 48dp touch
  minimum, spacing/radius scale, text-scale clamp 1–2.5, reduced-motion
  zero duration, responsive 1/2/3-column breakpoints, content max width.
- **P26 contrast** — WCAG contrast-ratio computation + AA check
  (mint on night passes; panel on night correctly fails for text).
- **P27 feature gate** — a feature is ready only with backend + tests +
  privacy + offline + Bangla evidence; otherwise preview/gated with
  honest EN/BN "not active yet" labels. No feature counted complete
  from a decorative screen.
- **P28 inbox organisation** — pinned-first stable ordering, dedupe,
  archived separated, capped; quiet-hours wrap-around logic. Local
  only, no server claim.

Limits: no device/FPS claim; Bangla not native-reviewed; gated
production items unchanged. Push only on signal after re-verifying head.
