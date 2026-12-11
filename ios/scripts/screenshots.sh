#!/usr/bin/env bash
# App Store screenshots: runs the app in demo mode (made-up data, in memory; see Harina/App/Demo.swift)
# on the largest iPhone simulator and saves one PNG per tab. Run on a Mac with Xcode:
#   ios/scripts/screenshots.sh <path to harina.app built for the simulator> <output folder>
set -euo pipefail
app="$1"
out="$2"
mkdir -p "$out"
bundle=$(/usr/libexec/PlistBuddy -c "Print CFBundleIdentifier" "$app/Info.plist")

# The largest one-screen iPhone of the newest iOS runtime that has one (App Store Connect asks for the
# 6.9-inch or 6.5-inch size): a «Pro Max», else a «Plus», else an «Air», else any iPhone; the newest model of that kind. Two-screen
# models are skipped: a screenshot of them is not an App Store size.
read -r runtime devtype < <(xcrun simctl list -j | python3 -c '
import json, re, sys
d = json.load(sys.stdin)
phones = lambda ts: [t for t in ts if t["name"].startswith("iPhone") and "Duo" not in t["name"] and "Fold" not in t["name"]]
runtimes = [r for r in d["runtimes"] if r.get("isAvailable") and r.get("platform") == "iOS"]
for r in runtimes:
    print(r["name"], ":", ", ".join(t["name"] for t in r.get("supportedDeviceTypes") or []), file=sys.stderr)
for rt in reversed(runtimes):
    types = phones(rt.get("supportedDeviceTypes") or [])
    if types:
        break
else:
    rt, types = runtimes[-1], phones(d["devicetypes"])
gen = lambda t: int((re.findall(r"\d+", t["name"]) or ["0"])[0])
pick = max(next(([t for t in types if w in t["name"]] for w in ("Pro Max", "Plus", "Air") if any(w in t["name"] for t in types)), types), key=gen)
print("Using", pick["name"], "on", rt["name"], file=sys.stderr)
print(rt["identifier"], pick["identifier"])')
udid=$(xcrun simctl create harina-shots "$devtype" "$runtime")
trap 'xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; xcrun simctl delete "$udid" >/dev/null 2>&1 || true' EXIT

# Spanish, Costa Rica: the system texts and the number formats match the app.
xcrun simctl boot "$udid"
xcrun simctl spawn "$udid" defaults write -g AppleLanguages -array es-CR es
xcrun simctl spawn "$udid" defaults write -g AppleLocale es_CR
xcrun simctl shutdown "$udid"
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b
xcrun simctl status_bar "$udid" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 \
  --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100
xcrun simctl install "$udid" "$app"

shot() {
  local tab="$1" name="$2"
  xcrun simctl launch --terminate-running-process "$udid" "$bundle" \
    -HarinaDemo YES -HarinaTab "$tab" -onboarded YES -appLock NO -firstCaptureSeen YES -tabsNoticeSeen YES -firstWeekHidden YES
  sleep 8
  xcrun simctl io "$udid" screenshot "$out/$name.png"
}
shot 0 1-resumen
shot 1 2-movimientos
shot 3 3-plan
shot 2 4-anotar
# The sizes App Store Connect takes for iPhone: 1320x2868, 1290x2796, 1284x2778 or 1242x2688.
for f in "$out"/*.png; do sips -g pixelWidth -g pixelHeight "$f" | tail -2 | tr -s ' ' | tr '\n' ' '; echo " $f"; done
