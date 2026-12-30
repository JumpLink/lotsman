#!/usr/bin/env bash
# The tests of the box in an installed Flatpak: the same hostile pages, with Flatpak's own box around them.
#
#   <headless compositor> packages/page/scripts/test-flatpak.sh
#
# Makes a small app with exactly the rights of Lotsman's manifest, installs it into a throwaway place and runs it in a
# throwaway home. Installs no runtime. What is missing here fails it: these tests cannot be skipped.
# Needs a session bus of its own (dbus-run-session, or the one of headless-run), $WAYLAND_DISPLAY, flatpak, the portal
# of Flatpak, jq, a systemd user manager and the runtime the manifest names.
set -euo pipefail
page=$(realpath "$(dirname "$0")/.."); manifest=$page/../../eu.jumplink.Lotsman.json; app=org.example.PageHost
fail() { echo "::error::$1"; exit 1; }
[ -n "${WAYLAND_DISPLAY:-}" ] || fail "NOTHING WAS TESTED: no Wayland display"
runtime=$(jq -r '.runtime + "//" + ."runtime-version"' "$manifest")
flatpak info "$runtime" >/dev/null 2>&1 || fail "NOTHING WAS TESTED: $runtime is not installed"

place=$(mktemp -d "${TMPDIR:-/var/tmp}/lotsman-page-flatpak.XXXXXX")
cleanup() { flatpak --user kill "$app" >/dev/null 2>&1 || true; rm -rf "$place"; }
trap cleanup EXIT
export FLATPAK_USER_DIR=$place/installation HOME=$place/home
unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME GI_TYPELIB_PATH LD_LIBRARY_PATH
mkdir -p "$HOME" "$FLATPAK_USER_DIR"

cd "$page"; to=$place/build/files/page
# The runtime stands for the SDK as well: nothing is compiled.
flatpak build-init "$place/build" "$app" "${runtime%//*}" "${runtime%//*}" "${runtime#*//}"
mkdir -p "$to/dist/tests" "$to/tests"
cp dist/lotsman-page-viewer.gjs.mjs dist/box-flatpak.gjs.mjs "$to/dist/"
cp dist/tests/{open-view,caller,over-window,shrink-view}.gjs.mjs "$to/dist/tests/"
cp -r tests/pages tests/programs "$to/tests/"
sed 's|gi://WebKit?version=6.0|gi://WebKit?version=0.1|g' dist/lotsman-page-viewer.gjs.mjs >"$to/dist/tests/no-webkit.gjs.mjs"
mapfile -t rights < <(jq -r '."finish-args"[]' "$manifest")
flatpak build-finish "$place/build" --command=gjs "${rights[@]}" >/dev/null
flatpak build-export "$place/repo" "$place/build" >/dev/null
flatpak --user install -y --noninteractive "$place/repo" "$app" >/dev/null
rm -rf "$place/build" "$place/repo"
# A key in the person's session, which the portal hands on when nobody stops it. Synthetic.
export PAGE_TEST_SECRET=SYNTHETIC-SECRET-TEXT
dbus-update-activation-environment PAGE_TEST_SECRET WAYLAND_DISPLAY FLATPAK_USER_DIR HOME

in_app() { timeout "$1" flatpak --user run --cwd=/app/page "${@:2}"; }

# First without the right to set a limit: the box alone is not enough, and the reason has to be the right one.
said=$(in_app 60 --no-talk-name=org.freedesktop.Flatpak "$app" -m dist/tests/caller.gjs.mjs \
  /app/page/dist/lotsman-page-viewer.gjs.mjs tests/pages/misbehave.html 2>/dev/null || true)
if [ "$said" != '{"why":"no-page","problem":"scope"}' ]; then
  # The words of Flatpak itself, which a page's reason does not have.
  in_app 30 --command=flatpak-spawn "$app" --verbose --sandbox --no-network --watch-bus --directory=/ \
    --sandbox-flag=share-display /usr/bin/true || true
  fail "without a limit it says: $said"
fi
echo "ok   without a limit there is no page, and it says why"

# Then whether the key does get in where nobody clears the environment: otherwise that test would prove nothing.
key=$(in_app 30 --command=flatpak-spawn "$app" --sandbox --directory=/ /usr/bin/printenv PAGE_TEST_SECRET 2>/dev/null || true)
[ "$key" = "$PAGE_TEST_SECRET" ] || fail "the portal has not the key the box is to be tried with"
echo "ok   the portal hands on the environment it has"

guards() { systemctl --user list-units --all --plain --no-legend 'lotsman-page-guard-*' | cut -d' ' -f1 | sort; }
before=$(guards)
in_app 240 "$app" -m dist/box-flatpak.gjs.mjs

# The first process of a Flatpak goes a moment after its program.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  left=$(systemctl --user list-units --all --plain --no-legend "app-flatpak-$app-*"; comm -13 <(echo "$before") <(guards))
  [ -n "$left" ] || break
  sleep 0.3
done
[ -z "$left" ] || fail "left behind on this computer: $left"
echo "ok   nothing is left"
