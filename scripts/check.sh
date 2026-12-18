#!/usr/bin/env bash
# check.sh — run all checks (cargo check + clippy + fmt + tsc)
# Silent by default; PULSE_SILENT=0 to see full output.
set -uo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh check "$@"
