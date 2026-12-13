#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
export NEXTCAREER_E2E=1
export E2E_BASE_URL="${E2E_BASE_URL:-http://127.0.0.1:4187}"
export E2E_API_BASE="${E2E_API_BASE:-http://127.0.0.1:3001/api}"

curl -fsS "$E2E_API_BASE/inspirations" >/dev/null
npm run dev --workspace web -- --host 127.0.0.1 --port 4187 >/tmp/nextcareer-inspiration-e2e-vite.log 2>&1 &
VITE_PID=$!
cleanup() {
  kill "$VITE_PID" >/dev/null 2>&1 || true
}
trap cleanup EXIT

for _ in {1..30}; do
  if curl -fsS "$E2E_BASE_URL/inspirations" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
python3 web/test/inspiration_e2e.py
