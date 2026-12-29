# P33–P36 — social/safety logic

Base `9ba655e9` plus local P25–P32. apps/mobile only, flags
off, no fake claims.

- **P33 friend requests** (`lib/core/production_p33.dart`):
  state machine, legal transitions only, 30-day pending
  expiry, messaging only when accepted.
- **P34 block/mute** — block stronger than mute, self
  actions rejected, caps, alert vs contact separation.
- **P35 report draft** — category + bounded details/evidence
  validation; label says not sent yet; raw details never
  echoed.
- **P36 scheduled planner** — local plans only, 1-minute to
  30-day lead bounds, per-room cap, reschedule strictly
  later, due listing without removal. No server schedule
  claimed.

Limits: backend moderation/scheduling contracts remain
Muse 1 coordination items. Push only on signal after
re-verifying head.
