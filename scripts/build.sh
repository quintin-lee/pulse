#!/usr/bin/env bash
# build.sh — build Rust workspace or selected crate (release by default)
# Usage: ./scripts/build.sh [--debug|--release] [cargo args...]
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh build "$@"
