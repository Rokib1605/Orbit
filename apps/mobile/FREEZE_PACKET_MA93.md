# MA93 freeze packet — one merged commit MA50–MA93

Local only, NOT pushed. Union frozen at MA93; no MA94+.
Flags off, apps/mobile only. No live/device/APK/CI claim.

## Exact packet

- Union manifest: `~/workspace/ma50-93-union-paths.bin`
  (null-separated, sorted; SHA-256 in handoff/report)
- Paths: 113 (MA50–90 union 110 + ma91 test + ma92 test + this doc;
  MA91/MA92 lib edits were already union paths)
- Checkpoint ZIP: `~/workspace/ma93-checkpoint.zip`
  (`unzip -t` OK; SHA-256 in handoff/report; entries are exactly
  the 113 manifest paths under `apps/mobile/`)
- Source tree: `~/workspace/adda-ma34-36-rehearsal/apps/mobile`
- Batch manifest MA91–93: `~/workspace/ma91-93-paths.bin`

## Verification (exact local tree)

- `flutter analyze lib test`: no issues
- `flutter test`: 1215 passed / 37 skipped / 0 failed
  (1194 at MA90 + 8 MA91 + 13 MA92)

## Push instructions (owner-present only)

1. Verify remote `muse/adda-android-ci-fix` head is exactly
   `1e1af8bd`. If moved: STOP, re-derive — do not rebase silently.
2. One merged commit applying exactly the 113 union paths onto
   `1e1af8bd`, nothing else. Intermediate stage commits are NOT
   proven standalone (MA69); do not split.
3. One approval card, owner present. Approving an expired card
   runs nothing.
4. After push, read remote head back and confirm it moved;
   report new SHA. Then REV-05R sync / combined CI / APK /
   integration-next (Muse 1).
5. No merge to main, no force-push, no workflow/backend edits.

## Remaining gated (never claimed working)

Verified IdP; reviewed MLS/E2EE; media bytes; call media/TURN;
push dispatch; Keystore/biometric native shell; deletion/export
contract; privacy/signing/applicationId/Play; combined CI/APK SHA;
emulator second fail; two-phone acceptance; Bangla native review;
REV-05R contract shapes; integrator clearPending deep-link wiring.
