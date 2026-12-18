#!/usr/bin/env bash
# test.sh — run cargo tests
# Usage: ./scripts/test.sh [args...] e.g. ./scripts/test.sh -p pulse51-core
# Silent by default; PULSE_SILENT=0 to see full output.
set -uo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh test "$@"
