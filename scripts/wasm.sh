#!/usr/bin/env bash
# wasm.sh — build pulse51-wasm to apps/web/src/wasm
# Usage: ./scripts/wasm.sh [wasm-pack args...]
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh wasm "$@"
