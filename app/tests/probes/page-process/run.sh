#!/bin/sh
# One case of host.js in the headless compositor. HEADLESS_RUN names werkstatt's scripts/headless-run;
# CASILDA_ROOT is a folder with the unpacked casilda packages, only needed for --embed.
#   SIZE=900x700 SHOT=out.png ./run.sh stay --embed
here=$(dirname "$(readlink -f "$0")")
: "${HEADLESS_RUN:?path of scripts/headless-run}"
libs=${CASILDA_ROOT:-/nonexistent}/usr/lib64 # for our stand-in alone, not for the compositor
exec timeout "${TIMEOUT:-75}" nice -n 19 "$HEADLESS_RUN" --size "${SIZE:-1000x760}" --scale "${SCALE:-1}" \
  ${SHOT:+--window-shot "$SHOT"} -- \
  env GI_TYPELIB_PATH="$libs/girepository-1.0" LD_LIBRARY_PATH="$libs" gjs -m "$here/host.js" "$@"
