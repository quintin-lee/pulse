#!/usr/bin/env bash
# format.sh — format Rust code or check formatting (--check)
# Usage: ./scripts/format.sh [--check]
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh format "$@"
