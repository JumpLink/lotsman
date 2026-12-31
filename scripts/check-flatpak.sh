#!/usr/bin/env bash
# Does a Flatpak in one file install, start, and start the opencode and the page viewer it brings? Files up to 0.8.0 did none of it.
#
#   scripts/check-flatpak.sh eu.jumplink.Lotsman.flatpak
#
# Installs into a throwaway place and runs in a throwaway home: nothing of the person's is read or changed. The
# runtime comes from the system, or from Flathub. Sends no message to a model. Needs flatpak, dbus-run-session, xvfb-run, node.
set -euo pipefail
file=$(realpath "$1"); here=$(dirname "$(realpath "$0")"); app=eu.jumplink.Lotsman
place=$(mktemp -d /var/tmp/lotsman-flatpak-check.XXXXXX)
cleanup() { flatpak --user kill "$app" >/dev/null 2>&1 || true; rm -rf "$place"; }
trap cleanup EXIT
export FLATPAK_USER_DIR=$place/flatpak HOME=$place/home
unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME LOTSMAN_PROFILE GI_TYPELIB_PATH LD_LIBRARY_PATH
mkdir -p "$HOME/work"; cd "$HOME/work"
fail() { echo "::error::$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | tail -n 25; exit 1; }
run() { dbus-run-session -- timeout "$1" flatpak --user run --command="$2" "$app" "${@:3}" </dev/null 2>&1; }

flatpak --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak --user install -y --noninteractive "$file" || fail "the file does not install"

out=$(run 60 lotsman agents --use opencode:bundled) || fail "the command line does not start" "$out"
grep -q '/app/lib/agents/opencode' <<<"$out" || fail "the shipped opencode is not found" "$out"
echo "ok   installs, and finds its opencode"

want=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$here/../app/package.json")
out=$(run 30 lotsman --version) || fail "it does not tell its version" "$out"
grep -qxF "$want" <<<"$out" || fail "it does not say that it is $want" "$out"
echo "ok   it knows its version"

# English with LANGUAGE, because a runtime installed for another language has no German locale. C.UTF-8 ignores it.
out=$(dbus-run-session -- timeout 30 flatpak --user run --env=LANG=en_US.UTF-8 --env=LANGUAGE=de --command=lotsman "$app" \
  --help </dev/null 2>&1) || fail "the command line does not start in German" "$out"
grep -q 'Sitzung' <<<"$out" || fail "it does not speak German" "$out"
echo "ok   it speaks German"

out=$(run 90 lotsman agents --check opencode:bundled) || fail "the shipped opencode does not start" "$out"
echo "ok   the shipped opencode starts and opens a session"

# An agent of this computer, outside the sandbox, starts Lotsman's tools by itself and has to be told how.
mkdir -p "$HOME/bin"
printf '#!/bin/sh\n[ "$1" = acp ] || exit 1\nexport LOTSMAN_STANDIN_DELAY_MS=0 LOTSMAN_STANDIN_CALLS=%s\nexec "%s" "%s"\n' \
  "'[[\"lotsman\",\"lotsman_status\",{}]]'" "$(command -v node)" "$here/stand-in-agent.mjs" >"$HOME/bin/opencode"
chmod +x "$HOME/bin/opencode"
out=$(SHELL=/bin/sh PATH=$HOME/bin:$PATH run 60 lotsman start hello --agent opencode) || fail "an agent outside does not start" "$out"
grep -qE '^lotsman_status: (Nothing is running|Nichts läuft)' <<<"$out" || fail "an agent outside does not get Lotsman's tools" "$out"
echo "ok   an agent outside has Lotsman's tools"

# The program that shows pages, in the box it gets (ADR 0066). A container has no user manager for the limit, so no page
# opens here; that is tested by packages/page/scripts/test-flatpak.sh.
out=$(run 60 sh -c 'flatpak-spawn --sandbox --no-network --directory=/ gjs -m /app/bin/lotsman-page-viewer.gjs.mjs') \
  || fail "the page viewer does not start" "$out"
grep -q '"event":"ready","instance":"[0-9]' <<<"$out" || fail "the page viewer finds no WebKitGTK, or not its box" "$out"
echo "ok   the page viewer starts in its box and finds WebKitGTK"

status=0
out=$(LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a dbus-run-session -- timeout 20 \
  flatpak --user run --env=GSK_RENDERER=cairo "$app" </dev/null 2>&1) || status=$?
[ "$status" -eq 124 ] || fail "the window ended by itself with $status" "$out"
! grep -qE 'JS ERROR|Typelib file for namespace|threw an exception' <<<"$out" || fail "the window reports an error" "$out"
echo "ok   the window starts and stays"
