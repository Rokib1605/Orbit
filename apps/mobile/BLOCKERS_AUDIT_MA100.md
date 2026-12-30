# MA100 — remaining blockers audit (local, flags off)

Base: MA50–MA93 pushed at `6df6eda4` on
`muse/adda-android-ci-fix` (1215 passed / 37 skipped).
MA94–MA102 are local only, not pushed; no GitHub calls were
made for this batch (429 avoidance). Overall stays 80/100
until combined sync + CI/APK land. Nothing below is claimed
working.

## Client-side remaining (this Muse, apps/mobile)

- MA94–MA102 push: one merged commit on top of `6df6eda4`,
  owner-present approval only, verify head first, stop if
  moved. Union manifest/ZIP in the MA102 handoff.
- Native shell absent: no `android/` Keystore/biometric/
  device-proof/vault channels in this tree. Interfaces now
  report backed/hardware only after a well-formed native
  response (MA94); attestation still missing.
- Zitadel/IdP: MA95 prep validation only — no discovery,
  JWKS, system browser, App Links verification, backend
  token exchange, or account-UI wiring. Gateway always
  unconfigured.
- MLS: MA96 readiness gate only — no reviewed library
  (OpenMLS not integrated), roster authentication is
  caller-asserted, no production caller for PresenceInfo.
- Deep-link primitives still need integrator wiring:
  `clearPending()` on switch/logout/revoke/purge.
- Bangla copy not native-reviewed. Adjacent English remains
  (GroupMembers/banners/linkedSpaces, some settings rows).
- Physical TalkBack / device / two-phone verification not
  done; headless semantics + widget tests only.
- Poll shape source is Muse 1's message, pending REV-05R
  docs delta check.
- Known small gaps: SecretGuard JWT detection is
  header-shaped only; SPKI check is shape/prefix, not
  point-on-curve; typing beyond caps dropped by design.

## Muse 1 / backend / integrator

- Combined sync of MA50–MA93 (`6df6eda4`) + REV-05R onto
  integration branch; combined CI green; APK artifact +
  SHA-256; emulator second failure classification.
- REV-05R contract shapes: session `evictedSessionIds`,
  scheduled/pref exact account-echo keys, attachment exact
  keys/versioning, error-code catalogue, token-hash
  retention timing, presence server timestamp.
- Deletion/export contract, media bytes/object store,
  call media/TURN, push provider/dispatch, verified
  identity/IdP deployment, reviewed MLS/E2EE.

## Owner

- Push approval (present), merge-to-main, provider/hosting,
  signing/applicationId/Play, privacy policy + data-safety
  publication, two-phone acceptance, Bangla native review.

## Gated, never claimed working

Verified identity, reviewed MLS/E2EE, media bytes, call
media/TURN, push delivery, Keystore/biometric, signed APK,
server deletion/export, two-phone acceptance.
