#!/usr/bin/env bash
# ORBIT Android QA runner.
#
# Copies apps/mobile (the implementation under test) into a scratch
# directory, injects the QA tests from qa/android/tests/, then runs
# flutter analyze + flutter test there. The checked-in application
# source is never modified.
#
# Usage:
#   qa/android/run_qa.sh [path-to-apps-mobile]
#
# Default target is ../../apps/mobile relative to this script, i.e.
# the apps/mobile in the current checkout. To QA Codex's preview:
#   git worktree add /tmp/orbit-preview codex/android-preview
#   qa/android/run_qa.sh /tmp/orbit-preview/apps/mobile
#
# Requires: flutter on PATH (3.38.x). No emulator/device needed;
# all tests are headless. Device checks: DEVICE_TEST_CHECKLIST.md.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_SRC="${1:-$SCRIPT_DIR/../../apps/mobile}"

if [[ ! -f "$APP_SRC/pubspec.yaml" ]]; then
  echo "error: no pubspec.yaml in $APP_SRC" >&2
  echo "Pass the apps/mobile directory of the branch under test." >&2
  exit 2
fi
command -v flutter >/dev/null || { echo "error: flutter not on PATH" >&2; exit 2; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/apps" "$WORK/packages/contracts"
cp -R "$APP_SRC" "$WORK/apps/mobile"
# The app's own fixture test compares against the canonical contract.
if [[ -f "$SCRIPT_DIR/../../packages/contracts/pilot.json" ]]; then
  cp "$SCRIPT_DIR/../../packages/contracts/pilot.json" \
     "$WORK/packages/contracts/pilot.json"
elif [[ -f "$APP_SRC/../../packages/contracts/pilot.json" ]]; then
  cp "$APP_SRC/../../packages/contracts/pilot.json" \
     "$WORK/packages/contracts/pilot.json"
fi
cp "$SCRIPT_DIR"/tests/*_qa_test.dart "$WORK/apps/mobile/test/"

cd "$WORK/apps/mobile"
echo "== flutter pub get =="
flutter pub get
echo "== flutter analyze =="
flutter analyze
echo "== flutter test (app tests + QA suites) =="
flutter test --reporter expanded 2>&1 | tee "$WORK/test.log"
echo "== benchmarks =="
grep '^BENCH' "$WORK/test.log" || true
echo "QA run complete."
