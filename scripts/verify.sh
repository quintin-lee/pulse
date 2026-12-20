#!/usr/bin/env bash
# verify.sh — smart verification scoped to git-changed crates/web files
# Usage: ./scripts/verify.sh [--fix] [--full] [--changed]
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh verify "$@"
