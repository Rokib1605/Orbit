#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cmp ../../packages/contracts/pilot.json assets/pilot.json
if [[ ! -d android ]]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  flutter create --platforms=android --no-pub --org dev.orbit.friends --project-name orbit "$work/orbit"
  cp -R "$work/orbit/android" .
fi
manifest=android/app/src/main/AndroidManifest.xml
gradle=android/app/build.gradle.kts
# MA44: a stale/incomplete shell (partial copy, old template,
# Groovy gradle) must fail explicitly here, not as a cryptic
# CI/emulator failure later. Removing android/ and re-running
# regenerates the shell from the pinned flutter create above.
if [[ ! -f "$manifest" || ! -f "$gradle" ]]; then
  echo "error: stale or incomplete android shell: $manifest and/or $gradle missing." >&2
  echo "Remove the android/ directory and re-run tool/prepare.sh to regenerate it." >&2
  exit 1
fi
# Idempotent normalization: re-running prepare.sh after
# prepare_alpha.sh / prepare_network.sh restores the base
# preview identity instead of silently keeping the lab one.
sed -i 's/android:label="orbit"/android:label="Adda"/;s/android:label="Adda Alpha"/android:label="Adda"/;s/android:label="Adda Network Lab"/android:label="Adda"/;s/@mipmap\/ic_launcher/@drawable\/orbit_icon/' "$manifest"
if ! grep -q 'android:allowBackup' "$manifest"; then
  sed -i 's/<application$/<application android:allowBackup="false"/' "$manifest"
fi
sed -i 's/android:allowBackup="true"/android:allowBackup="false"/' "$manifest"
sed -i 's/applicationId = "dev.orbit.friends.orbit.alpha"/applicationId = "dev.orbit.friends.orbit"/;s/applicationId = "dev.orbit.friends.orbit.networklab"/applicationId = "dev.orbit.friends.orbit"/' "$gradle"
mkdir -p android/app/src/main/res/drawable
cp tool/orbit_icon.xml android/app/src/main/res/drawable/
# MA44 postconditions: fail loudly if the shell does not match
# the expected preview identity (label, backup, icon, id).
fail() { echo "error: prepare.sh postcondition failed: $1" >&2; exit 1; }
grep -q 'android:label="Adda"' "$manifest" || fail 'android:label is not "Adda"'
grep -q 'android:allowBackup="false"' "$manifest" || fail 'android:allowBackup is not "false"'
grep -q '@drawable/orbit_icon' "$manifest" || fail 'manifest does not reference @drawable/orbit_icon'
[[ -f android/app/src/main/res/drawable/orbit_icon.xml ]] || fail 'orbit_icon.xml missing from res/drawable'
grep -q 'applicationId = "dev.orbit.friends.orbit"' "$gradle" || fail 'applicationId is not dev.orbit.friends.orbit'
flutter pub get --enforce-lockfile
