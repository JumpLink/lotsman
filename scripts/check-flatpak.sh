#!/usr/bin/env bash
# Does a Flatpak in one file install, start, and start the opencode it brings? Files up to 0.8.0 did none of it.
#
#   scripts/check-flatpak.sh eu.jumplink.Lotsman.flatpak
#
# Installs into a throwaway place and runs in a throwaway home: nothing of the person's is read or changed. The
# runtime comes from the system, or from Flathub. Sends no message to a model. Needs flatpak, dbus-run-session, xvfb-run.
set -euo pipefail
file=$(realpath "$1"); app=eu.jumplink.Lotsman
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

# Read through the link: an app with separate locales has the folder, but not what is in it.
out=$(run 30 sh -c 'for name in eu.jumplink.Lotsman lotsman; do test -s "/app/share/locale/de/LC_MESSAGES/$name.mo" || { echo "no $name.mo"; exit 1; }; done') ||
  fail "the German texts are missing" "$out"
echo "ok   the German texts are in it"

out=$(run 90 lotsman agents --check opencode:bundled) || fail "the shipped opencode does not start" "$out"
echo "ok   the shipped opencode starts and opens a session"

status=0
out=$(LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a dbus-run-session -- timeout 20 \
  flatpak --user run --env=GSK_RENDERER=cairo "$app" </dev/null 2>&1) || status=$?
[ "$status" -eq 124 ] || fail "the window ended by itself with $status" "$out"
! grep -qE 'JS ERROR|Typelib file for namespace|threw an exception' <<<"$out" || fail "the window reports an error" "$out"
echo "ok   the window starts and stays"
