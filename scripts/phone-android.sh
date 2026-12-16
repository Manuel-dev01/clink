#!/usr/bin/env bash
# Chrome on the connected Android device or emulator plays a show (scripts/phone-check.ts).
# Needs adb and one device. On a real phone: turn on USB debugging, and skip Chrome's first-run screens by hand.
set -euo pipefail
cd "$(dirname "$0")/.."
PKG=com.android.chrome
mkdir -p .local/phone
adb shell dumpsys package $PKG | grep -m1 versionName || { echo "no Chrome on this device"; exit 1; }

# Android marks a network VALIDATED once it has really reached the internet through it.
online() { for _ in $(seq 1 "$1"); do adb shell dumpsys connectivity | grep '&VALIDATED' >/dev/null && return 0; sleep 2; done; return 1; }
if ! online 30; then
  case "$(adb shell getprop ro.kernel.qemu | tr -d '\r')$(adb shell getprop ro.boot.qemu | tr -d '\r')" in
    *1*) # emulators only: never touch a real phone's connections
      echo "no internet yet: trying wifi off, mobile data on"
      adb shell svc wifi disable; adb shell svc data enable
      if ! online 20; then
        echo "still none: trying wifi on, mobile data off"
        adb shell svc wifi enable; adb shell svc data disable
        online 30 || true
      fi ;;
  esac
fi
online 1 || { echo "this device has no internet"; adb shell ip addr; adb shell ip route; adb shell ping -c 2 -W 3 8.8.8.8 || true; adb shell dumpsys connectivity | head -60; exit 2; }
echo "online"

adb shell am set-debug-app --persistent $PKG # lets a release Chrome read the flags file
adb shell "echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"
adb shell am force-stop $PKG
adb shell am start -a android.intent.action.VIEW -d about:blank $PKG
adb forward tcp:9222 localabstract:chrome_devtools_remote
for _ in $(seq 1 30); do curl -fsS 127.0.0.1:9222/json/version 2>/dev/null && break; sleep 2; done
status=0
npx tsx scripts/phone-check.ts android android || status=$?
adb shell dumpsys meminfo $PKG | grep -E "TOTAL PSS|TOTAL RSS" || true
adb logcat -d -s chromium:E | tail -20 || true
exit $status
