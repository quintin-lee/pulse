#!/usr/bin/env bash
# test.sh — run Rust, Web, and/or E2E tests
# Usage: ./scripts/test.sh [rust|web|e2e|all] [args...]  e.g. ./scripts/test.sh -p pulse-arm-cm --lib
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh test "$@"
