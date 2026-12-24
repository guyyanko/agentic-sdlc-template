#!/usr/bin/env bash
# The throwaway Postgres that integration tests use, in its own container.
#
#   bash scripts/team/testpg.sh up      # create it if missing, start it if stopped, wait until ready
#   bash scripts/team/testpg.sh url     # print the value for TEST_DATABASE_URL (no Docker call)
#   bash scripts/team/testpg.sh status  # missing | stopped | running
#
# Container: project-build-testpg, or TEAM_TESTPG_NAME (postgres:17.12-bookworm), published on 127.0.0.1
# only, port TEAM_TESTPG_PORT (default 55443). It touches no other container and never stops this one.
set -euo pipefail

NAME="${TEAM_TESTPG_NAME:-project-build-testpg}"
IMAGE=postgres:17.12-bookworm
PORT="${TEAM_TESTPG_PORT:-55443}"
URL="postgres://app:app@127.0.0.1:${PORT}/app"

state() {
  docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || echo missing
}

case "${1:-}" in
  --help|-h|"")
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  url)
    echo "$URL"
    ;;
  status)
    case "$(state)" in
      true) echo "running" ;;
      false) echo "stopped" ;;
      *) echo "missing" ;;
    esac
    ;;
  up)
    case "$(state)" in
      true) ;;
      false) docker start "$NAME" >/dev/null ;;
      *)
        docker run -d --name "$NAME" --restart unless-stopped \
          -p "127.0.0.1:${PORT}:5432" \
          -e POSTGRES_USER=app -e POSTGRES_PASSWORD=app -e POSTGRES_DB=app \
          "$IMAGE" >/dev/null
        ;;
    esac
    tries=0
    until docker exec "$NAME" pg_isready -U app >/dev/null 2>&1; do
      tries=$((tries + 1))
      if [ "$tries" -ge "${TEAM_TESTPG_TRIES:-60}" ]; then
        echo "testpg: Postgres did not become ready in time" >&2
        exit 1
      fi
      sleep "${TEAM_TESTPG_SLEEP:-1}"
    done
    echo "$URL"
    ;;
  *)
    echo "testpg: unknown command $1 (try --help)" >&2
    exit 2
    ;;
esac
