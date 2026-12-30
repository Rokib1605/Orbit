# P41–P44 — messaging logic

Base `4f4f4c03`. apps/mobile only, flags off, no fake
claims. Local/UI-ready logic; backend wiring remains
Muse 1 coordination.

- **P41 typing presence** (`lib/core/production_p41.dart`):
  6-second expiry, hidden presence never shows typing,
  bounded typist set, EN/BN labels.
- **P42 edit/delete-for-me policy** — own message only,
  15-minute edit window, bounded edited text; delete-for-me
  label states others still see it.
- **P43 link safety** — http/https only, no embedded
  credentials, private/loopback/`.local` hosts refused,
  IPv6 literals fail closed. Validates only; fetches nothing.
- **P44 media gallery grouping** — by UTC day newest
  first, de-duplicated, capped, per-kind counts.

Limits: no server/device claim, Bangla not native-reviewed.
Push only on signal after re-verifying head.
