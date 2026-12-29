#!/usr/bin/env bash
# Runs one /build request unattended: one coordinator cycle per fresh `claude -p` session.
# Usage: scripts/build-loop.sh <request-id>      (like 20260105-sign-in)
# Needs the `claude` CLI and an existing request (created by `/build`, folder .build/requests/<id>/).
# Each cycle works from that folder and keeps its board.md true; this script only reads the local status each cycle leaves with `request.sh mark`.
# A request that is done, cancelled or handed over runs nothing. Any other status runs a cycle first, because
# a rerun usually means the person did what the request waited for (a Needs-you item, a go, a merged pull
# request) and the cycle looks at that. After each cycle: "pr_open" stops with exit 0 (prints the PR link),
# "done", "cancelled" and "handed_over" stop with exit 0, "needs_user" and "waiting_go" stop with exit 2
# (do the items in the request's needs-user.md and tick them, or read the plan; then rerun: a rerun after
# "waiting_go" is your go). Safe to stop and rerun.
# A large request's cycle follows ORCHESTRATE.md; the others follow the /build skill.
# TEAM_DRY_RUN=1 only prints the command. MAX_CYCLES (60), ORCHESTRATOR_MODEL (opus),
# TEAM_CLAUDE_BIN (claude).
set -euo pipefail
cd "$(dirname "$0")/.."

ID="${1:-}"
if [[ -z "$ID" || "$ID" == -* ]]; then
  echo "Usage: scripts/build-loop.sh <request-id>   (the id /build gave your request)" >&2
  exit 2
fi

MAX_CYCLES="${MAX_CYCLES:-60}"
MODEL="${ORCHESTRATOR_MODEL:-opus}"
CLAUDE_BIN="${TEAM_CLAUDE_BIN:-claude}"
DIR=".build/requests/$ID"

read_field() {
  awk -F= -v k="$1" '$1==k{print substr($0,length(k)+2)}' "$DIR/meta" 2>/dev/null | tail -1
}

SIZE="$(read_field size || true)"
# In -p mode nobody can answer: the cycle must park the request instead of asking.
LOOP_RULES="In loop mode never ask a question: if you need an answer or a go, write the block in $DIR/needs-user.md, mark the status and stop. First look at what the request was waiting for (unticked items in needs-user.md, whether the pull request is merged) and continue from there. If the status before this cycle was waiting_go, the person reran the loop to say go."
CYCLE="run exactly one cycle, then run bash scripts/team/request.sh mark $ID <status> with the status the request is in now, then stop."
if [[ "$SIZE" == "large" ]]; then
  PROMPT="Read ORCHESTRATE.md (read docs/process/ as its section 0 says: by section, never all of it), then run request $ID in loop mode: $CYCLE $LOOP_RULES"
else
  PROMPT="Read .claude/skills/build/SKILL.md (read docs/process/ as its section 2 says: by section, never all of it), then resume request $ID in loop mode: $CYCLE $LOOP_RULES"
fi

if [[ "${TEAM_DRY_RUN:-}" == "1" ]]; then
  echo "$CLAUDE_BIN -p --model \"$MODEL\" --permission-mode auto \"$PROMPT\""
  exit 0
fi

if [[ ! -d "$DIR" ]]; then
  echo "There is no request called $ID here. Start one with /build in Claude, or list them with: bash scripts/devflow/devflow.sh status" >&2
  exit 2
fi

read_status() {
  local s
  s="$(read_field status)"
  echo "${s:-running}"
}

# Statuses where nothing is left to run on this computer.
finished() {
  case "$1" in
    done)
      echo "Request $ID is done."
      exit 0 ;;
    cancelled)
      echo "Request $ID was cancelled, so there is nothing to run."
      exit 0 ;;
    handed_over)
      echo "Request $ID was handed to another builder, so there is nothing to run here."
      exit 0 ;;
  esac
}

# Decided only after a cycle, from the status the cycle left.
after_cycle() {
  finished "$1"
  case "$1" in
    pr_open)
      echo "The pull request is open: $(read_field pr). Read its Summary and click Squash and merge."
      exit 0 ;;
    waiting_go)
      echo "The plan is waiting for your go. Read the Summary of $DIR/plan.md. To say go, rerun this script."
      exit 2 ;;
    needs_user)
      echo "The request needs you. Open $DIR/needs-user.md, do its items and tick them, then rerun this script."
      exit 2 ;;
  esac
}

finished "$(read_status)"
for ((i = 1; i <= MAX_CYCLES; i++)); do
  echo "=== Cycle $i ==="
  "$CLAUDE_BIN" -p --model "$MODEL" --permission-mode auto "$PROMPT Status before this cycle: $(read_status)."
  after_cycle "$(read_status)"
done

echo "Stopped after $MAX_CYCLES cycles. Rerun to continue."
