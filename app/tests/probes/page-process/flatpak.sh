#!/bin/sh
# The same cases from inside a Flatpak with Lotsman's permissions, in an installation of its own under $WORK.
#   WORK=<empty folder> HEADLESS_RUN=… ./flatpak.sh hostile --box=flatpak --native
# Everything, the page too, is in ONE scope with 1 GB: the private bus has no systemd to give the page its own.
set -eu
here=$(dirname "$(readlink -f "$0")")
: "${WORK:?an empty folder}" "${HEADLESS_RUN:?path of scripts/headless-run}"
id=org.example.PageProcess
export FLATPAK_USER_DIR="$WORK/installation"
if [ ! -d "$FLATPAK_USER_DIR/app/$id" ] || [ -n "${REBUILD:-}" ]; then
  rm -rf "$WORK/build" "$WORK/repo" && mkdir -p "$FLATPAK_USER_DIR"
  flatpak build-init "$WORK/build" $id org.gnome.Sdk org.gnome.Platform 51
  mkdir -p "$WORK/build/files/page-process"
  cp -r "$here"/*.js "$here/lib" "$here/pages" "$WORK/build/files/page-process/"
  flatpak build-finish "$WORK/build" --socket=wayland --device=dri --share=network --share=ipc \
    --filesystem=host --talk-name=org.freedesktop.Flatpak --command=gjs
  flatpak build-export "$WORK/repo" "$WORK/build"
  flatpak install --user --noninteractive --reinstall "$WORK/repo" $id
fi
# A runtime folder without the person's display: the portal's default is `wayland-0`, their own session.
mkdir -p -m 700 "$WORK/run"
exec systemd-run --user --scope --quiet --collect -p MemoryMax=1G -p MemorySwapMax=0 \
  env -u WAYLAND_DISPLAY -u DISPLAY XDG_RUNTIME_DIR="$WORK/run" timeout "${TIMEOUT:-75}" nice -n 19 \
  "$HEADLESS_RUN" --size "${SIZE:-1000x760}" -- sh -c '
    dbus-update-activation-environment WAYLAND_DISPLAY FLATPAK_USER_DIR XDG_RUNTIME_DIR
    exec flatpak run --user '$id' -m /app/page-process/host.js "$@"' sh "$@"
