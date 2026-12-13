#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
PORT="${DEMO_PORT:-49273}"
VITE_DEMO_MODE=true npm run dev --workspace web -- --host 127.0.0.1 --port "$PORT" --strictPort >/tmp/strata-ia-vite.log 2>&1 &
VITE_PID=$!
trap 'kill "$VITE_PID" >/dev/null 2>&1 || true' EXIT
for _ in {1..30}; do
  if curl -fsS "http://127.0.0.1:$PORT/jobs" >/dev/null 2>&1; then break; fi
  sleep 1
done
DEMO_BASE_URL="http://127.0.0.1:$PORT" python3 web/test/ia_demo_e2e.py
