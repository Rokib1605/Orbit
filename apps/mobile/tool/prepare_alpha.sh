#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash tool/prepare.sh
# Keep the debug lab separate from the offline preview install. Never expose
# the dev server on Wi-Fi. Only localhost uses cleartext over adb reverse.
mkdir -p android/app/src/debug/res/xml
cat > android/app/src/debug/res/xml/alpha_network.xml <<'XML'
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
  </domain-config>
</network-security-config>
XML
cat > android/app/src/debug/AndroidManifest.xml <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:networkSecurityConfig="@xml/alpha_network" />
</manifest>
XML
sed -i 's/android:label="Adda"/android:label="Adda Alpha"/' android/app/src/main/AndroidManifest.xml
sed -i 's/applicationId = "dev.orbit.friends.orbit"/applicationId = "dev.orbit.friends.orbit.alpha"/' android/app/build.gradle.kts
# MA44 postconditions (prepare.sh normalized the base shell
# first, so re-running this script is idempotent).
fail() { echo "error: prepare_alpha.sh postcondition failed: $1" >&2; exit 1; }
grep -q 'android:label="Adda Alpha"' android/app/src/main/AndroidManifest.xml || fail 'label is not "Adda Alpha"'
grep -q 'android:allowBackup="false"' android/app/src/main/AndroidManifest.xml || fail 'allowBackup is not "false"'
grep -q 'applicationId = "dev.orbit.friends.orbit.alpha"' android/app/build.gradle.kts || fail 'applicationId is not .alpha'
grep -q '>localhost<' android/app/src/debug/res/xml/alpha_network.xml || fail 'debug network config missing localhost'
