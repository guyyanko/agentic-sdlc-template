#!/usr/bin/env bash
# Machine load gate for the team: how many developers to run, and whether a merge may start.
# Usage: load.sh [devs|wait-merge|--help]
set -u

usage() {
  cat <<'USAGE'
Usage: load.sh [devs|wait-merge]
  (no args)   print: cores=<n> load1=<x> load5=<y> devs=<k> merge=go|wait full=<f> hold=<h>
  devs        print how many developers to run now (0 = none)
  wait-merge  return when the 1-minute load is below the hold limit; exit 1 after the wait limit
Env: TEAM_CORES, TEAM_LOADAVG ("<1m> <5m>"), TEAM_DEVS_DEFAULT, TEAM_DEVS_MAX,
     TEAM_LOAD_FULL_PER_CORE (6), TEAM_LOAD_HOLD_PER_CORE (15),
     TEAM_POLL_SEC (20), TEAM_WAIT_MAX_SEC (3600)
USAGE
}

cores_now() {
  if [ -n "${TEAM_CORES:-}" ]; then echo "$TEAM_CORES"; return; fi
  c=$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)
  case "$c" in ''|*[!0-9]*) c=$(sysctl -n hw.ncpu 2>/dev/null || true) ;; esac
  case "$c" in ''|*[!0-9]*) c=1 ;; esac
  echo "$c"
}

# Prints "<1m> <5m>".
loadavg_now() {
  if [ -n "${TEAM_LOADAVG:-}" ]; then echo "$TEAM_LOADAVG"; return; fi
  if [ -r /proc/loadavg ]; then awk '{print $1, $2}' /proc/loadavg; return; fi
  sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{print $1, $2}'
}

clamp() { # value lo hi
  v=$1
  [ "$v" -lt "$2" ] && v=$2
  [ "$v" -gt "$3" ] && v=$3
  echo "$v"
}

lt() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a<b)}'; }
gt() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a>b)}'; }

CORES=$(cores_now)
MODE=${1:-}
set -- $(loadavg_now)
LOAD1=${1:-0}
LOAD5=${2:-0}
DEFAULT_RAW=$(awk -v c="$CORES" 'BEGIN{printf "%d", c*0.4}')
MAX_RAW=$(awk -v c="$CORES" 'BEGIN{printf "%d", c*0.6}')
DEVS_DEFAULT=${TEAM_DEVS_DEFAULT:-$(clamp "$DEFAULT_RAW" 1 4)}
DEVS_MAX=${TEAM_DEVS_MAX:-$(clamp "$MAX_RAW" 1 6)}
FULL=$(awk -v c="$CORES" -v p="${TEAM_LOAD_FULL_PER_CORE:-6}" 'BEGIN{printf "%d", c*p}')
HOLD=$(awk -v c="$CORES" -v p="${TEAM_LOAD_HOLD_PER_CORE:-15}" 'BEGIN{printf "%d", c*p}')

devs_now() {
  if gt "$LOAD5" "$HOLD"; then echo 0
  elif lt "$LOAD5" "$FULL"; then echo "$DEVS_MAX"
  else echo "$DEVS_DEFAULT"; fi
}

case "$MODE" in
  -h|--help|help) usage; exit 0 ;;
  "")
    m=go; lt "$LOAD1" "$HOLD" || m=wait
    echo "cores=$CORES load1=$LOAD1 load5=$LOAD5 devs=$(devs_now) merge=$m full=$FULL hold=$HOLD"
    ;;
  devs) devs_now ;;
  wait-merge)
    max=${TEAM_WAIT_MAX_SEC:-3600}
    poll=${TEAM_POLL_SEC:-20}
    waited=0
    while :; do
      set -- $(loadavg_now)
      LOAD1=${1:-0}
      if lt "$LOAD1" "$HOLD"; then exit 0; fi
      if [ "$waited" -ge "$max" ]; then
        echo "The machine stayed too busy (load $LOAD1, limit $HOLD) for $max seconds, so the merge did not start. Try again later." >&2
        exit 1
      fi
      sleep "$poll"
      waited=$((waited + poll))
    done
    ;;
  *) usage >&2; exit 2 ;;
esac
