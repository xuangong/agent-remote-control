#!/bin/bash
# Keep this entry point beside install.sh and scripts/controller/.
set -eu
root=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)
case "$#:${1-}" in
  0:|1:--apply|1:--resume) ;;
  1:-Apply) set -- --apply ;;
  *) echo 'Usage: ./reinstall-controller.sh [--apply|-Apply|--resume]' >&2; exit 2 ;;
esac
exec node "$root/scripts/controller/reinstall-mac.mjs" "$@"
