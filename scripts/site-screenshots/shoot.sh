#!/usr/bin/env bash
# The website's screenshots, one after the other: shoot.sh <checkout of the release, built> [name pattern]
#
#   scripts/site-screenshots/shoot.sh /tmp/lotsman-v0.8.0            all of them
#   scripts/site-screenshots/shoot.sh /tmp/lotsman-v0.8.0 '*.de.*'   only the German ones
#
# HEADLESS_RUN names the program that runs a command on an invisible screen (docs/website.md). No network:
# the window gets a network namespace of its own.
set -euo pipefail
release="$(realpath "${1:?the built checkout of the release to show}")"
pattern="${2:-*}"
here="$(dirname "$(readlink -f "$0")")"
out="$here/../../docs/screenshots"
run="${HEADLESS_RUN:-$here/../../../../scripts/headless-run}"
natives="$(find "$release"/node_modules/@gjsify "$release"/node_modules/@atoll-os -maxdepth 3 -path "*/prebuilds/linux-*" -type d | paste -sd:)"
export LD_LIBRARY_PATH="$natives" GI_TYPELIB_PATH="$natives"
# The window looks for a speech provider; without this the bus starts an installed Flatpak one, which stays.
export XDG_DATA_DIRS=/usr/local/share:/usr/share
mkdir -p "$out"
# The window has no knob for its first size, so the phone pictures come from a copy that opens narrow.
bundle="$release/app/dist/lotsman-app.gjs.mjs"
narrow="$release/app/dist/lotsman-app.phone.gjs.mjs"
sed 's/defaultWidth:1024,defaultHeight:600/defaultWidth:360,defaultHeight:720/' "$bundle" >"$narrow"
if cmp -s "$bundle" "$narrow"; then
  echo "shoot.sh: the bundle has no 1024x600 window to make narrow" >&2
  exit 1
fi
for shot in conversation permission new-chat phone; do
  for lang in en de; do
    for scheme in light dark; do
      name="$shot.$lang.$scheme"
      # shellcheck disable=SC2053 # the pattern is one
      [[ $name == $pattern ]] || continue
      scene=$shot app=$bundle
      [ "$shot" = phone ] && scene=conversation app=$narrow
      args=(--size 2600x1800 --scale 2 --shot-delay 4 --shot-timeout 30 --window-shot "$out/$name.png")
      [ "$scheme" = dark ] && args+=(--dark)
      timeout -k 3 70 unshare --map-current-user --net "$run" "${args[@]}" -- \
        node "$here/run.mjs" "$scene" "$lang" "$app" </dev/null
    done
  done
done
