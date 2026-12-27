#!/usr/bin/env bash
# The devflow command line. Portable bash (3.2+); needs Node 24.2 or newer.
#   devflow.sh --help
# Exit codes: 0 ok, 1 refused or failed, 2 usage.
# An exported CDPATH makes `cd` print the folder, which would end up in HERE.
unset CDPATH
HERE=$(cd "$(dirname "$0")" && pwd)
version=$(node --version 2>/dev/null)
version=${version#v}
major=${version%%.*}
rest=${version#*.}
minor=${rest%%.*}
if ! [ "${major:-0}" -gt 24 ] 2>/dev/null && ! { [ "${major:-0}" -eq 24 ] && [ "${minor:-0}" -ge 2 ]; } 2>/dev/null; then
  echo "FAILED devflow needs Node 24.2 or newer"
  exit 1
fi
exec node --disable-warning=ExperimentalWarning "$HERE/cli.ts" "$@"
