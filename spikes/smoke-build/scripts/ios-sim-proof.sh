#!/bin/sh
# Proves on the iOS SIMULATOR (no Apple account, no device): the share extension saves into the App Group
# container, reads the shared keychain item, and a pushed notification reaches the app.
# It does NOT prove real APNs delivery or device signing. See OWNER-CHECKLIST.md.
#
# Needs: Xcode with an iOS simulator runtime, Homebrew cocoapods and ruby, Node 22, `npm ci` done.
# usage: scripts/ios-sim-proof.sh [outDir]      (default .scratch/sim, git-ignored)
# npm and pod run with a scratch HOME (env -i); Xcode and the simulator need the real one.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$here/.scratch/sim}
mkdir -p "$out/home" /tmp/buridan-smoke-sim
rm -f /tmp/buridan-smoke-sim/ready.txt /tmp/buridan-smoke-sim/apptexts.txt /tmp/buridan-smoke-sim/pushtexts.txt
NODE_BIN=${NODE_BIN:-/opt/homebrew/opt/node@22/bin}
TEAM=${APPLE_TEAM_ID:-BT49H68QB4}
RUBY_BIN=${RUBY_BIN:-/opt/homebrew/opt/ruby/bin}
PODS_GEMS=$(ls -d /opt/homebrew/Cellar/cocoapods/*/libexec | tail -1)
udid=$(xcrun simctl list devices available | grep -m1 'iPhone 17 (' | sed 's/.*(\([0-9A-F-]\{36\}\)).*/\1/')
[ -n "$udid" ] || { echo "no iPhone 17 simulator found (install a runtime: xcodebuild -downloadPlatform iOS)"; exit 1; }

echo "== prebuild (HOME=$out/home)"
env -i HOME="$out/home" PATH="$NODE_BIN:/usr/bin:/bin" sh -c "echo HOME=\$HOME; cd '$here' && node scripts/prebuild-scratch.mjs '$out/prebuild'"
echo "== pod install (HOME=$out/home)"
env -i HOME="$out/home" LANG=en_US.UTF-8 PATH="$NODE_BIN:/opt/homebrew/bin:/usr/bin:/bin" sh -c "echo HOME=\$HOME; cd '$out/prebuild/ios' && pod install"
cp "$here/scripts/sim/ShareFlowUITests.swift" "$out/prebuild/ios/ShareFlowUITests.swift"
(cd "$out/prebuild/ios" && PATH="$RUBY_BIN:$PATH" GEM_PATH="$PODS_GEMS" ruby "$here/scripts/sim/add_ui_test_target.rb" BuridanSmoke.xcodeproj ShareFlowUITests.swift)

xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid" -b >/dev/null
# Also remove the app from the hyphenated ids used before 2026-12-09, or the share sheet lists two "Buridan Smoke".
for id in com.doyledit.buridan.smoke com.doyled-it.buridan.smoke; do xcrun simctl uninstall "$udid" "$id" 2>/dev/null || true; done
xcrun simctl openurl "$udid" https://example.com
sleep 3

# The real team id is used with ad hoc signing ("-") so entitlements carry BT49H68QB4.* (no account needed).
xb() {
  (cd "$out/prebuild/ios" && NODE_ENV=production PATH="$NODE_BIN:$PATH" xcodebuild \
    -workspace BuridanSmoke.xcworkspace -scheme BuridanSmoke -configuration Release \
    -destination "id=$udid" -derivedDataPath "$out/dd" \
    CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual \
    DEVELOPMENT_TEAM="$TEAM" PROVISIONING_PROFILE_SPECIFIER= "$@")
}
echo "== build for testing"
xb build-for-testing > "$out/build.log" 2>&1 || { tail -30 "$out/build.log"; exit 1; }
echo "== entitlements the simulator build carries"
find "$out/dd" \( -name 'BuridanSmoke.app-Simulated.xcent' -o -name 'expo-sharing-extension.appex-Simulated.xcent' \) | while read -r f; do
  echo "-- $(basename "$f")"; tr -d '\t\n' < "$f" | sed 's/.*<dict>//'; echo
done
echo "== share extension test"
xb test-without-building -only-testing:SmokeUITests/ShareFlowUITests/testShareFromSafariWritesInboxAndProbe > "$out/share-test.log" 2>&1 && echo "share test: PASS" || { echo "share test: FAIL (see $out/share-test.log)"; exit 1; }
sed -n '1,40p' /tmp/buridan-smoke-sim/apptexts.txt | grep -A1 -E "^(PASS|FAIL|WAITING)$" | grep -v '^--' | paste - - | sed -n 1,8p
echo "== push test (simctl push)"
cat > "$out/push.json" <<'JSON'
{"aps":{"alert":{"title":"Your move in Buridan","body":"Smoke test"},"sound":"default"}}
JSON
( until [ -f /tmp/buridan-smoke-sim/ready.txt ]; do sleep 1; done; sleep 4
  for _ in 1 2 3; do xcrun simctl push "$udid" com.doyledit.buridan.smoke "$out/push.json"; sleep 5; done ) &
xb test-without-building -only-testing:SmokeUITests/ShareFlowUITests/testPushArrivesWhileOpen > "$out/push-test.log" 2>&1 && echo "push test: PASS" || { echo "push test: FAIL (see $out/push-test.log)"; exit 1; }
wait
