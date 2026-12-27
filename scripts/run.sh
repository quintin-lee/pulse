#!/usr/bin/env bash
# Pulse low-token build / check / lint / test / format / verify runner
#
# Usage:
#   scripts/run.sh <command> [args...]
#   PULSE_SILENT=0 scripts/run.sh <command> [args...]
#
# Commands:
#   check [--rust|--web|--fast] [cargo args...]   cargo check + clippy + fmt --check + tsc
#   lint [--rust|--web] [cargo args...]           cargo clippy + tsc
#   test [rust|web|e2e|all] [args...]             workspace/crate Rust tests, Vitest, and/or Playwright E2E
#   e2e [playwright args...]                      Playwright Web E2E tests (requires apps/web/src/wasm/)
#   coverage [--no-gate|--kernel] [tarpaulin args...]  Rust coverage report & gate via cargo-tarpaulin
#                                                (--kernel runs the instruction-path gate from tarpaulin-kernel.toml)
#   build [--debug|--release] [cargo args...]     build workspace or selected crate
#   format [--check]                              cargo fmt --all (or check only)
#   verify [--fix] [--full] [--changed]           smart verify scoped to git changes
#   wasm [args...]                                build pulse-wasm for web
#   diff [file.c] [steps]                         differential test vs ucsim_51
#   package [web|desktop]                         package web or desktop release artifact
#   all                                           check + test all + build
#
# Environment:
#   PULSE_SILENT=1      compact single-line OK + filtered failures (default: 1; 0 = raw output)
#   PULSE_MAX_LINES=40  max diagnostic lines printed on failure (default: 40)
#   PULSE_SHORT_DIAG=1  inject --message-format=short for cargo build/check/clippy (default: 1)
#   PULSE_LOG_DIR       directory where failed run logs are kept (default: $TMPDIR/pulse-agent-logs)

set -euo pipefail
cd "$(dirname "$0")/.."

SILENT="${PULSE_SILENT:-1}"
MAX_LINES="${PULSE_MAX_LINES:-40}"
SHORT_DIAG="${PULSE_SHORT_DIAG:-1}"
LOG_DIR="${PULSE_LOG_DIR:-${TMPDIR:-/tmp}/pulse-agent-logs}"

if [[ "$SILENT" == "1" ]]; then
  export NO_COLOR=1
  export CARGO_TERM_COLOR=never
  export CARGO_TERM_PROGRESS_WHEN=never
  export CLICOLOR=0
fi

usage() {
  sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}

if [[ $# -eq 0 ]]; then
  usage
fi

cmd="$1"
shift
case "$cmd" in
  check|lint|test|e2e|build|format|verify|wasm|diff|package|coverage|all) ;;
  -h|--help|help) usage ;;
  *)
    echo "unknown command: $cmd" >&2
    exit 2
    ;;
esac

now_ms() {
  local raw
  raw="$(date +%s%3N 2>/dev/null || true)"
  case "$raw" in
    ''|*[!0-9]*)
      echo $((SECONDS * 1000))
      ;;
    *)
      echo "$raw"
      ;;
  esac
}

fmt_elapsed() {
  local start_ms="$1"
  local end_ms="$2"
  local diff_ms=$((end_ms - start_ms))
  if [[ "$diff_ms" -lt 0 ]]; then
    diff_ms=0
  fi
  if [[ "$diff_ms" -lt 1000 ]]; then
    printf '%dms' "$diff_ms"
  else
    local tenths=$(((diff_ms + 50) / 100))
    printf '%d.%ds' $((tenths / 10)) $((tenths % 10))
  fi
}

prune_logs() {
  if [[ -d "$LOG_DIR" ]]; then
    (ls -1t "${LOG_DIR}"/*.log 2>/dev/null | awk 'NR>20' | xargs -r rm -f) || true
  fi
}

summarize_success() {
  local label="$1"
  local kind="$2"
  local elapsed="$3"
  local logfile="$4"
  local summary=""

  case "$kind" in
    cargo_test)
      summary="$(awk '
        /^test result: ok\./ {
          matched = 1
          for (i = 1; i <= NF; i++) {
            if ($i == "passed;") passed += $(i - 1)
            if ($i == "ignored;") ignored += $(i - 1)
          }
        }
        END {
          if (matched) {
            if (ignored > 0) printf "%d passed, %d ignored", passed, ignored
            else printf "%d passed", passed
          }
        }
      ' "$logfile")"
      ;;
    vitest)
      summary="$(sed -E 's/\x1B\[[0-9;]*[[:alpha:]]//g' "$logfile" | awk '
        /Test Files[[:space:]]+/ {
          for (i = 1; i <= NF; i++) {
            if ($i == "passed") files = $(i - 1)
          }
        }
        /^[[:space:]]*Tests[[:space:]]+/ {
          for (i = 1; i <= NF; i++) {
            if ($i == "passed") passed = $(i - 1)
            if ($i == "skipped") skipped = $(i - 1)
          }
        }
        END {
          if (files != "" || passed != "") {
            if (files == "") files = "0"
            if (passed == "") passed = "0"
            if (skipped + 0 > 0) printf "%s files, %s passed, %s skipped", files, passed, skipped
            else printf "%s files, %s passed", files, passed
          }
        }
      ')"
      ;;
    tarpaulin)
      summary="$(grep -E '^[0-9]+(\.[0-9]+)?% coverage, [0-9]+/[0-9]+ lines covered' "$logfile" | tail -n 1 || true)"
      ;;
    playwright)
      summary="$(sed -E 's/\x1B\[[0-9;]*[[:alpha:]]//g' "$logfile" | grep -E '[0-9]+ passed' | tail -n 1 | xargs || true)"
      ;;
  esac

  if [[ -n "$summary" ]]; then
    echo "OK ${label} (${summary}, ${elapsed})"
  else
    echo "OK ${label} (${elapsed})"
  fi
}

print_filtered_failure() {
  local kind="$1"
  local logfile="$2"
  local tmp_filtered
  tmp_filtered="$(mktemp "${LOG_DIR}/filtered-XXXXXX.tmp")"

  case "$kind" in
    fmt_check)
      grep -E '^Diff in ' "$logfile" >"$tmp_filtered" || true
      ;;
    cargo_test)
      if grep -qE '^failures:$' "$logfile"; then
        if grep -qE '^---- .* stdout ----$' "$logfile"; then
          awk '
            /^---- .* stdout ----$/ { found = 1 }
            found { print }
          ' "$logfile" >"$tmp_filtered"
        else
          awk '
            /^failures:$/ { found = 1 }
            found { print }
          ' "$logfile" >"$tmp_filtered"
        fi
      else
        grep -vE '^[[:space:]]*(Compiling|Checking|Downloading|Updating|Locking|Fresh|Blocking waiting for file lock|Finished|Running)[[:space:]]' "$logfile" >"$tmp_filtered" || true
      fi
      ;;
    cargo)
      grep -vE '^[[:space:]]*(Compiling|Checking|Downloading|Updating|Locking|Fresh|Blocking waiting for file lock|Finished)[[:space:]]' "$logfile" >"$tmp_filtered" || true
      ;;
    tsc)
      sed -E 's/\x1B\[[0-9;]*[[:alpha:]]//g' "$logfile" | grep -vE '^(> | ELIFECYCLE |$)' >"$tmp_filtered" || true
      ;;
    vitest|playwright|generic|fmt)
      sed -E 's/\x1B\[[0-9;]*[[:alpha:]]//g' "$logfile" | grep -vE '^(> |$)' >"$tmp_filtered" || true
      ;;
    tarpaulin)
      grep -E '([0-9]+(\.[0-9]+)?% coverage,|ERROR|FAIL|test .* \.\.\. FAILED|failures:|threshold|below|Error)' "$logfile" >"$tmp_filtered" || true
      if [[ ! -s "$tmp_filtered" ]]; then
        grep -vE '^[[:space:]]*(Compiling|Checking|Downloading|Updating|Locking|Fresh|Blocking waiting for file lock|Finished|Running|test .* \.\.\. ok)[[:space:]]' "$logfile" >"$tmp_filtered" || true
      fi
      ;;
  esac

  if [[ ! -s "$tmp_filtered" ]]; then
    cp "$logfile" "$tmp_filtered"
  fi

  local total_lines
  total_lines="$(wc -l <"$tmp_filtered" | tr -d ' ')"

  case "$kind" in
    vitest|playwright|generic)
      tail -n "$MAX_LINES" "$tmp_filtered" >&2
      ;;
    *)
      head -n "$MAX_LINES" "$tmp_filtered" >&2
      ;;
  esac

  if [[ "$total_lines" -gt "$MAX_LINES" ]]; then
    echo "... (truncated to ${MAX_LINES}/${total_lines} filtered lines; see full log)" >&2
  fi
  rm -f "$tmp_filtered"
}

run_step() {
  local label="$1"
  local kind="$2"
  shift 2

  if [[ "$SILENT" != "1" ]]; then
    "$@"
    return $?
  fi

  mkdir -p "$LOG_DIR"
  local safe_label="${label//[:\/ ]/-}"
  local logfile
  logfile="$(mktemp "${LOG_DIR}/${safe_label}-XXXXXX.log")"

  local start_ms end_ms elapsed rc
  start_ms="$(now_ms)"
  if "$@" >"$logfile" 2>&1; then
    rc=0
  else
    rc=$?
  fi
  end_ms="$(now_ms)"
  elapsed="$(fmt_elapsed "$start_ms" "$end_ms")"

  if [[ "$rc" -eq 0 ]]; then
    summarize_success "$label" "$kind" "$elapsed" "$logfile"
    rm -f "$logfile"
    return 0
  fi

  prune_logs
  echo "FAIL ${label} (exit ${rc}, ${elapsed}): $*" >&2
  print_filtered_failure "$kind" "$logfile"
  echo "full log: ${logfile}" >&2
  return "$rc"
}

has_pkg_arg() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      -p|--package|--package=*|--manifest-path|--manifest-path=*|--workspace)
        return 0
        ;;
    esac
  done
  return 1
}

has_msg_fmt_arg() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --message-format|--message-format=*)
        return 0
        ;;
    esac
  done
  return 1
}

ensure_node_modules() {
  if [[ ! -d node_modules ]]; then
    echo "FAIL web: node_modules missing; run pnpm install" >&2
    return 1
  fi
}

cargo_with_short_diag() {
  local subcmd="$1"
  shift
  if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]] && ! has_msg_fmt_arg "$@"; then
    cargo "$subcmd" --message-format=short "$@"
  else
    cargo "$subcmd" "$@"
  fi
}

cmd_check() {
  local only_rust=0 only_web=0 fast=0
  local cargo_args=()
  local arg
  for arg in "$@"; do
    case "$arg" in
      --rust) only_rust=1 ;;
      --web) only_web=1 ;;
      --fast) fast=1 ;;
      *) cargo_args+=("$arg") ;;
    esac
  done

  if [[ "$only_rust" -eq 1 && "$only_web" -eq 1 ]]; then
    echo "cannot combine --rust and --web" >&2
    exit 2
  fi

  local scope_args=()
  if ! has_pkg_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
    scope_args+=(--workspace)
  fi

  if [[ "$only_web" -eq 0 ]]; then
    if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]] && ! has_msg_fmt_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
      run_step check:cargo cargo cargo check --message-format=short ${scope_args[@]+"${scope_args[@]}"} ${cargo_args[@]+"${cargo_args[@]}"}
    else
      run_step check:cargo cargo cargo check ${scope_args[@]+"${scope_args[@]}"} ${cargo_args[@]+"${cargo_args[@]}"}
    fi

    if [[ "$fast" -eq 0 ]]; then
      if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]] && ! has_msg_fmt_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
        run_step check:clippy cargo cargo clippy --all-targets --message-format=short ${scope_args[@]+"${scope_args[@]}"} ${cargo_args[@]+"${cargo_args[@]}"} -- -D warnings
      else
        run_step check:clippy cargo cargo clippy --all-targets ${scope_args[@]+"${scope_args[@]}"} ${cargo_args[@]+"${cargo_args[@]}"} -- -D warnings
      fi
    fi

    run_step check:fmt fmt_check cargo fmt --all -- --check
  fi

  if [[ "$only_rust" -eq 0 ]] && ! has_pkg_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
    ensure_node_modules
    run_step check:tsc tsc pnpm --filter @pulse/web exec tsc --noEmit
  fi
}

cmd_lint() {
  local only_rust=0 only_web=0
  local cargo_args=()
  local arg
  for arg in "$@"; do
    case "$arg" in
      --rust) only_rust=1 ;;
      --web) only_web=1 ;;
      *) cargo_args+=("$arg") ;;
    esac
  done

  if [[ "$only_rust" -eq 1 && "$only_web" -eq 1 ]]; then
    echo "cannot combine --rust and --web" >&2
    exit 2
  fi

  local scope_args=()
  if ! has_pkg_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
    scope_args+=(--workspace)
  fi

  if [[ "$only_web" -eq 0 ]]; then
    if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]] && ! has_msg_fmt_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
      run_step lint:clippy cargo cargo clippy --all-targets --message-format=short ${scope_args[@]+"${scope_args[@]}"} ${cargo_args[@]+"${cargo_args[@]}"} -- -D warnings
    else
      run_step lint:clippy cargo cargo clippy --all-targets ${scope_args[@]+"${scope_args[@]}"} ${cargo_args[@]+"${cargo_args[@]}"} -- -D warnings
    fi
  fi

  if [[ "$only_rust" -eq 0 ]] && ! has_pkg_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
    ensure_node_modules
    run_step lint:tsc tsc pnpm --filter @pulse/web exec tsc --noEmit
  fi
}

run_web_tests() {
  ensure_node_modules
  if [[ $# -gt 0 ]]; then
    run_step test:web vitest pnpm --filter @pulse/web exec vitest run "$@"
  else
    run_step test:web vitest pnpm --filter @pulse/web test
  fi
}

run_rust_tests() {
  local scope_args=()
  if ! has_pkg_arg "$@"; then
    scope_args+=(--workspace)
  fi
  run_step test:rust cargo_test cargo test ${scope_args[@]+"${scope_args[@]}"} "$@"
}

run_e2e_tests() {
  ensure_node_modules
  if [[ ! -f apps/web/src/wasm/pulse_wasm_bg.wasm ]]; then
    echo "FAIL test:e2e: apps/web/src/wasm/pulse_wasm_bg.wasm missing; run pnpm build:wasm first" >&2
    return 1
  fi
  run_step test:e2e playwright pnpm --filter @pulse/web exec playwright test "$@"
}

cmd_e2e() {
  run_e2e_tests "$@"
}

cmd_test() {
  local mode="default"
  if [[ $# -gt 0 ]]; then
    case "$1" in
      rust|web|e2e|all)
        mode="$1"
        shift
        ;;
    esac
  fi

  case "$mode" in
    web)
      run_web_tests "$@"
      ;;
    e2e)
      run_e2e_tests "$@"
      ;;
    rust)
      run_rust_tests "$@"
      ;;
    all)
      run_rust_tests "$@"
      if [[ -d node_modules ]]; then
        run_web_tests
      fi
      ;;
    default)
      run_rust_tests "$@"
      if [[ $# -eq 0 && -d node_modules ]]; then
        run_web_tests
      fi
      ;;
  esac
}

cmd_build() {
  local release=1
  local cargo_args=()
  local arg
  local explicit_features=0
  local targets_desktop=0
  for arg in "$@"; do
    case "$arg" in
      --debug) release=0 ;;
      --release) release=1 ;;
      --features|--features=*|--no-default-features)
        explicit_features=1
        cargo_args+=("$arg")
        ;;
      pulse-desktop)
        targets_desktop=1
        cargo_args+=("$arg")
        ;;
      *) cargo_args+=("$arg") ;;
    esac
  done

  local build_args=()
  if [[ "$release" -eq 1 ]]; then
    build_args+=(--release)
  fi
  if ! has_pkg_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
    build_args+=(--workspace)
    targets_desktop=1
  fi
  if [[ "$targets_desktop" -eq 1 && "$explicit_features" -eq 0 ]]; then
    ensure_node_modules
    run_step build:desktop-ui generic pnpm --filter @pulse/desktop build
    build_args+=(--features pulse-desktop/custom-protocol)
  fi
  if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]] && ! has_msg_fmt_arg ${cargo_args[@]+"${cargo_args[@]}"}; then
    build_args+=(--message-format=short)
  fi

  run_step build:cargo cargo cargo build ${build_args[@]+"${build_args[@]}"} ${cargo_args[@]+"${cargo_args[@]}"}
}

cmd_format() {
  local check_only=0
  local arg
  for arg in "$@"; do
    case "$arg" in
      --check) check_only=1 ;;
      *)
        echo "unknown format option: $arg" >&2
        exit 2
        ;;
    esac
  done

  if [[ "$check_only" -eq 1 ]]; then
    run_step format:check fmt_check cargo fmt --all -- --check
  else
    run_step format fmt cargo fmt --all
  fi
}

cmd_wasm() {
  run_step wasm generic wasm-pack build crates/pulse-wasm --target web --out-dir ../../apps/web/src/wasm "$@"
}

cmd_diff() {
  local fw="${1:-tests/firmware/alu_stress.c}"
  local steps="${2:-5000}"
  run_step diff generic cargo run -p pulse-cli -- diff "$fw" "$steps"
}

cmd_package() {
  local target="${1:-web}"
  case "$target" in
    web)
      ensure_node_modules
      run_step package:web generic pnpm --filter @pulse/web build
      ;;
    desktop)
      shift || true
      ensure_node_modules
      if [[ "${1:-}" == "--bin-only" ]]; then
        run_step package:desktop-ui generic pnpm --filter @pulse/desktop build
        if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]]; then
          run_step package:desktop-bin cargo cargo build --release --message-format=short -p pulse-desktop --features custom-protocol
        else
          run_step package:desktop-bin cargo cargo build --release -p pulse-desktop --features custom-protocol
        fi
      else
        run_step package:desktop-bundle generic pnpm --filter @pulse/desktop tauri build "$@"
      fi
      ;;
    *)
      echo "unknown package target: $target (web|desktop)" >&2
      exit 2
      ;;
  esac
}

add_unique_crate() {
  local candidate="$1"
  local existing
  for existing in ${rust_crates[@]+"${rust_crates[@]}"}; do
    if [[ "$existing" == "$candidate" ]]; then
      return 0
    fi
  done
  rust_crates+=("$candidate")
}

cmd_verify() {
  local do_fix=0 full=0 changed_only=0
  local arg
  for arg in "$@"; do
    case "$arg" in
      --fix) do_fix=1 ;;
      --full) full=1 ;;
      --changed) changed_only=1 ;;
      *)
        echo "unknown verify option: $arg" >&2
        exit 2
        ;;
    esac
  done

  if [[ "$full" -eq 1 ]]; then
    if [[ "$do_fix" -eq 1 ]]; then
      cmd_format
    fi
    cmd_check
    cmd_test all
    return 0
  fi

  local changed_files
  changed_files="$({
    git diff --name-only 2>/dev/null || true
    git diff --cached --name-only 2>/dev/null || true
    git ls-files --others --exclude-standard 2>/dev/null || true
  } | sort -u)"

  local rust_all=0 web_changed=0
  rust_crates=()

  local path pkg
  while IFS= read -r path; do
    [[ -z "$path" ]] && continue
    case "$path" in
      Cargo.toml|Cargo.lock|crates/pulse-core/*|crates/pulse-sim/*)
        rust_all=1
        ;;
      crates/*)
        pkg="${path#crates/}"
        pkg="${pkg%%/*}"
        if [[ -n "$pkg" && -f "crates/${pkg}/Cargo.toml" ]]; then
          add_unique_crate "$pkg"
        fi
        ;;
      apps/desktop/src-tauri/*)
        add_unique_crate "pulse-desktop"
        ;;
      apps/web/*|apps/desktop/*|package.json|pnpm-lock.yaml)
        web_changed=1
        ;;
    esac
  done <<< "$changed_files"

  if [[ "$rust_all" -eq 0 && "${#rust_crates[@]}" -eq 0 && "$web_changed" -eq 0 ]]; then
    if [[ "$changed_only" -eq 1 ]]; then
      echo "OK verify (no code changes)"
      return 0
    fi
    cmd_check
    return 0
  fi

  if [[ "$do_fix" -eq 1 && ( "$rust_all" -eq 1 || "${#rust_crates[@]}" -gt 0 ) ]]; then
    cmd_format
  fi

  if [[ "$rust_all" -eq 1 ]]; then
    run_step check:fmt fmt_check cargo fmt --all -- --check
    if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]]; then
      run_step check:clippy cargo cargo clippy --workspace --all-targets --message-format=short -- -D warnings
    else
      run_step check:clippy cargo cargo clippy --workspace --all-targets -- -D warnings
    fi
    run_step test:rust cargo_test cargo test --workspace
  elif [[ "${#rust_crates[@]}" -gt 0 ]]; then
    local pkg_args=()
    local c
    for c in "${rust_crates[@]}"; do
      pkg_args+=(-p "$c")
    done
    run_step check:fmt fmt_check cargo fmt --all -- --check
    if [[ "$SILENT" == "1" && "$SHORT_DIAG" == "1" ]]; then
      run_step check:clippy cargo cargo clippy --all-targets "${pkg_args[@]}" --message-format=short -- -D warnings
    else
      run_step check:clippy cargo cargo clippy --all-targets "${pkg_args[@]}" -- -D warnings
    fi
    run_step test:rust cargo_test cargo test "${pkg_args[@]}"
  fi

  if [[ "$web_changed" -eq 1 && -d node_modules ]]; then
    run_step check:tsc tsc pnpm --filter @pulse/web exec tsc --noEmit
    run_web_tests
  fi
}

cmd_coverage() {
  if ! command -v cargo-tarpaulin >/dev/null 2>&1; then
    echo "cargo-tarpaulin not found; install via cargo install cargo-tarpaulin --locked" >&2
    return 1
  fi

  local no_gate=0
  local kernel=0
  local user_args=()
  local arg
  for arg in "$@"; do
    case "$arg" in
      --no-gate) no_gate=1 ;;
      --kernel) kernel=1 ;;
      *) user_args+=("$arg") ;;
    esac
  done

  if [[ "$kernel" -eq 1 ]]; then
    local k_args=(--config tarpaulin-kernel.toml)
    if [[ "$no_gate" -eq 1 ]]; then
      k_args+=(--fail-under 0)
    fi
    k_args+=(${user_args[@]+"${user_args[@]}"})
    run_step coverage-kernel tarpaulin cargo tarpaulin ${k_args[@]+"${k_args[@]}"}
    return 0
  fi

  local args=()
  if has_pkg_arg ${user_args[@]+"${user_args[@]}"}; then
    args+=(
      --ignore-config
      --engine llvm
      --ignore-tests
      --skip-clean
      --target-dir target/tarpaulin
      --output-dir target/tarpaulin/report
      --timeout 300
    )
  elif [[ "$no_gate" -eq 1 ]]; then
    args+=(
      --ignore-config
      --engine llvm
      --workspace
      --exclude pulse-desktop
      --exclude pulse-wasm
      --ignore-tests
      --skip-clean
      --target-dir target/tarpaulin
      --output-dir target/tarpaulin/report
      --timeout 300
      --out Stdout
      --out Html
      --out Lcov
      --out Xml
    )
  fi
  if [[ "$no_gate" -eq 1 ]]; then
    args+=(--fail-under 0)
  fi
  args+=(${user_args[@]+"${user_args[@]}"})

  run_step coverage tarpaulin cargo tarpaulin ${args[@]+"${args[@]}"}
}

cmd_all() {
  cmd_check
  cmd_test all
  cmd_build
}

case "$cmd" in
  check)   cmd_check "$@" ;;
  lint)    cmd_lint "$@" ;;
  test)    cmd_test "$@" ;;
  e2e)     cmd_e2e "$@" ;;
  build)   cmd_build "$@" ;;
  format)  cmd_format "$@" ;;
  verify)  cmd_verify "$@" ;;
  wasm)    cmd_wasm "$@" ;;
  diff)    cmd_diff "$@" ;;
  package)  cmd_package "$@" ;;
  coverage) cmd_coverage "$@" ;;
  all)      cmd_all ;;
esac
