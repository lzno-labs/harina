#!/usr/bin/env bash
# Finds a main thread that does not come back: runs the app in the shared demo mode (made-up data, in
# memory; see Harina/App/Demo.swift) on an iPhone simulator, opens each screen, then reports the app's
# CPU use once it should be idle and a sample of its threads. A busy, idle app means a hang.
#   ios/scripts/hang-check.sh <path to harina.app built for the simulator> <output folder>
set -euo pipefail
app="$1"
out="$2"
mkdir -p "$out"
bundle=$(/usr/libexec/PlistBuddy -c "Print CFBundleIdentifier" "$app/Info.plist")
exe=$(/usr/libexec/PlistBuddy -c "Print CFBundleExecutable" "$app/Info.plist")

read -r runtime devtype < <(xcrun simctl list -j | python3 -c '
import json, sys
d = json.load(sys.stdin)
rt = [r for r in d["runtimes"] if r.get("isAvailable") and r.get("platform") == "iOS"][-1]
t = [t for t in rt.get("supportedDeviceTypes") or [] if t["name"].startswith("iPhone")][-1]
print("Using", t["name"], "on", rt["name"], file=sys.stderr)
print(rt["identifier"], t["identifier"])')
udid=$(xcrun simctl create harina-hang "$devtype" "$runtime")
trap 'xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; xcrun simctl delete "$udid" >/dev/null 2>&1 || true' EXIT
xcrun simctl boot "$udid"
xcrun simctl spawn "$udid" defaults write -g AppleLanguages -array es-CR es
xcrun simctl spawn "$udid" defaults write -g AppleLocale es_CR
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"

status=0
check() {
  local name="$1"; shift
  xcrun simctl launch --terminate-running-process "$udid" "$bundle" \
    -HarinaDemo YES -HarinaDemoShared YES -onboarded YES -appLock NO -firstCaptureSeen YES -tabsNoticeSeen YES \
    -firstWeekHidden YES "$@" > /dev/null
  sleep 20
  local pid
  pid=$(pgrep -n -f "$exe.app/$exe" || true)
  xcrun simctl io "$udid" screenshot "$out/$name.png" > /dev/null 2>&1 || true
  if [ -z "$pid" ]; then
    echo "$name: the app is not running (crashed?)"
    status=1
    return
  fi
  # CPU over 5 seconds, once everything should have settled.
  local cpu
  cpu=$(for _ in 1 2 3 4 5; do ps -o %cpu= -p "$pid"; sleep 1; done | awk '{s += $1} END {printf "%.0f", s / NR}')
  sample "$pid" 3 -file "$out/$name.sample.txt" > /dev/null 2>&1 || true
  echo "$name: ${cpu}% CPU while idle"
  if [ "$cpu" -gt 50 ]; then
    status=1
    echo "::error::$name keeps the CPU busy (${cpu}%): main thread in $out/$name.sample.txt"
    awk '/Thread_[0-9]+.*DispatchQueue_1: com.apple.main-thread/,/^ *$/' "$out/$name.sample.txt" | head -80
  fi
}
check resumen -HarinaTab 0
check movimientos -HarinaTab 1
check por-revisar -HarinaTab 1 -openReview YES
check plan -HarinaTab 3
check anotar -HarinaTab 2
check ajustes -HarinaTab 4
# Crash reports the simulator wrote for the app, if any.
find ~/Library/Logs/DiagnosticReports -name "$exe*" -newer "$app" -exec cp {} "$out/" \; 2>/dev/null || true
exit $status
