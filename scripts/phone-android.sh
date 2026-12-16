#!/usr/bin/env bash
# Chrome on the connected Android device or emulator plays a show (scripts/phone-check.ts).
# Needs adb and one device. On a real phone: turn on USB debugging, and skip Chrome's first-run screens by hand.
set -euo pipefail
cd "$(dirname "$0")/.."
PKG=com.android.chrome
mkdir -p .local/phone
adb shell dumpsys package $PKG | grep -m1 versionName || { echo "no Chrome on this device"; exit 1; }
adb shell am set-debug-app --persistent $PKG # lets a release Chrome read the flags file
adb shell "echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"
adb shell am force-stop $PKG
adb shell am start -a android.intent.action.VIEW -d about:blank $PKG
adb forward tcp:9222 localabstract:chrome_devtools_remote
for _ in $(seq 1 30); do curl -fsS 127.0.0.1:9222/json/version && break; sleep 2; done
status=0
npx tsx scripts/phone-check.ts android android || status=$?
adb shell dumpsys meminfo $PKG | grep -E "TOTAL PSS|TOTAL RSS" || true
adb logcat -d -s chromium:E | tail -20 || true
exit $status
