# Shared by android-build.sh and ios-sim-run.sh (sourced, POSIX sh). Not run on its own.
#
# Flags: --dev-relay   prebuild with BURIDAN_DEV_RELAY=1 (cleartext and local network exceptions)
#                      and bundle with EXPO_PUBLIC_BURIDAN_DEV_RELAY=1 and
#                      EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL (taken from the environment, required).
#        --dry-run     print what each stage would run (HOME and variable names, not values of the
#                      relay address) and run nothing.
# Without --dev-relay no BURIDAN_* or EXPO_PUBLIC_BURIDAN_* variable reaches any stage: every stage
# runs under `env -i` with an explicit list.
# EXPO_PUBLIC_RUNTIME_CHECK=1 in the caller's environment is forwarded to the bundle stages only
# (Gradle, xcodebuild: where Metro runs, and where metro.config.js reads it), never to prebuild. Only
# the exact value 1 is forwarded; anything else passes nothing. It is not a secret and stays visible
# in the stage log lines.

# pipefail where the shell has it (bash, zsh, dash 0.5.12+), so a failed stage in a pipeline is not masked.
# Globbing stays ON in the calling script: only the word lists in run_isolated turn it off, and back on.
if (set -o pipefail) 2>/dev/null; then set -o pipefail; fi

die() {
  echo "error: $*" >&2
  exit 1
}

parse_args() {
  DEV_RELAY=0
  DRY_RUN=0
  OUT=
  for arg in "$@"; do
    case $arg in
      --dev-relay) DEV_RELAY=1 ;;
      --dry-run) DRY_RUN=1 ;;
      --*) die "unknown option $arg (known: --dev-relay, --dry-run)" ;;
      *)
        [ -z "$OUT" ] || die "unexpected argument $arg"
        OUT=$arg
        ;;
    esac
  done
  PREBUILD_VARS=
  BUNDLE_VARS=
  if [ "$DEV_RELAY" = 1 ]; then
    url=${EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL:-}
    [ -n "$url" ] || die "--dev-relay needs EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL in the environment"
    case $url in
      *' '* | *'"'* | *"'"* | *'\'* | *'$'* | *'`'* | *'|'* | *';'* | *'&'*)
        die "EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL has a character this script will not pass on"
        ;;
    esac
    PREBUILD_VARS="BURIDAN_DEV_RELAY=1"
    BUNDLE_VARS="EXPO_PUBLIC_BURIDAN_DEV_RELAY=1 EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL=$url"
  fi
  if [ "${EXPO_PUBLIC_RUNTIME_CHECK:-}" = 1 ]; then
    BUNDLE_VARS="${BUNDLE_VARS:+$BUNDLE_VARS }EXPO_PUBLIC_RUNTIME_CHECK=1"
  fi
  # A signing or push secret file, if the owner ever supplies one, is passed by path only.
  # Its value is never read, printed or logged here. No stage needs it today.
  if [ -n "${GOOGLE_SERVICES_JSON:-}" ]; then
    PREBUILD_VARS="$PREBUILD_VARS GOOGLE_SERVICES_JSON=$GOOGLE_SERVICES_JSON"
  fi
}

# Makes OUT absolute and fills the shared paths. $1 is the default folder.
resolve_out() {
  [ -n "$OUT" ] || OUT=$1
  case $OUT in /*) ;; *) OUT=$PWD/$OUT ;; esac
  case $OUT in *' '*) die "the output folder must not contain spaces" ;; esac
  # Native folders live only under the scratch folder, never in the repository.
  case $OUT in
    "$APP_DIR/android" | "$APP_DIR/android/"* | "$APP_DIR/ios" | "$APP_DIR/ios/"*)
      die "the output folder must not be a native folder of the app"
      ;;
  esac
  SCRATCH_HOME=$OUT/home
  WS_APP=$OUT/ws/app
}

redact() {
  printf '%s' "$1" | sed 's#EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL=[^ ]*#EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL=<from the environment>#; s#GOOGLE_SERVICES_JSON=[^ ]*#GOOGLE_SERVICES_JSON=<from the environment>#'
}

# run_isolated <name> <log file> <env words> <shell command>
# Runs the command as `env -i <words> sh -c 'echo HOME=$HOME; <command>'`, so HOME comes first in
# the log and nothing of the caller's environment is inherited. The word list is expanded unquoted
# (values have no spaces), with globbing off for that one expansion only.
run_isolated() {
  stage=$1
  log=$2
  words=$3
  cmd=$4
  echo "== $stage"
  echo "   env -i $(redact "$words")"
  echo "   $cmd"
  [ "$DRY_RUN" = 1 ] && return 0
  mkdir -p "$(dirname "$log")"
  set -f
  # shellcheck disable=SC2086
  status=0
  env -i $words sh -c "echo HOME=\$HOME; $cmd" >"$log" 2>&1 || status=$?
  set +f
  # HOME is printed outside the tail, so a long failure cannot cut it off.
  head -1 "$log"
  if [ "$status" -ne 0 ]; then
    tail -n +2 "$log" | tail -40
    die "$stage failed (log: $log)"
  fi
}

# verify_backup <--android|--ios> <dir>: runs verify-backup.mjs on prebuild output, HOME printed first.
# Fails the build when the script finds a problem (its findings are printed).
verify_backup() {
  verify_flag=$1
  verify_dir=$2
  dev=
  [ "$DEV_RELAY" = 1 ] && dev="--dev "
  run_isolated "verify-backup $dev$verify_flag $verify_dir" "$OUT/verify-backup.log" \
    "HOME=$SCRATCH_HOME PATH=$PATH_NODE" \
    "node '$APP_DIR/scripts/verify-backup.mjs' $dev$verify_flag '$verify_dir'"
  [ "$DRY_RUN" = 1 ] || tail -n +2 "$OUT/verify-backup.log"
}

# check_built_manifest <aapt dump xmltree text of the built AndroidManifest.xml>
# The built (merged) manifest must have allowBackup false and both backup rule attributes, and no
# usesCleartextTraffic at all unless the build is --dev-relay. It must not contain the datatransport
# backend service (plugins/with-no-telemetry.js removes it).
check_built_manifest() {
  manifest_text=$1
  backup=$(printf '%s\n' "$manifest_text" | sed -n '/android:allowBackup/{p;q;}')
  case $backup in
    *'(type 0x12)0x0') ;;
    *) die "the built manifest does not have android:allowBackup=false (found: ${backup:-none})" ;;
  esac
  case $manifest_text in *'android:dataExtractionRules('*) ;; *) die "the built manifest has no android:dataExtractionRules" ;; esac
  case $manifest_text in *'android:fullBackupContent('*) ;; *) die "the built manifest has no android:fullBackupContent" ;; esac
  # ML Kit telemetry: datatransport finds its upload backend only through this service.
  case $manifest_text in
    *TransportBackendDiscovery*) die "the built manifest still has the datatransport backend service (TransportBackendDiscovery); ML Kit telemetry could be uploaded" ;;
  esac
  if [ "$DEV_RELAY" != 1 ]; then
    case $manifest_text in
      *usesCleartextTraffic*) die "the built manifest has usesCleartextTraffic without --dev-relay" ;;
    esac
  fi
}

# ios_preflight <PATH for pod>: stops, installing nothing, if there is no iOS simulator runtime or no
# CocoaPods. Overrides for tests: SIMCTL_CMD (default `xcrun simctl`), COCOAPODS_CELLAR.
ios_preflight() {
  runtimes=$(${SIMCTL_CMD:-xcrun simctl} list runtimes available 2>/dev/null) || runtimes=
  case $runtimes in
    *iOS*) ;;
    *) die "no iOS simulator runtime is installed (installing one is a decision for the owner: xcodebuild -downloadPlatform iOS)" ;;
  esac
  gems=
  for dir in "${COCOAPODS_CELLAR:-/opt/homebrew/Cellar/cocoapods}"/*/libexec; do
    [ -d "$dir" ] && gems=$dir
  done
  if [ -z "$gems" ] && ! PATH=$1 command -v pod >/dev/null 2>&1; then
    die "CocoaPods is not installed (no Homebrew cocoapods and no pod on the build PATH)"
  fi
}
