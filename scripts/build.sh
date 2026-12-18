#!/usr/bin/env bash
# build.sh — release build of all crates
# Silent by default; PULSE_SILENT=0 to see full output.
set -uo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh build "$@"
