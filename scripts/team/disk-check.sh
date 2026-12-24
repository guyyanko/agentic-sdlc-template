#!/usr/bin/env bash
# Free-disk guard to run before any image build.
#
#   bash scripts/team/disk-check.sh               # prune the Docker build cache if low, then report
#   bash scripts/team/disk-check.sh --check-only  # never runs docker; says what it would do
#
# Free space below TEAM_DISK_PRUNE_GB (default 30): the build cache is pruned, oldest first
# (older than 24h, then 6h, then 1h) until free space is above it. It never touches images,
# containers or volumes. Still below TEAM_DISK_HOLD_GB (default 15): prints HOLD and exits 1.
#
# Free space comes from TEAM_FREE_GB (tests), else the macOS data volume
# (/System/Volumes/Data, where Docker Desktop keeps its disk) when it exists, else the repo root.
#
# Output (last line): OK free=<n>GB | LOW free=<n>GB (check-only, below the prune line) | HOLD free=<n>GB | HOLD free=unknown
set -euo pipefail

CHECK_ONLY=""
case "${1:-}" in
  --help|-h)
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  --check-only) CHECK_ONLY=1 ;;
  "") ;;
  *) echo "disk-check: unknown option $1 (try --help)" >&2; exit 2 ;;
esac

PRUNE_GB="${TEAM_DISK_PRUNE_GB:-30}"
HOLD_GB="${TEAM_DISK_HOLD_GB:-15}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

free_gb() {
  if [ -n "${TEAM_FREE_GB:-}" ]; then
    echo "$TEAM_FREE_GB"
    return
  fi
  local target="$ROOT"
  [ -d /System/Volumes/Data ] && target=/System/Volumes/Data
  df -Pk "$target" | awk 'NR==2{print int($4/1024/1024)}'
}

# A free-space value that is not a number (a failing df, a bad TEAM_FREE_GB) must hold, never pass:
# `[ abc -lt 30 ]` is an error, which would skip every guard below and print OK.
need_number() {
  case "$1" in
    ''|*[!0-9]*) echo "HOLD free=unknown"; exit 1 ;;
  esac
}

f="$(free_gb || true)"
need_number "$f"
if [ "$f" -lt "$PRUNE_GB" ]; then
  if [ -n "$CHECK_ONLY" ]; then
    echo "Would free the Docker build cache (24h, 6h, then 1h old) because free space is below ${PRUNE_GB}GB."
    if [ "$f" -lt "$HOLD_GB" ]; then echo "HOLD free=${f}GB"; exit 1; fi
    echo "LOW free=${f}GB"
    exit 0
  fi
  if command -v docker >/dev/null 2>&1; then
    for age in 24h 6h 1h; do
      docker builder prune -a -f --filter "until=$age" >/dev/null 2>&1 || true
      f="$(free_gb || true)"
      need_number "$f"
      [ "$f" -ge "$PRUNE_GB" ] && break
    done
  fi
fi
if [ "$f" -lt "$HOLD_GB" ]; then echo "HOLD free=${f}GB"; exit 1; fi
echo "OK free=${f}GB"
