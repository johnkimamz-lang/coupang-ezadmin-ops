#!/usr/bin/env bash
set -euo pipefail

PROFILE_DIR="${COUPANG_CHROME_PROFILE:-/tmp/coupang-wing-cdp-profile}"
CDP_PORT="${CDP_PORT:-9333}"
ENTRY_URL="${1:-https://wing.coupang.com/}"

if [[ "${RESET_PROFILE:-0}" == "1" ]]; then
  for pid in $(pgrep -f "Google Chrome.*--user-data-dir=${PROFILE_DIR}" || true); do
    kill "$pid" || true
  done
  rm -rf "$PROFILE_DIR"
fi

mkdir -p "$PROFILE_DIR"

open -na "Google Chrome" --args \
  "--user-data-dir=${PROFILE_DIR}" \
  "--remote-debugging-port=${CDP_PORT}" \
  --no-first-run \
  --no-default-browser-check \
  --new-window "$ENTRY_URL"

echo "Started temporary Chrome profile:"
echo "  profile: $PROFILE_DIR"
echo "  cdp: http://127.0.0.1:${CDP_PORT}/json/list"
echo "  url: $ENTRY_URL"
