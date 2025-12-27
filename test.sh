#!/usr/bin/env bash
set -euo pipefail

SERVER_URL="${SERVER_URL:-ws://localhost:3000}"
PYTHON="${PYTHON:-python3}"
AGENT_SET="${AGENT_SET:-dummy}"

if ! "$PYTHON" - <<'PY' >/dev/null 2>&1
import websockets  # noqa: F401
PY
then
  echo "Missing Python dependency 'websockets'."
  echo "Install with: $PYTHON -m pip install -r agents/requirements.txt"
  exit 1
fi

cleanup() {
  kill "${ALPHA_PID:-}" "${BRAVO_PID:-}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

case "$AGENT_SET" in
  alpha)
    "$PYTHON" agents/alpha.py "$SERVER_URL" Alpha &
    ALPHA_PID=$!
    "$PYTHON" agents/bravo.py "$SERVER_URL" Bravo &
    BRAVO_PID=$!
    ;;
  dummy)
    "$PYTHON" agents/dummy_one.py "$SERVER_URL" Dummy-One &
    ALPHA_PID=$!
    "$PYTHON" agents/dummy_two.py "$SERVER_URL" Dummy-Two &
    BRAVO_PID=$!
    ;;
  *)
    echo "Unknown AGENT_SET '$AGENT_SET' (use 'dummy' or 'alpha')."
    exit 1
    ;;
esac

wait "$ALPHA_PID" "$BRAVO_PID"
