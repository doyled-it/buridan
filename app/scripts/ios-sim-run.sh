#!/bin/sh
# Builds the app for the iOS simulator and, if a simulator is booted, installs and launches it.
#
#   app/scripts/ios-sim-run.sh [--dev-relay] [--dry-run] [outDir]
#
# outDir defaults to app/.scratch/ios (git-ignored). The prebuilt ios/ project, the CocoaPods
# checkout and the Xcode derived data all live under it; app/ios is never created.
#
# Needs: Xcode with an installed iOS simulator runtime, Homebrew cocoapods, Node 22. Nothing is
# installed or downloaded for you: with no simulator runtime the script stops and says so.
#  - prebuild and `pod install` run as `env -i` with HOME=<outDir>/home (pod install fetches
#    CocoaPods specs and the prebuilt React Native and Hermes archives into that scratch HOME).
#  - xcodebuild builds the generic iOS Simulator destination with a scratch HOME and a scratch
#    derived-data folder. Signing is ad hoc ("-") with the team id in the build settings (not a
#    secret), so no account or profile is needed. The simulator calls below use the real HOME,
#    because the simulator devices live there and cannot be moved.
#  - Without --dev-relay a build fails if verify-backup.mjs finds NSAllowsLocalNetworking.
set -eu
APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=build-common.sh
. "$APP_DIR/scripts/build-common.sh"
parse_args "$@"
resolve_out "$APP_DIR/.scratch/ios"

NODE_BIN=${NODE_BIN:-/opt/homebrew/opt/node@22/bin}
TEAM=${APPLE_TEAM_ID:-BT49H68QB4}
BUNDLE_ID=com.doyledit.buridan
PODS_GEMS=$(ls -d /opt/homebrew/Cellar/cocoapods/*/libexec 2>/dev/null | tail -1 || true)

if [ "$DRY_RUN" != 1 ]; then
  xcrun simctl list runtimes available | grep -q 'iOS' ||
    die "no iOS simulator runtime is installed (installing one is a decision for the owner: xcodebuild -downloadPlatform iOS)"
  [ -n "$PODS_GEMS" ] || die "Homebrew cocoapods is not installed"
fi

PATH_NODE="$NODE_BIN:/usr/bin:/bin"
PATH_POD="$NODE_BIN:/opt/homebrew/bin:/usr/bin:/bin"

run_isolated "prebuild (ios, scratch copy)" "$OUT/prebuild.log" \
  "HOME=$SCRATCH_HOME PATH=$PATH_NODE $PREBUILD_VARS" \
  "cd '$APP_DIR' && node scripts/prebuild-scratch.mjs '$OUT' --platform ios"

verify_args="--ios $WS_APP/ios"
[ "$DEV_RELAY" = 1 ] && verify_args="--dev $verify_args"
echo "== verify-backup $verify_args"
if [ "$DRY_RUN" != 1 ]; then
  env -i HOME="$SCRATCH_HOME" PATH="$PATH_NODE" node "$APP_DIR/scripts/verify-backup.mjs" $verify_args ||
    die "verify-backup failed on the prebuild output"
fi

run_isolated "pod install" "$OUT/pod.log" \
  "HOME=$SCRATCH_HOME LANG=en_US.UTF-8 PATH=$PATH_POD" \
  "cd '$WS_APP/ios' && pod install"

if [ "$DRY_RUN" = 1 ]; then
  workspace=Buridan.xcworkspace
  scheme=Buridan
else
  workspace=$(cd "$WS_APP/ios" && find . -maxdepth 1 -name '*.xcworkspace' | sed 's#^\./##' | head -1)
  [ -n "$workspace" ] || die "no .xcworkspace in the generated ios project"
  scheme=${workspace%.xcworkspace}
fi

run_isolated "xcodebuild (Release, generic iOS Simulator, arm64)" "$OUT/xcodebuild.log" \
  "HOME=$SCRATCH_HOME NODE_ENV=production PATH=$PATH_POD $BUNDLE_VARS" \
  "cd '$WS_APP/ios' && xcodebuild -workspace $workspace -scheme $scheme -configuration Release -destination 'generic/platform=iOS Simulator' -derivedDataPath '$OUT/dd' ARCHS=arm64 ONLY_ACTIVE_ARCH=NO CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=$TEAM PROVISIONING_PROFILE_SPECIFIER="

[ "$DRY_RUN" = 1 ] && { echo "dry run: nothing was run"; exit 0; }

app=$(find "$OUT/dd/Build/Products/Release-iphonesimulator" -maxdepth 1 -name '*.app' | head -1)
[ -n "$app" ] || die "no .app under $OUT/dd"
echo "APP: $app"

udid=$(xcrun simctl list devices booted | sed -n 's/.*(\([0-9A-F-]\{36\}\)) (Booted).*/\1/p' | head -1)
if [ -z "$udid" ]; then
  echo "no simulator is booted: boot one (xcrun simctl boot <udid>) and run: xcrun simctl install booted '$app'"
  exit 0
fi
xcrun simctl install "$udid" "$app"
xcrun simctl launch "$udid" "$BUNDLE_ID"
echo "launched $BUNDLE_ID on $udid"
