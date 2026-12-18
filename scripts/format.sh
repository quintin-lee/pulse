#!/usr/bin/env bash
# format.sh — cargo fmt + pnpm format
# Silent by default; PULSE_SILENT=0 to see full output.
set -uo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh format
