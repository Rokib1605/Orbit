#!/usr/bin/env bash
# Connect exactly one authorized device. Never select one at random or uninstall.
set -euo pipefail
die() { printf '%s\n' "$*" >&2; exit 1; }
mode=${1:-connect}
case "$mode" in
  connect|disconnect) [[ $# -le 1 ]] || die 'Pass only connect or disconnect.' ;;
  install) [[ $# -eq 2 ]] || die 'Pass the directory with ORBIT-Alpha-USB.apk and SHA256SUMS.' ;;
  *) die 'Usage: bash scripts/alpha-usb.sh [connect|disconnect|install DIRECTORY]' ;;
esac
command -v adb >/dev/null || die 'Install adb first. On Kali use sudo apt install adb.'
devices=$(adb devices)
mapfile -t ready < <(awk '$2=="device" {print $1}' <<<"$devices")
if [[ -n "${ANDROID_SERIAL:-}" ]]; then
  printf '%s\n' "${ready[@]}" | grep -Fxq -- "$ANDROID_SERIAL" || die 'Selected device unavailable. Unlock it and authorize USB debugging.'
  target=$ANDROID_SERIAL
else
  [[ ${#ready[@]} -eq 1 ]] || die 'Connect one authorized device or set ANDROID_SERIAL from adb devices.'
  target=${ready[0]}
fi
device() { adb -s "$target" "$@"; }
if [[ "$mode" == disconnect ]]; then
  device reverse --remove tcp:4184
  echo 'Forwarding removed. Use Disconnect phone in the browser to end the link.'
  exit
fi
if [[ "$mode" == install ]]; then
  (
    cd "$2"
    apk=ORBIT-Alpha-USB.apk
    [[ -s "$apk" && -s SHA256SUMS ]] || die 'Extract the complete GitHub artifact first.'
    digest=$(sha256sum "$apk")
    [[ "$digest" == "$(cat SHA256SUMS)" ]] || die 'Unexpected SHA256SUMS or damaged APK. Installation skipped.'
    device install -r "$apk"
  )
fi
device reverse tcp:4184 tcp:4184
echo 'Forwarding enabled. Run npm run alpha1 and open http://localhost:4184 on the laptop.'
echo 'In Devices open Android · USB pairing and generate a phone code.'
