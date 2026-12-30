# P45–P48 — group/account logic

Base `4f4f4c03`. apps/mobile only, flags off, no fake
claims. Local policy only; server enforcement remains
Muse 1 coordination.

- **P45 group roles** (`lib/core/production_p45.dart`):
  owner > admin > member; nobody grants at/above own role,
  owner cannot be removed by others.
- **P46 invite policy** — max 30-day lifetime, max 100
  uses; expired/exhausted/revoked refused, EN/BN label.
- **P47 backup manifest validation** — shape only:
  version, bounded entries, canonical SHA-256 hex, no
  duplicate or path-traversing names. Does not claim a
  backup exists or restores.
- **P48 data-saver policy** — metered/unknown networks
  never auto-download; per-kind size caps; voice exception
  under data saver; EN/BN waiting label.

Limits: no server/device claim, Bangla not native-reviewed.
Push only on signal after re-verifying head.
