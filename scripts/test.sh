#!/usr/bin/env bash
# test.sh — run Rust and/or Web tests
# Usage: ./scripts/test.sh [rust|web|all] [args...]  e.g. ./scripts/test.sh -p pulse-arm-cm --lib
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh test "$@"
