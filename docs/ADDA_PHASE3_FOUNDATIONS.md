# Phase 3 backend foundations (MB10) — preparation only

All Phase 3 features are registered as feature flags, **default off,
with no RPC operations yet** (`services/network/flags.mjs`:
`p3_double_lock`, `p3_parallel_chat`, `p3_ghost`, `p3_vault`,
`p3_memory`, `p3_fair_meet`). No identity or encryption gate is
bypassed; nothing here is implemented product behavior.

Prerequisites for every item: real identity provider + device proof
(A03), reviewed MLS encryption + secure local storage (A05/CP02),
staging + backup/restore verification (A09).

- **Double Lock** — client-side app lock gate over the encrypted
  store; backend only records lock policy version. Never represented
  as encryption.
- **Parallel Chat** — separate MLS group per parallel thread with
  distinct roster/epoch; requires MB01 coordination + library.
- **Ghost Messages** — disappearing messages need epoch-bound expiry
  metadata and honest limits (screenshots/other devices); server
  deletion alone is not a privacy guarantee.
- **Friendship Vault** — encrypted-at-rest shared items using
  attachment transfer (MB04) + MLS group keys; no plaintext vault.
- **Friendship Memory Engine** — on-device derived summaries only;
  server must not receive plaintext history for inference.
- **Fair Meet** — builds on availability (B05), polls/meetups (MB07)
  and reminders (MB05); location handling needs a separate privacy
  review before any precise location is collected.
