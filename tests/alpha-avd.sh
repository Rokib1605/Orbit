#!/usr/bin/env bash
# GitHub-hosted Linux runner only. Use a fresh disposable virtual phone.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" = true && "${RUNNER_OS:-}" = Linux ]]
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
export ANDROID_USER_HOME="$RUNNER_TEMP/orbit-android"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME"
mkdir -p "$ANDROID_AVD_HOME"
# This loopback-only test does not use Play services. Keep the guest
# small enough for a cold boot alongside the host on a two-core runner.
image="system-images;android-34;default;x86_64"
sudo chown "$(id -un)" /dev/kvm
if ! sdkmanager --install "$image" >/dev/null || [[ ! -d "$ANDROID_HOME/system-images/android-34/default/x86_64" ]]; then
  image="system-images;android-34;google_apis;x86_64"
  sdkmanager --install "$image" >/dev/null
fi
echo "Android test image $image"
echo no | avdmanager create avd --force --name orbit --package "$image" --device pixel_6 --path "$ANDROID_AVD_HOME/orbit.avd"
if [[ ! -f "$ANDROID_AVD_HOME/orbit.ini" ]]; then
  test -s "$ANDROID_AVD_HOME/orbit.avd/config.ini"
  printf 'avd.ini.encoding=UTF-8\npath=%s/orbit.avd\ntarget=android-34\n' "$ANDROID_AVD_HOME" > "$ANDROID_AVD_HOME/orbit.ini"
fi
# Start at the test resolution and avoid changing density while Android
# initializes its keyboard and system windows on a cold CI device.
config="$ANDROID_AVD_HOME/orbit.avd/config.ini"
sed -i -E '/^(hw.lcd.(width|height|density)|hw.keyboard|skin.name|skin.path)[[:space:]]*=/d' "$config"
printf '\nhw.lcd.width=720\nhw.lcd.height=1500\nhw.lcd.density=280\nhw.keyboard=yes\nskin.name=720x1500\nskin.path=_no_skin\n' >> "$config"
emulator -list-avds | grep -Fx orbit
adb start-server
emulator -avd orbit -accel on -cores 2 -memory 2560 -camera-back none -camera-front none -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot -no-metrics >"$RUNNER_TEMP/avd.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..120}; do
  if ! kill -0 "$pid" 2>/dev/null; then tail -30 "$RUNNER_TEMP/avd.log"; exit 1; fi
  if [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then
    adb shell wm size | grep -F '720x1500' || adb shell wm size 720x1500
    adb shell wm density | grep -F 280 || adb shell wm density 280
    adb shell settings put system screen_off_timeout 1800000
    adb shell svc power stayon true
    adb shell input keyevent KEYCODE_WAKEUP
    adb shell wm dismiss-keyguard
    adb shell input keyevent 82
    adb shell settings put global window_animation_scale 0
    adb shell settings put global transition_animation_scale 0
    adb shell settings put global animator_duration_scale 0
    adb shell settings put secure show_ime_with_hard_keyboard 0
    timeout 25 adb shell am wait-for-broadcast-idle >/dev/null || sleep 3
    sleep 12
    if [[ "${ORBIT_AVD_NETWORK:-}" == 1 ]]; then
      node --test tests/network-emulator.mjs
      exit 0
    fi
    if ! node tests/alpha-emulator.mjs; then
      # List stalled process names only. No UI dumps or pairing codes.
      adb logcat -b events -d -s am_anr | awk -F, '/am_anr/ {print "Android stalled process", $3}' | tail -10
      exit 1
    fi
    exit 0
  fi
  sleep 2
done
echo "Timed out waiting for virtual phone"
exit 1
