#!/usr/bin/env bash
# check.sh — run checks (cargo check + clippy + fmt --check + tsc --noEmit)
# Usage: ./scripts/check.sh [--rust|--web|--fast] [cargo args...]
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh check "$@"
