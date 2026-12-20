#!/usr/bin/env bash
# Pulse51 build / test / package / format runner
#
# Usage:
#   scripts/run.sh <command> [args...]
#   PULSE_SILENT=1 scripts/run.sh <command> [args...]
#
# Commands:
#   check                  cargo check + clippy + fmt --check + tsc --noEmit
#   test [args...]         cargo test --workspace [-- -p pulse51-core]
#   build [args...]        cargo build --release --workspace
#   diff [file.c] [steps]  differential test vs ucsim_51
#   package [web|desktop]  package the web or desktop app
#   format                 cargo fmt + pnpm format
#   all                    check + test + build + format (default)
#
# Silent mode (default for agent invocation):
#   PULSE_SILENT=1 scripts/run.sh <command>
#   stdout is suppressed; on success a single "OK" line is emitted on stdout.
#   stderr is always passed through.

set -uo pipefail
cd "$(dirname "$0")/.."

SILENT=${PULSE_SILENT:-1}

usage() {
  sed -n '2,22p' "$0" | sed 's/^#//; s/^ //'
  exit 2
}

if [[ $# -eq 0 ]]; then usage; fi

cmd="$1"; shift
case "$cmd" in
  check|test|build|diff|package|format|all) ;;
  -h|--help|help) usage ;;
  *) echo "unknown command: $cmd" >&2; exit 2 ;;
esac

# log file for silent-mode debugging; only created on failure
LOGFILE="$(mktemp "${TMPDIR:-/tmp}/pulse-run.XXXXXX")"
trap 'rm -f "$LOGFILE"' EXIT

run() {
  local rc
  if [[ "$SILENT" == "1" ]]; then
    "$@" &>"$LOGFILE"
    rc=$?
    if [[ $rc -ne 0 ]]; then
      echo "FAIL: $*" >&2
      tail -40 "$LOGFILE" >&2
    else
      echo "OK"
    fi
    return $rc
  else
    "$@"
  fi
}

check_rust() {
  run cargo check --workspace
  run cargo clippy --workspace -- -D warnings
  run cargo fmt --all -- --check
}

check_web() {
  if [[ ! -d node_modules ]]; then
    echo "node_modules missing; run pnpm install" >&2
    return 1
  fi
  run pnpm --filter @pulse51/web exec tsc --noEmit
}

cmd_check() {
  check_rust
  check_web
}

cmd_test() {
  run cargo test --workspace "$@"
  if [[ $# -eq 0 && -d node_modules ]]; then
    run pnpm --filter @pulse51/web test
  fi
}

cmd_build() {
  run cargo build --release --workspace
}

cmd_diff() {
  local fw steps
  fw="${1:-tests/firmware/alu_stress.c}"
  steps="${2:-5000}"
  run cargo run -p pulse51-cli -- diff "$fw" "$steps"
}

cmd_package() {
  local target="${1:-web}"
  case "$target" in
    web)
      run pnpm --filter @pulse51/web build
      ;;
    desktop)
      run pnpm --filter @pulse51/desktop build
      run cargo build --release -p pulse51-desktop --features custom-protocol
      ;;
    *)
      echo "unknown package target: $target (web|desktop)" >&2
      exit 2
      ;;
  esac
}

cmd_format() {
  run pnpm format
}

cmd_all() {
  check_rust
  check_web
  run cargo test --workspace
  cmd_build
  cmd_format
}

case "$cmd" in
  check) cmd_check ;;
  test)  cmd_test "$@" ;;
  build) cmd_build ;;
  diff)  cmd_diff "$@" ;;
  package) cmd_package "$@" ;;
  format) cmd_format ;;
  all)   cmd_all ;;
esac
