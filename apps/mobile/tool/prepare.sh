#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cmp ../../packages/contracts/pilot.json assets/pilot.json
if [[ ! -d android ]]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  flutter create --offline --platforms=android --no-pub --org dev.orbit.friends --project-name orbit "$work/orbit"
  cp -R "$work/orbit/android" .
fi
manifest=android/app/src/main/AndroidManifest.xml
sed -i 's/android:label="orbit"/android:label="ORBIT Preview"/;s/@mipmap\/ic_launcher/@drawable\/orbit_icon/' "$manifest"
if ! grep -q 'android:allowBackup' "$manifest"; then
  sed -i 's/<application$/<application android:allowBackup="false"/' "$manifest"
fi
cp tool/orbit_icon.xml android/app/src/main/res/drawable/
flutter pub get --enforce-lockfile
