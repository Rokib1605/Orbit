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
# Native channels (Keystore vault/device proof, biometric,
# app links): Kotlin sources live in tool/android_native and
# are injected into the generated shell on every prepare, so
# the committed tree stays the single source of truth.
kotlin_dir=android/app/src/main/kotlin/dev/orbit/friends/orbit
mkdir -p "$kotlin_dir"
cp tool/android_native/AddaNativeChannels.kt "$kotlin_dir/"
cp tool/android_native/MainActivity.kt "$kotlin_dir/"
if ! grep -q 'RECORD_AUDIO' "$manifest"; then
  sed -i 's#</manifest>#    <uses-permission android:name="android.permission.RECORD_AUDIO"/>\n</manifest>#' "$manifest"
fi
if ! grep -q 'android.permission.CAMERA' "$manifest"; then
  sed -i 's#</manifest>#    <uses-permission android:name="android.permission.CAMERA"/>\n</manifest>#' "$manifest"
fi
if ! grep -q 'POST_NOTIFICATIONS' "$manifest"; then
  sed -i 's#</manifest>#    <uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>\n</manifest>#' "$manifest"
fi
if ! grep -q 'USE_BIOMETRIC' "$manifest"; then
  sed -i 's#</manifest>#    <uses-permission android:name="android.permission.USE_BIOMETRIC"/>\n</manifest>#' "$manifest"
fi
# App Link intent-filter only when a real verified host is
# configured; no placeholder host is ever shipped. The host
# must be a bare hostname and assetlinks.json must be served
# by Muse 1's backend before autoVerify can succeed.
if [[ -n "${ADDA_APP_LINK_HOST:-}" ]]; then
  if ! [[ "$ADDA_APP_LINK_HOST" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
    echo "error: ADDA_APP_LINK_HOST is not a bare hostname" >&2
    exit 1
  fi
  if ! grep -q 'adda-app-link' "$manifest"; then
    python3 - "$manifest" "$ADDA_APP_LINK_HOST" <<'PY'
import sys
path, host = sys.argv[1], sys.argv[2]
text = open(path).read()
filter_xml = (
    '            <!-- adda-app-link -->\n'
    '            <intent-filter android:autoVerify="true">\n'
    '                <action android:name="android.intent.action.VIEW"/>\n'
    '                <category android:name="android.intent.category.DEFAULT"/>\n'
    '                <category android:name="android.intent.category.BROWSABLE"/>\n'
    '                <data android:scheme="https" android:host="%s"\n'
    '                    android:pathPrefix="/auth/callback"/>\n'
    '            </intent-filter>\n' % host)
marker = '</activity>'
assert marker in text, 'no </activity> in manifest'
open(path, 'w').write(text.replace(marker, filter_xml + '        ' + marker, 1))
PY
  fi
fi
# MA44 postconditions: fail loudly if the shell does not match
# the expected preview identity (label, backup, icon, id).
fail() { echo "error: prepare.sh postcondition failed: $1" >&2; exit 1; }
grep -q 'android:label="Adda"' "$manifest" || fail 'android:label is not "Adda"'
grep -q 'android:allowBackup="false"' "$manifest" || fail 'android:allowBackup is not "false"'
grep -q '@drawable/orbit_icon' "$manifest" || fail 'manifest does not reference @drawable/orbit_icon'
[[ -f android/app/src/main/res/drawable/orbit_icon.xml ]] || fail 'orbit_icon.xml missing from res/drawable'
grep -q 'applicationId = "dev.orbit.friends.orbit"' "$gradle" || fail 'applicationId is not dev.orbit.friends.orbit'
grep -q 'adda/secure_vault' "$kotlin_dir/AddaNativeChannels.kt" || fail 'native channels not injected'
grep -q 'USE_BIOMETRIC' "$manifest" || fail 'USE_BIOMETRIC permission missing'
grep -q 'RECORD_AUDIO' "$manifest" || fail 'RECORD_AUDIO permission missing'
grep -q 'adda/voice' "$kotlin_dir/AddaNativeChannels.kt" || fail 'voice channel not injected'
grep -q 'android.permission.CAMERA' "$manifest" || fail 'CAMERA permission missing'
grep -q 'POST_NOTIFICATIONS' "$manifest" || fail 'POST_NOTIFICATIONS permission missing'
for ch in adda/attachment_picker adda/temp_files adda/notifications adda/push_token adda/camera_permission adda/mic_permission adda/audio_focus adda/pip adda/call_audio; do
  grep -q "$ch" "$kotlin_dir/AddaNativeChannels.kt" || fail "$ch channel not injected"
done
flutter pub get --enforce-lockfile
