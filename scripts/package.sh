#!/usr/bin/env bash
# package.sh — build release artifacts (web bundle / desktop binary)
# Usage: ./scripts/package.sh [web|desktop] [--bin-only|<tauri build args>]  (default: web)
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh package "$@"
