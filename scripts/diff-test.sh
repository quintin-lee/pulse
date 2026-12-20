#!/usr/bin/env bash
# diff-test.sh — differential test against ucsim_51
# Usage: ./scripts/diff-test.sh [file.c] [steps]
# Default: tests/firmware/alu_stress.c 5000
# Requires: sdcc + s51 (ucsim_51) on PATH.
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh diff "$@"
