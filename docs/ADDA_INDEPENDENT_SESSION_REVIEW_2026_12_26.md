# Independent session concurrency and emulator review — 2026-12-26

Base: `codex/adda-mb11-ma32-review` at
`816957bb580d1622496e4a9458a18fc8278cbdf0`. Independent work for Muse 1;
do not overwrite ongoing Android reconciliation. No main merge or deployment.

## Reproduced on disposable PostgreSQL 17.12
- Concurrent issue: original code allowed 9 live families (cap 5) in
  one run and 7 in another.
- Two devices trying to revoke each other: align the two transactions
  just before account advisory lock 103; original code returns PostgreSQL
  deadlock `40P01` instead of rejecting the revoked caller with `sign_in`.
- Parallel logout_all regression is preventative: original code passed
  that observed test; do not claim this particular failure was reproduced.

## Fix
- Acquire the account advisory lock before session/device row locks for
  issue, revoke/rename, logout_all and existing-account enrollment.
  An unlocked hash lookup is a hint only, not authorization; re-resolve
  under the lock, check the account, and fail closed.
- Make last-seen activity a non-blocking conditional row update; account-wide
  mutations skip the nonessential write.
- Regression tests cover concurrent issuance, logout_all and aligned
  cross-device revocation (real-PG barrier; embedded remains sequential).
- Network Lab's test now provisions a second *synthetic* authorized device,
  revokes the phone from it, verifies rejected old access/refresh, retained
  peer/controller access and last-device refusal. No native proof claim.
- AVD harness installs missing emulator/platform-tools, checks acceleration
  and checks the APK checksum before use. Still requires runner verification.

## Local evidence
134 source files materialized from the exact GitHub tree, Git blob hashes
verified. Node 24.24.0; npm locked installs with scripts disabled.
- Targeted PGlite: 32/32, no skips (before real-PG-only barrier refinement).
- Targeted real PostgreSQL: 32/32, no skips (before barrier refinement).
- Final real PostgreSQL full test: 138 total, 136 pass, 0 fail, 2 skips
  (CI-container backup/restore and gated Dart scenario), 19.7 s.
  Disposable loopback PostgreSQL 17.12, locally unpacked pinned binary
  for test only, no project dependency change. No production database.
- JS syntax checks, bash -n and git diff --check passed.
- Emulator/APK NOT executed here: no Android SDK, flutter or adb.
  GitHub network CI and final Android reconciled-tree emulator remain gates.

No schema migration, dependency, application UX, production feature-flag,
provider, workflow or credential changes. Review and integrate this PR
after checking the latest candidate base; independently resolve any
overlap with Muse 1. No main merge, no purchases.
