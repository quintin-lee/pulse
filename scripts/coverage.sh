#!/usr/bin/env bash
# coverage.sh — run Rust coverage report and enforce tarpaulin.toml gate
# Usage: ./scripts/coverage.sh [--no-gate|--kernel] [tarpaulin args...]
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh coverage "$@"
