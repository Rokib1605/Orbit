# ORBIT Android QA

Quality assurance, usability and reliability testing for the ORBIT
Flutter Android preview. This directory contains tests and reports
only — it does not modify application source code.

## Target under test

- Repository: `Rokib1605/Orbit`
- Implementation: `codex/android-preview` @
  `5b4c9ab8f0710bdda537b7444454f65133555ddf` (pull request #4,
  "CP01 · ORBIT Flutter Android preview")
- Scope of the preview: local-only pilot, five fictional profiles,
  direct/group chat, Bangla input, drafts, replies, editing,
  reactions, saves, blocking, sample Chikli Lake plan. No server,
  authentication, encryption or notifications.
- QA branch: `muse/android-qa` (this directory only; never merged
  into `main` by QA)

## How to run

Requires Flutter 3.38.x on PATH. No emulator or device is needed for
the automated suites; they are headless.

```bash
# QA the apps/mobile in the current checkout:
qa/android/run_qa.sh

# QA a specific checkout (e.g. Codex's preview branch):
git worktree add /tmp/orbit-preview codex/android-preview
qa/android/run_qa.sh /tmp/orbit-preview/apps/mobile
```

The runner copies `apps/mobile` to a scratch directory, injects
`tests/*_qa_test.dart` into its `test/` folder, then runs
`flutter pub get`, `flutter analyze` and `flutter test` there.
Checked-in application source is never modified.

## Contents

| File | Purpose |
| --- | --- |
| `TEST_PLAN.md` | Scope, coverage matrix, environments, entry/exit criteria |
| `BUG_REPORT.md` | Defects with severity, repro steps and evidence |
| `UX_AUDIT.md` | Usability/accessibility audit findings |
| `PERFORMANCE_REPORT.md` | Measured benchmarks and their limits |
| `DEVICE_TEST_CHECKLIST.md` | Manual checks that need real hardware |
| `run_qa.sh` | Repeatable test runner |
| `tests/store_qa_test.dart` | Store reliability tests (46 tests) |
| `tests/widget_qa_test.dart` | Headless widget/UX tests (12 tests) |
| `tests/perf_qa_test.dart` | 1k/10k-message benchmarks (5 tests) |

## Latest run (2026-12-16)

Host: Linux VM, Flutter 3.38.5, Dart 3.10.4 (the PR was developed
with Flutter 3.38.9; no version-specific behaviour was observed).
No Android device, emulator (no `/dev/kvm`) or Chrome was available
in this environment, so nothing here is a device result.

- `flutter analyze`: no issues
- `flutter test`: **63 passed, 3 skipped** (the skipped tests are
  repros for known defects QA-BUG-01/02/03; each was verified to
  fail when unskipped — see `BUG_REPORT.md`)
- Codex's own 3 tests pass unchanged inside the same run.

Measured results are always labelled with where they were measured.
Untested scenarios are listed as untested, never implied.
