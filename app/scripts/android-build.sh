#!/bin/sh
# Builds the release APK on this Mac (no Expo cloud, no EAS).
#
#   app/scripts/android-build.sh [--dev-relay] [--dry-run] [outDir]
#
# outDir defaults to app/.scratch/android (git-ignored). Everything is written under it: a scratch
# HOME, a scratch copy of the workspace with the prebuilt android/ project, the Gradle user home,
# the Gradle build output and the final APK. app/android and app/ios are never created.
#
# Rules:
#  - Every stage runs as `env -i` with HOME=<outDir>/home, so npm, Expo and Gradle caches never
#    touch the real home. Gradle may fetch Maven and Google dependency artifacts and the wrapper
#    distribution into <outDir>/home/.gradle.
#  - Gradle must not download Android SDK components into the real SDK: sdkDownload=false. A missing
#    platform, build-tools, NDK or CMake fails the build; installing it is the owner's decision.
#  - NODE_ENV=production, arm64-v8a only, R8 and resource shrinking on.
#  - Signing: the debug keystore that Expo's template ships inside the generated project, or one
#    keytool makes inside the scratch build. No other signing material is used or printed.
#  - Without --dev-relay a release build fails if verify-backup.mjs finds a cleartext exception.
set -eu
APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=build-common.sh
. "$APP_DIR/scripts/build-common.sh"
parse_args "$@"
resolve_out "$APP_DIR/.scratch/android"

NODE_BIN=${NODE_BIN:-/opt/homebrew/opt/node@22/bin}
JAVA17=${JAVA17:-/opt/homebrew/opt/openjdk@17}
SDK=${ANDROID_HOME:-${HOME:-/nonexistent}/Library/Android/sdk}
PACKAGE=com.doyledit.buridan
[ "$DRY_RUN" = 1 ] || [ -d "$SDK/platforms" ] || die "Android SDK not found at $SDK"

PATH_NODE="$NODE_BIN:/usr/bin:/bin"
PATH_JAVA="$NODE_BIN:$JAVA17/bin:/usr/bin:/bin"

run_isolated "prebuild (android, scratch copy)" "$OUT/prebuild.log" \
  "HOME=$SCRATCH_HOME PATH=$PATH_NODE $PREBUILD_VARS" \
  "cd '$APP_DIR' && node scripts/prebuild-scratch.mjs '$OUT' --platform android"

# The generated project must carry the backup rules, and no cleartext exception unless --dev-relay.
verify_args="--android $WS_APP/android"
[ "$DEV_RELAY" = 1 ] && verify_args="--dev $verify_args"
echo "== verify-backup $verify_args"
if [ "$DRY_RUN" != 1 ]; then
  env -i HOME="$SCRATCH_HOME" PATH="$PATH_NODE" node "$APP_DIR/scripts/verify-backup.mjs" $verify_args ||
    die "verify-backup failed on the prebuild output"
fi

if [ "$DRY_RUN" != 1 ]; then
  echo "sdk.dir=$SDK" >"$WS_APP/android/local.properties"
  if [ ! -f "$WS_APP/android/app/debug.keystore" ]; then
    env -i HOME="$SCRATCH_HOME" PATH="$JAVA17/bin:/usr/bin:/bin" JAVA_HOME="$JAVA17" \
      keytool -genkeypair -keystore "$WS_APP/android/app/debug.keystore" -storepass android \
      -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
      -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1 || die "could not make a debug keystore"
  fi
fi

# The bundle step reads EXPO_PUBLIC_* from this environment; the dev relay values exist only here.
run_isolated "gradle assembleRelease (arm64-v8a, R8 on)" "$OUT/gradle.log" \
  "HOME=$SCRATCH_HOME GRADLE_USER_HOME=$SCRATCH_HOME/.gradle JAVA_HOME=$JAVA17 ANDROID_HOME=$SDK NODE_ENV=production PATH=$PATH_JAVA $BUNDLE_VARS" \
  "cd '$WS_APP/android' && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a -Pandroid.builder.sdkDownload=false -Pandroid.enableMinifyInReleaseBuilds=true -Pandroid.enableShrinkResourcesInReleaseBuilds=true --no-daemon; status=\$?; ./gradlew --stop >/dev/null 2>&1; exit \$status"

[ "$DRY_RUN" = 1 ] && { echo "dry run: nothing was run"; exit 0; }

apk_built=$WS_APP/android/app/build/outputs/apk/release/app-release.apk
[ -f "$apk_built" ] || die "no APK at $apk_built"
apk=$OUT/buridan.apk
cp "$apk_built" "$apk"

aapt=$(find "$SDK/build-tools" -maxdepth 2 -name aapt -type f 2>/dev/null | sort -V | tail -1)
[ -n "$aapt" ] || die "no aapt under $SDK/build-tools"
badging=$("$aapt" dump badging "$apk" | sed -n 1p)
case $badging in
  "package: name='$PACKAGE' "*) ;;
  *) die "unexpected package id: $badging" ;;
esac

# Merged manifest as built into the APK: the backup attributes and any cleartext attribute.
manifest=$("$aapt" dump xmltree "$apk" AndroidManifest.xml)
echo "== merged manifest, application attributes"
echo "$manifest" | grep -E 'allowBackup|dataExtractionRules|fullBackupContent|usesCleartextTraffic' || true
if [ "$DEV_RELAY" != 1 ] && echo "$manifest" | grep -q 'usesCleartextTraffic'; then
  die "the built manifest has usesCleartextTraffic without --dev-relay"
fi

echo "package: $badging"
echo "APK: $apk"
echo "SHA-256: $(shasum -a 256 "$apk" | cut -d' ' -f1)"
