#!/usr/bin/env bash
# Code graph helper for the team. Portable bash (3.2+); needs node 24.
#   codegraph.sh ensure [<rev>]             start a background build of the graph at <rev> (default main)
#   codegraph.sh calls-since <UTC second>Z  count the graph tool calls logged since that time
# ensure returns at once and prints one RESULT line:
#   EXISTS | NO_SOURCES | LOCKFILE_DIFFERS | RUNNING | STARTED | BAD_REV | FAILED
# Exit codes: 0 ok, 1 refused or failed (the RESULT line says why), 2 usage.
usage() {
  cat <<'USAGE'
Usage: codegraph.sh <command> ...
  ensure [<rev>]             build the code graph at <rev> (default main) in the background; returns at once
  calls-since <time>         number of graph tool calls since <time> (UTC, like 2026-11-29T07:44:55Z)
USAGE
}

case "${1:-}" in
  -h|--help|help) usage; exit 0 ;;
  "") usage >&2; exit 2 ;;
esac

HERE=$(cd "$(dirname "$0")" && pwd)
exec node "$HERE/codegraph/ensure.ts" "$@"
