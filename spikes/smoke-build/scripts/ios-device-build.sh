#!/bin/sh
# Builds the app and share extension for a connected iPhone, signs with development signing, installs and
# launches it. Needs the owner signed in to Xcode (Settings, Apple Accounts) and the iPhone plugged in with
# Developer Mode on. Xcode's -allowProvisioningUpdates registers the device, App IDs, the App Group and the
# profiles in the owner's Apple developer account, so run it only after the owner says go.
#
# usage: EAS_PROJECT_ID=<uuid> scripts/ios-device-build.sh [outDir]
#        scripts/ios-device-build.sh --compile-only     (no account, no device: compiles for the device SDK, unsigned)
# Xcode needs the real HOME (keychain, account). npm and pod run with a scratch HOME (env -i).
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
mode=device
if [ "${1:-}" = "--compile-only" ]; then mode=compile; shift; fi
out=${1:-$here/.scratch/ios-device}
NODE_BIN=${NODE_BIN:-/opt/homebrew/opt/node@22/bin}
TEAM=${APPLE_TEAM_ID:-BT49H68QB4}
BUNDLE=${BURIDAN_BUNDLE_ID:-com.doyledit.buridan.smoke}
mkdir -p "$out/home"

echo "== prebuild (HOME=$out/home)"
env -i HOME="$out/home" PATH="$NODE_BIN:/usr/bin:/bin" EAS_PROJECT_ID="${EAS_PROJECT_ID:-}" \
  sh -c "echo HOME=\$HOME; cd '$here' && node scripts/prebuild-scratch.mjs '$out/prebuild'" > "$out/prebuild.log" 2>&1 || { tail -20 "$out/prebuild.log"; exit 1; }
echo "== pod install (HOME=$out/home)"
env -i HOME="$out/home" LANG=en_US.UTF-8 PATH="$NODE_BIN:/opt/homebrew/bin:/usr/bin:/bin" \
  sh -c "cd '$out/prebuild/ios' && pod install" > "$out/pod.log" 2>&1 || { tail -20 "$out/pod.log"; exit 1; }

cd "$out/prebuild/ios"
if [ "$mode" = compile ]; then
  echo "== compile for the device SDK, unsigned"
  NODE_ENV=production PATH="$NODE_BIN:$PATH" xcodebuild -workspace BuridanSmoke.xcworkspace -scheme BuridanSmoke \
    -configuration Release -destination 'generic/platform=iOS' -derivedDataPath "$out/dd" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO DEVELOPMENT_TEAM="$TEAM" build > "$out/build.log" 2>&1 \
    && echo "compile-only: PASS" || { tail -30 "$out/build.log"; exit 1; }
  exit 0
fi

xcrun devicectl list devices --json-output "$out/devices.json" >/dev/null 2>&1 || true
udid=$(python3 -I -c "
import json,sys
d=json.load(open('$out/devices.json'))['result']['devices']
c=[x for x in d if x.get('hardwareProperties',{}).get('platform')=='iOS' and x.get('connectionProperties',{}).get('tunnelState')!='unavailable']
print(c[0]['hardwareProperties']['udid'] if c else '')
" 2>/dev/null || true)
[ -n "$udid" ] || { echo "No connected iPhone found. Plug it in, unlock it, tap Trust."; exit 1; }
# The device id is not printed in full: it is an owner device identifier.
echo "== build, sign and install on device ending ...$(printf %s "$udid" | tail -c 4)"
NODE_ENV=production PATH="$NODE_BIN:$PATH" xcodebuild -workspace BuridanSmoke.xcworkspace -scheme BuridanSmoke \
  -configuration Release -destination "id=$udid" -derivedDataPath "$out/dd" -allowProvisioningUpdates \
  DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic build > "$out/build.log" 2>&1 || { tail -40 "$out/build.log"; exit 1; }
app="$out/dd/Build/Products/Release-iphoneos/BuridanSmoke.app"
xcrun devicectl device install app --device "$udid" "$app"
xcrun devicectl device process launch --device "$udid" "$BUNDLE" || echo "Installed. Launch it by hand (first launch needs Trust under VPN & Device Management)."
