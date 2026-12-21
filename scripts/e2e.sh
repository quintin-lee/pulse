#!/usr/bin/env bash
# e2e.sh — run Playwright Web E2E tests
# Usage: ./scripts/e2e.sh [playwright args...]
# Set PW_SERVER_MODE=preview to test against apps/web/dist.
# Silent by default; PULSE_SILENT=0 to see full output.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./scripts/run.sh e2e "$@"
