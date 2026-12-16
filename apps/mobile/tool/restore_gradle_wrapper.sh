#!/bin/sh
# The delivery channel for this branch accepts text files only, so the
# Gradle wrapper jar travels base64-encoded. Run once after cloning:
#   sh tool/restore_gradle_wrapper.sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p android/gradle/wrapper
base64 -d tool/gradle-wrapper.jar.b64 > android/gradle/wrapper/gradle-wrapper.jar
echo "gradle-wrapper.jar restored"
