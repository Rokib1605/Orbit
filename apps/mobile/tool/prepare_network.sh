#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash tool/prepare_alpha.sh
# Dedicated debug application. Only the numeric loopback address is allowed.
sed -i 's/>localhost</>127.0.0.1</' android/app/src/debug/res/xml/alpha_network.xml
sed -i 's/android:label="Adda Alpha"/android:label="Adda Network Lab"/' android/app/src/main/AndroidManifest.xml
sed -i 's/applicationId = "dev.orbit.friends.orbit.alpha"/applicationId = "dev.orbit.friends.orbit.networklab"/' android/app/build.gradle.kts
# MA44 postconditions (prepare_alpha.sh reset the shell first,
# so re-running this script is idempotent).
fail() { echo "error: prepare_network.sh postcondition failed: $1" >&2; exit 1; }
grep -q 'android:label="Adda Network Lab"' android/app/src/main/AndroidManifest.xml || fail 'label is not "Adda Network Lab"'
grep -q 'applicationId = "dev.orbit.friends.orbit.networklab"' android/app/build.gradle.kts || fail 'applicationId is not .networklab'
grep -q 'android:allowBackup="false"' android/app/src/main/AndroidManifest.xml || fail 'allowBackup is not "false"'
grep -q '>127.0.0.1<' android/app/src/debug/res/xml/alpha_network.xml || fail 'debug network config missing 127.0.0.1'
if grep -q '>localhost<' android/app/src/debug/res/xml/alpha_network.xml; then
  fail 'debug network config still allows localhost (stale alpha shell)'
fi
