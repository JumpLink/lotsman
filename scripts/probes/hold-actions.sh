#!/usr/bin/env bash
# The power-key hold, end to end on a private bus: start the GUI with the FAKE dictation engine
# (no microphone, no sound), activate `hold` / `hold-cancel` with `gapplication action`, and assert
# what the app logged. Run under headless-run, after `gjsify workspace lotsman-cli build:app`:
#   <werkstatt>/scripts/headless-run -- scripts/probes/hold-actions.sh
# Exits 1 on a failed case.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"
LOG="$TMP/app.log"
trap 'kill "${PID:-0}" 2>/dev/null; rm -rf "$TMP"' EXIT
LOTSMAN_APP_DICTATION=1 LOTSMAN_APP_AGENT=stand-in GSK_RENDERER=cairo \
  LOTSMAN_SESSIONS_FILE="$TMP/sessions.json" LOTSMAN_SETTINGS_FILE="$TMP/settings.json" \
  "$ROOT/node_modules/.bin/gjsify" run "$ROOT/app/dist/lotsman-app.gjs.mjs" >"$LOG" 2>&1 &
PID=$!
for _ in $(seq 1 100); do
  gapplication list 2>/dev/null | grep -q '^eu.jumplink.Lotsman$' && break
  sleep 0.3
done
sleep 2
fail=0
want() { grep -q -- "$1" "$LOG" && echo "ok   $2" || { echo "FAIL $2"; fail=1; }; }
count() { grep -c -- "$1" "$LOG"; }
act() { gapplication action eu.jumplink.Lotsman "$@"; sleep 1.5; }

act hold '(true, false)'
want 'lotsman: hold down' 'hold down is received'
want 'would record$' 'hold down starts the (fake) recorder'
act hold '(false, false)'
want 'lotsman: hold up' 'hold up is received'
want 'would stop recording' 'hold up stops and transcribes'
stops=$(count 'would stop recording')

act hold '(true, true)'
want 'hold down (phone locked)' 'a locked hold is received as locked'
act hold-cancel
want 'lotsman: hold cancelled' 'hold-cancel is received'
act hold '(false, true)'
[ "$(count 'would stop recording')" = "$stops" ] && echo "ok   cancel and a later up transcribe nothing" || { echo "FAIL cancel still transcribed"; fail=1; }
exit $fail
