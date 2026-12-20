#!/usr/bin/env bash
# Connect exactly one authorized device. Never select one at random or uninstall.
set -euo pipefail
die() { printf '%s\n' "$*" >&2; exit 1; }
mode=${1:-connect}
case "$mode" in
  connect|disconnect|check) [[ $# -le 1 ]] || die 'Pass only connect, disconnect or check.' ;;
  install) [[ $# -eq 2 ]] || die 'Pass the downloaded ORBIT-Alpha-USB.zip or its extracted directory.' ;;
  *) die 'Usage: bash scripts/alpha-usb.sh [connect|disconnect|check|install ZIP_OR_DIRECTORY]' ;;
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
if [[ "$mode" == check ]]; then
  # Do not change forwarding, start an activity or request a link code.
  result=0
  if device shell pm path dev.orbit.friends.orbit.alpha 2>/dev/null | grep -q '^package:'; then
    echo 'OK   ORBIT Alpha installed'
  else
    echo 'FAIL ORBIT Alpha missing. Install the USB build.'
    result=1
  fi
  if device reverse --list | awk 'NF>=2 && $(NF-1)=="tcp:4184" && $NF=="tcp:4184" {found=1} END{exit !found}' ; then
    echo 'OK   USB port forwarding'
  else
    echo 'FAIL USB forwarding missing. Run bash scripts/alpha-usb.sh connect.'
    result=1
  fi
  if curl -q --noproxy '*' --max-time 4 -fsS http://localhost:4184/ 2>/dev/null | grep -q 'data-alpha="1"'; then
    echo 'OK   Local Alpha server'
  else
    echo 'FAIL Local Alpha server unavailable. Check curl and run npm run alpha1.'
    result=1
  fi
  exit "$result"
fi
if [[ "$mode" == disconnect ]]; then
  device reverse --remove tcp:4184
  echo 'Forwarding removed. Use Disconnect phone in the browser to end the link.'
  exit
fi
if [[ "$mode" == install ]]; then
  (
    if [[ -d "$2" ]]; then
      cd -- "$2"
    else
      [[ -f "$2" ]] || die 'Download ORBIT-Alpha-USB.zip first. Check the filename and path.'
      command -v python3 >/dev/null || die 'Install Python 3 or pass the extracted directory.'
      temp_dir=$(mktemp -d)
      trap 'rm -rf -- "$temp_dir"' EXIT
      python3 - "$2" "$temp_dir" <<'PYZIP'
from pathlib import Path
import shutil, sys, zipfile

# Only two fixed output paths. Reject duplicate entries and oversized files.
limits = {"ORBIT-Alpha-USB.apk": 256 * 1024 * 1024, "SHA256SUMS": 256}
try:
    with zipfile.ZipFile(sys.argv[1]) as z:
        if sorted(z.namelist()) != sorted(limits):
            raise ValueError("Unexpected archive contents")
        for name, limit in limits.items():
            if not 0 < z.getinfo(name).file_size <= limit:
                raise ValueError("Unexpected file size")
            with z.open(name) as src, (Path(sys.argv[2]) / name).open("xb") as dst:
                shutil.copyfileobj(src, dst)
except (OSError, ValueError, RuntimeError, zipfile.BadZipFile) as exc:
    sys.exit(f"Cannot read ORBIT USB artifact. {exc}")
PYZIP
      cd -- "$temp_dir"
    fi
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
