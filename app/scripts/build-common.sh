# Shared by android-build.sh and ios-sim-run.sh (sourced, POSIX sh). Not run on its own.
#
# Flags: --dev-relay   prebuild with BURIDAN_DEV_RELAY=1 (cleartext and local network exceptions)
#                      and bundle with EXPO_PUBLIC_BURIDAN_DEV_RELAY=1 and
#                      EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL (taken from the environment, required).
#        --dry-run     print what each stage would run (HOME and variable names, not values of the
#                      relay address) and run nothing.
# Without --dev-relay no BURIDAN_* or EXPO_PUBLIC_BURIDAN_* variable reaches any stage: every stage
# runs under `env -i` with an explicit list.

set -f # the relay address and other words are expanded unquoted below; no globbing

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
# the log and nothing of the caller's environment is inherited.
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
  # shellcheck disable=SC2086
  env -i $words sh -c "echo HOME=\$HOME; $cmd" >"$log" 2>&1 || {
    tail -40 "$log"
    die "$stage failed (log: $log)"
  }
  head -1 "$log"
}
