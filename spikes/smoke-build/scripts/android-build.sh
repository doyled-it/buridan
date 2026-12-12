#!/bin/sh
# Builds the release APK on this Mac (no Expo cloud). Output path is printed at the end.
# usage: scripts/android-build.sh [outDir]      (default .scratch/android, git-ignored)
# Optional: GOOGLE_SERVICES_JSON=<path to google-services.json> (needed for push; never committed or printed).
#
# Rules this script follows:
#  - npm, expo and Gradle run with a scratch HOME (env -i), so their caches never touch the real home.
#  - Gradle must NOT download Android SDK components into the real SDK folder: android.builder.sdkDownload=false.
#    If a component is missing the build fails; installing it is a decision for the owner.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$here/.scratch/android}
NODE_BIN=${NODE_BIN:-/opt/homebrew/opt/node@22/bin}
JAVA17=${JAVA17:-/opt/homebrew/opt/openjdk@17}
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
mkdir -p "$out/home"
[ -d "$SDK/platforms" ] || { echo "Android SDK not found at $SDK"; exit 1; }

echo "== prebuild (HOME=$out/home)"
env -i HOME="$out/home" PATH="$NODE_BIN:/usr/bin:/bin" GOOGLE_SERVICES_JSON="${GOOGLE_SERVICES_JSON:-}" EAS_PROJECT_ID="${EAS_PROJECT_ID:-}" \
  sh -c "echo HOME=\$HOME; cd '$here' && node scripts/prebuild-scratch.mjs '$out/prebuild'" > "$out/prebuild.log" 2>&1 || { tail -20 "$out/prebuild.log"; exit 1; }
echo "sdk.dir=$SDK" > "$out/prebuild/android/local.properties"

echo "== gradle assembleRelease (arm64-v8a, HOME=$out/home)"
# EAS_PROJECT_ID is needed here too: Gradle re-reads app.config.ts when it embeds the app config (expo-constants).
env -i HOME="$out/home" GRADLE_USER_HOME="$out/home/.gradle" JAVA_HOME="$JAVA17" ANDROID_HOME="$SDK" NODE_ENV=production \
  EAS_PROJECT_ID="${EAS_PROJECT_ID:-}" \
  PATH="$NODE_BIN:$JAVA17/bin:/usr/bin:/bin" \
  sh -c "cd '$out/prebuild/android' && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a -Pandroid.builder.sdkDownload=false --no-daemon" \
  > "$out/gradle.log" 2>&1 || { tail -30 "$out/gradle.log"; exit 1; }
apk="$out/prebuild/android/app/build/outputs/apk/release/app-release.apk"
cp "$apk" "$out/buridan-smoke.apk"
echo "APK: $out/buridan-smoke.apk"
