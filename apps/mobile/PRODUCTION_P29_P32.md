# P29–P32 — messaging experience logic

Base `9ba655e9` plus local P25–P28. apps/mobile only, flags
off, no fake claims. Local rules only; no server acceptance
is claimed.

- **P29 composer** (`lib/core/production_p29.dart`): 4000-rune
  and 10-attachment bounds, reply/edit mutual exclusion,
  bounded de-duplicated @mention extraction (email excluded).
- **P30 reactions** — one per user, toggle/replace, counts
  derived from the per-user map, unknown reactions rejected.
- **P31 seen tracker** — monotonic per-member seen sequence,
  stale receipts rejected, seen-by excludes sender, unread
  derived from room head.
- **P32 local search** — AND-token on-device search through
  shared Bangla/Latin normalization, newest-first, capped,
  de-duplicated. No server search claimed.

Limits: UI wiring and backend contracts remain integrator
work; Bangla not native-reviewed. Push only on signal after
re-verifying head.
