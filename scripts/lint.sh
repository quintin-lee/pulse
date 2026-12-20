#!/usr/bin/env bash
# lint.sh — run clippy (-D warnings) + tsc (--noEmit)
# Usage: ./scripts/lint.sh [--rust|--web] [cargo args...]
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh lint "$@"
