#!/usr/bin/env bash
# Safari in an iPhone simulator plays a show (scripts/phone-check.ts). Needs a Mac with Xcode, and `sudo safaridriver --enable` once.
# Tries the newest iPhone of each installed iOS version, newest first, until Safari accepts remote control.
set -uo pipefail
cd "$(dirname "$0")/.."
OUT=.local/phone
mkdir -p $OUT
sw_vers; xcodebuild -version; safaridriver --version
DEVICES=$(xcrun simctl list devices available -j | node -e '
  const d = JSON.parse(require("fs").readFileSync(0)).devices;
  const ver = (k) => { const m = k.match(/iOS-(\d+)-(\d+)/); return m ? m[1] * 100 + +m[2] : 0; };
  for (const k of Object.keys(d).filter(ver).sort((a, b) => ver(b) - ver(a))) {
    const p = d[k].find((x) => /^iPhone/.test(x.name));
    if (p) console.log(p.udid, k.split(".").pop(), p.name);
  }')
echo "$DEVICES"
status=2
while read -r udid ios name; do
  echo "== $name, $ios"
  xcrun simctl boot "$udid" </dev/null || continue
  xcrun simctl bootstatus "$udid" </dev/null >/dev/null
  open -a Simulator --args -CurrentDeviceUDID "$udid" </dev/null || true
  # The first Safari start on a fresh simulator is slow; do it before safaridriver starts its clock.
  for _ in 1 2 3; do xcrun simctl openurl "$udid" https://example.com </dev/null && break; sleep 15; done
  sleep 20
  xcrun simctl io "$udid" screenshot "$OUT/iphone-$ios-0-safari.png" </dev/null || true
  for try in 1 2; do
    safaridriver -p 4444 --diagnose </dev/null & driver=$!
    sleep 3
    IOS_UDID=$udid npx tsx scripts/phone-check.ts iphone ios </dev/null
    status=$?
    kill $driver 2>/dev/null; wait $driver 2>/dev/null
    [ $status = 2 ] || break 2 # 2: the browser could not be driven at all, so nothing was tested
  done
  xcrun simctl shutdown "$udid" </dev/null
done <<< "$DEVICES"
cp -R ~/Library/Logs/com.apple.WebDriver $OUT/safaridriver-logs 2>/dev/null || true
exit $status
