#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash tool/prepare_alpha.sh
# Dedicated debug application. Only the numeric loopback address is allowed.
sed -i 's/>localhost</>127.0.0.1</' android/app/src/debug/res/xml/alpha_network.xml
sed -i 's/android:label="ORBIT Alpha"/android:label="ORBIT Network Lab"/' android/app/src/main/AndroidManifest.xml
sed -i 's/applicationId = "dev.orbit.friends.orbit.alpha"/applicationId = "dev.orbit.friends.orbit.networklab"/' android/app/build.gradle.kts
grep -q 'applicationId = "dev.orbit.friends.orbit.networklab"' android/app/build.gradle.kts
grep -q 'android:allowBackup="false"' android/app/src/main/AndroidManifest.xml
