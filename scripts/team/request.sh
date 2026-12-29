#!/usr/bin/env bash
# Request git flow for /build: one branch build/<id> per request, ending as a pull request.
# A request's id is <yyyymmdd>-<slug>. All its files (request, board, plan, task briefs, reports, reviews,
# logs) are in .build/requests/<id>/ (git-ignored). This script does the git mechanics and keeps that folder.
# Several builders may share one GitHub repo, each from their own clone. So that each sees the others' work early,
# build/<id> is pushed as soon as it exists and again after every merged task; origin/main comes in by
# merging (never rebasing), so a push only needs force after `next`, and then only over our own last push.
# Team-wide claims (such as db-schema) are branches claim/<name> on origin: git accepts exactly one claimant.
# Portable bash (3.2+). Needs git and node, and gh for `pr`, `next` and `close`. Run it from the request's checkout.
# Exit codes: 0 ok; 1 refused or failed (a RESULT line says why); 2 a usage error or a bad argument, found before
# anything changed (a few, such as a bad slug, also print a RESULT line).

usage() {
  cat <<'USAGE'
Usage: request.sh <command> ...
  new <slug> [--kind K] [--size S]         start a request: branch build/<id> from origin/main, where <id> is
                                           today's date plus the slug (20260105-<slug>), pushed at once when there is
                                           an origin; refused when the branch exists here or on origin.
                                           K: feat bug-fix refactor security infra-deploy spike chore (feat)
                                           S: small medium large (small)
  integrate <id> <task> <branch> "<title>" [<task> <branch> "<title>" ...] [--keep]
                                           squash-merge finished task branches into build/<id>, one at a time,
                                           checked, then push build/<id>; <task> is the task's id in the plan (T1, or
                                           WP-101-T1 inside a work package) and ends the commit title; --keep keeps
                                           the task worktree (its report is copied either way)
  cleanup <id> <branch>... [--force]       copy the task's report out, then remove the task worktree and branch;
                                           never main or build/*; a worktree with uncommitted work is kept unless --force
  sync <id> [--from <branch>]              bring build/<id> up to date: merge origin/main (never rebase), check, push.
                                           A conflict on pnpm-lock.yaml alone is solved here; other conflicts are
                                           listed. --from: land a branch, made from build/<id>, where a developer ran
                                           `git merge origin/main` and solved the conflict
  pr <id> --title "<title>" --body-file <file> [--commit <full commit id>]
                                           merge origin/main if needed, check, push build/<id> only, open or update the PR.
                                           --commit: push that commit, or the checked merge of origin/main on it, and
                                           nothing else; refused (origin_ahead) when origin's build/<id> has commits it
                                           lacks, and (branch_moved, dirty) when the checkout is not that any more
  push <id>                                push build/<id> as it is (before a hand-over)
  claim <id> <name> [--release]            take, or give back, a team-wide claim such as db-schema (branch
                                           claim/<name> on origin; one holder at a time)
  overlap [<id>] [--files]                 the other builder's open build/* branches on origin, what each still changes,
                                           and the claims; with <id>, also the files this request changes too (SHARED)
  adopt <id> [--kind K] [--size S] [--again]
                                           take over a request another builder pushed: check out origin's build/<id>
                                           and make its local folder; --again takes back one this checkout handed over
  next <id>                                after the milestone PR merged: restart build/<id> from origin/main
                                           (prints OLD_TIP=<sha> for task branches still in flight)
  close <id> [--abandon | --no-pr | --handover]
                                           back to main (or detached at origin/main when another worktree has main)
                                           and drop the local branch. Default: the PR merged into main; refused when
                                           build/<id>, here or on origin, has commits that PR did not have and main
                                           does not have (a late merge of main that adds nothing is fine).
                                           --abandon: give up (an open PR is closed). --no-pr: a spike that ends
                                           with findings; any other kind is refused while build/<id> has commits main
                                           does not have. These three also delete origin's build/<id> and give back
                                           this request's claims.
                                           --handover: the other builder takes it; origin's build/<id> must hold
                                           exactly this checkout's tip, and stays.
  record-pass <id> <task>                  reviewer, in its own clean worktree after a passing pnpm check: record the tree
  mark <id> <status>                       note the request's local status (scripts/build-loop.sh reads it): triage
                                           planning waiting_go running needs_user verifying pr_open done cancelled
                                           handed_over
  status [<id>]                            list the requests of this checkout, or show one
Env: TEAM_CHECK_CMD, TEAM_CHECK_ATTEMPTS (2), TEAM_COMMIT_TRAILER, TEAM_POLL_SEC (20),
     TEAM_LOCK_TIMEOUT_SEC (7200), TEAM_DRY_RUN=1 (print pushes and PR commands instead of running them),
     TEAM_ALWAYS_CHECK=1 (never skip a check on a recorded tree),
     TEAM_LOCKFILE_CMD (rebuilds pnpm-lock.yaml in sync and pr; default pnpm install --lockfile-only),
     TEAM_CODEGRAPH (the code graph helper; default scripts/team/codegraph.sh),
     TEAM_TODAY (yyyymmdd; the date `new` puts in the id, for tests)
USAGE
}

HERE=$(cd "$(dirname "$0")" && pwd)
CG=${TEAM_CODEGRAPH:-$HERE/codegraph.sh}

res() { echo "RESULT $*"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
err() { echo "$*" >&2; }

ROOT=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$ROOT" ]; then
  case "${1:-}" in -h|--help|help|"") usage; exit 0 ;; esac
  err "Not inside a git checkout."
  exit 1
fi
cd "$ROOT" || exit 1

ID_RE='^[0-9]{8}-[a-z0-9][a-z0-9-]{1,40}$'
TASK_RE='^(WP-[0-9]{3}-)?T[0-9]+$'
SLUG_RE='^[a-z0-9][a-z0-9-]{1,40}$'
STATUS_RE='^(triage|planning|waiting_go|running|needs_user|verifying|pr_open|done|cancelled|handed_over)$'
TITLE_RE='^(feat|fix|docs|refactor|test|chore|perf|build|ci)(\([a-z0-9./-]+\))?!?: .+'
KIND_RE='^(feat|bug-fix|refactor|security|infra-deploy|spike|chore)$'
SIZE_RE='^(small|medium|large)$'
CLAIM_RE='^[a-z][a-z0-9-]*$'

req_dir() { echo "$ROOT/.build/requests/$1"; }
need_id() {
  if ! [[ "$1" =~ $ID_RE ]]; then
    err "Not a request id: '$1' (expected a date plus a slug, like 20260105-sign-in)."
    exit 2
  fi
}
need_task() {
  if ! [[ "$1" =~ $TASK_RE ]]; then
    err "A task id looks like T1, or WP-101-T1 inside a work package (got '$1')."
    exit 2
  fi
}
need_kind() {
  if ! [[ "$1" =~ $KIND_RE ]]; then
    err "--kind is one of: feat bug-fix refactor security infra-deploy spike chore (got '$1')."
    exit 2
  fi
}
need_size() {
  if ! [[ "$1" =~ $SIZE_RE ]]; then
    err "--size is one of: small medium large (got '$1')."
    exit 2
  fi
}
log_event() { # id text
  local d=""
  d=$(req_dir "$1")
  [ -d "$d" ] && echo "$(now) $2" >> "$d/log"
  return 0
}
has_origin() { git remote get-url origin >/dev/null 2>&1; }
dirty() { [ -n "$(git status --porcelain)" ]; }
cur_branch() { git rev-parse --abbrev-ref HEAD 2>/dev/null; }
dry() { [ "${TEAM_DRY_RUN:-}" = "1" ]; }
run() { # run a side-effecting command, or print it under TEAM_DRY_RUN=1
  if dry; then echo "DRY-RUN $*"; else "$@"; fi
}
# A task branch is a developer's branch: never main, never a request branch, never something git reads as an option.
task_branch_ok() {
  case "$1" in ''|main|build/*|-*) return 1 ;; esac
  return 0
}

# ---- meta: key=value lines in .build/requests/<id>/meta (machine-local) ----
meta_get() { # id key -> value or nothing
  local f=""
  f="$(req_dir "$1")/meta"
  [ -f "$f" ] || return 0
  awk -F= -v k="$2" '$1==k{print substr($0,length(k)+2)}' "$f" | tail -1
}
meta_set() { # id key value
  local f="" tmp=""
  f="$(req_dir "$1")/meta"
  [ -f "$f" ] || return 0
  tmp="$f.tmp.$$"
  awk -F= -v k="$2" '$1!=k' "$f" > "$tmp" && echo "$2=$3" >> "$tmp" && mv "$tmp" "$f"
}
jget() { # <key>: read JSON on stdin, print s[key]
  node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{let o={};try{o=JSON.parse(d)}catch(e){}const v=o[process.argv[1]];console.log(v==null?"":v)})' "$1"
}

wt_of() { # branch -> worktree path holding it
  git worktree list --porcelain | awk -v b="refs/heads/$1" '/^worktree /{w=substr($0,10)} $0=="branch "b{print w}'
}

run_check() { # logfile -> 0 when the check passes within the allowed attempts
  local logf=$1 attempts="" n=1
  mkdir -p "$(dirname "$logf")"
  : > "$logf"
  attempts=${TEAM_CHECK_ATTEMPTS:-2}
  while [ "$n" -le "$attempts" ]; do
    echo "=== attempt $n" >> "$logf"
    if bash -c "${TEAM_CHECK_CMD:-pnpm install --frozen-lockfile --prefer-offline && pnpm check}" >> "$logf" 2>&1; then
      return 0
    fi
    err "check attempt $n failed (log $logf)"
    n=$((n + 1))
  done
  return 1
}

# ---- checked trees: a tree that passed the check is never checked again ----
find_req_dir() { # id -> the request folder (the one holding meta) wherever the coordinator works; prints nothing when none
  local id=$1 d="" w="" line=""
  d="$ROOT/.build/requests/$id"
  if [ -f "$d/meta" ]; then echo "$d"; return 0; fi
  w=$(wt_of "build/$id")
  if [ -n "$w" ] && [ -f "$w/.build/requests/$id/meta" ]; then echo "$w/.build/requests/$id"; return 0; fi
  while IFS= read -r line; do
    case "$line" in
      "worktree "*)
        w=${line#worktree }
        if [ -f "$w/.build/requests/$id/meta" ]; then echo "$w/.build/requests/$id"; return 0; fi
        ;;
    esac
  done < <(git worktree list --porcelain)
  return 0
}
trees_file() { # id -> path of checked-trees in the request folder; prints nothing when there is no folder
  local d=""
  d=$(find_req_dir "$1")
  if [ -n "$d" ]; then echo "$d/checked-trees"; fi
  return 0
}
tree_checked() { # id tree -> 0 when the whole 40-character hash is the first word of a line of checked-trees
  local f=""
  [ "${TEAM_ALWAYS_CHECK:-}" = "1" ] && return 1
  [[ "$2" =~ ^[0-9a-f]{40}$ ]] || return 1
  f=$(trees_file "$1")
  [ -n "$f" ] || return 1
  [ -r "$f" ] || return 1
  # $2 is exactly 40 hex characters (checked above), so it is safe in a pattern; string match, anchored at line start.
  grep -qE "^$2([[:space:]]|\$)" "$f" 2>/dev/null
}
record_tree() { # id tree label
  local f=""
  f=$(trees_file "$1")
  [ -n "$f" ] || return 0
  echo "$2 $3 $(now)" >> "$f"
}

# ---- lock (one per clone, shared by every worktree of it; two clones on one machine do not share it) ----
LOCK_DIR=""
LOCK_HELD=0
lock_path() {
  local gd=""
  gd=$(git rev-parse --git-common-dir)
  gd=$(cd "$gd" && pwd)
  echo "$gd/team-integrate.lock"
}
older_than_a_minute() { [ -e "$1" ] && [ -n "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ]; }
proc_start() { ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//'; }
lock_owner() { # what the pid file says: "<pid>" on the first line, the process start time on the second
  cat "$LOCK_DIR/pid" 2>/dev/null
}
release_lock() {
  # Only a lock that is still ours: after a takeover another process may own the directory now.
  if [ "$LOCK_HELD" = 1 ] && [ -n "$LOCK_DIR" ] && [ "$(lock_owner | head -1)" = "$$" ]; then
    rm -rf "$LOCK_DIR"
  fi
  LOCK_HELD=0
}
lock_is_stale() { # owner-text -> 0 when its process is gone (or the pid now belongs to another process)
  local pid="" started=""
  pid=$(printf '%s\n' "$1" | head -1)
  started=$(printf '%s\n' "$1" | sed -n 2p)
  if [ -z "$pid" ]; then
    # A crash between mkdir and writing the pid leaves an empty file: stale once it is a minute old.
    older_than_a_minute "$LOCK_DIR"
    return
  fi
  kill -0 "$pid" 2>/dev/null || return 0
  # The lock lives in .git and survives a reboot, so its pid may belong to an unrelated process by now.
  [ -n "$started" ] && [ "$(proc_start "$pid")" != "$started" ]
}
acquire_lock() { # -> 0 got it, 1 timed out
  local poll="" max="" waited=0 owner=""
  LOCK_DIR=$(lock_path)
  poll=${TEAM_POLL_SEC:-20}
  max=${TEAM_LOCK_TIMEOUT_SEC:-7200}
  while :; do
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      printf '%s\n%s\n' "$$" "$(proc_start $$)" > "$LOCK_DIR/pid"
      LOCK_HELD=1
      return 0
    fi
    owner=$(lock_owner)
    if lock_is_stale "$owner"; then
      # A takeover that crashed would block every later one: a minute-old takeover mark is itself stale.
      if older_than_a_minute "$LOCK_DIR.takeover"; then rmdir "$LOCK_DIR.takeover" 2>/dev/null; fi
      # One waiter at a time takes over, and only the lock it judged stale: another waiter may have taken over
      # and made a fresh lock since we read the owner.
      if mkdir "$LOCK_DIR.takeover" 2>/dev/null; then
        if [ "$(lock_owner)" = "$owner" ]; then
          err "Taking over a stale lock from process $(printf '%s\n' "$owner" | head -1)."
          rm -rf "$LOCK_DIR"
        fi
        rmdir "$LOCK_DIR.takeover"
        continue
      fi
    fi
    if [ "$waited" -ge "$max" ]; then return 1; fi
    sleep "$poll"
    waited=$((waited + poll))
  done
}
trap release_lock EXIT

# ---- push: the only way build/<id> reaches origin ----
push_dir() { # id -> the request folder that keeps last-push (the coordinator's), or this checkout's .build/requests/<id>
  local d=""
  d=$(find_req_dir "$1")
  [ -n "$d" ] || d=$(req_dir "$1")
  echo "$d"
}
# push_branch <id>: push the local build/<id> to origin's refs/heads/build/<id> and nothing else.
# Returns 0 pushed (or already there), 1 failed, 2 diverged, 3 no origin. On success last-push holds the pushed sha.
# A remote branch that is not an ancestor of ours is replaced only when it holds exactly what this checkout pushed
# (or adopted) last time, with --force-with-lease on that sha; anything else, such as another builder's commit,
# is never overwritten.
push_branch() {
  local id=$1 dest="" lsha="" rsha="" out="" lp="" d="" lease="" cmd=()
  dest="refs/heads/build/$id"
  case "$dest" in refs/heads/build/?*) ;; *) err "Refusing to push to $dest."; return 1 ;; esac
  has_origin || return 3
  lsha=$(git rev-parse -q --verify "$dest") || { err "There is no local build/$id to push."; return 1; }
  out=$(git ls-remote --heads origin "$dest") || { err "Could not read origin's $dest."; return 1; }
  rsha=$(printf '%s\n' "$out" | awk '{print $1}' | head -1)
  d=$(push_dir "$id")
  if [ "$rsha" = "$lsha" ]; then
    dry || { [ -d "$d" ] && echo "$lsha" > "$d/last-push"; }
    return 0
  fi
  if [ -n "$rsha" ] && ! git merge-base --is-ancestor "$rsha" "$lsha" 2>/dev/null; then
    lp=$(cat "$d/last-push" 2>/dev/null)
    if [ "$rsha" != "$lp" ]; then
      err "origin's $dest has commits this checkout did not push. Fetch it and look before pushing."
      return 2
    fi
    lease="--force-with-lease=$dest:$rsha"
  fi
  cmd=(git push)
  [ -z "$lease" ] || cmd+=("$lease")
  cmd+=(-u origin "$dest:$dest")
  if dry; then
    echo "DRY-RUN ${cmd[*]}"
    return 0
  fi
  # No -q: git's own lines (and "forced update" when it is one) go to stderr, where the caller's log sees them.
  "${cmd[@]}" >&2 || return 1
  [ -d "$d" ] && echo "$lsha" > "$d/last-push"
  return 0
}
push_note() { # id rc -> the stderr note for a best-effort push that did not happen
  case "$2" in
    2) err "Note: build/$1 was not pushed: origin's copy has commits this checkout did not push (see: request.sh sync $1)." ;;
    3) ;;
    *) err "Note: build/$1 was not pushed this time; the next integrate, sync, push or pr pushes it." ;;
  esac
}

# push_commit <id> <sha>: push that commit, whatever the branch holds by now, with no force and no lease: git
# refuses when origin's build/<id> has moved on. Returns 0 pushed, 1 failed. On success last-push holds <sha>.
push_commit() {
  local id=$1 sha=$2 d=""
  if dry; then
    echo "DRY-RUN git push origin $sha:refs/heads/build/$id"
    return 0
  fi
  git push origin "$sha:refs/heads/build/$id" >&2 || return 1
  d=$(push_dir "$id")
  if [ -d "$d" ]; then echo "$sha" > "$d/last-push"; fi
  return 0
}

# ---- new ----
cmd_new() {
  local slug=${1:-} kind=feat size=small id="" branch="" dir="" base="" today="" out="" rc=0
  [ -n "$slug" ] || { usage >&2; exit 2; }
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --kind) [ $# -ge 2 ] || { usage >&2; exit 2; }; kind=$2; shift 2 ;;
      --size) [ $# -ge 2 ] || { usage >&2; exit 2; }; size=$2; shift 2 ;;
      *) usage >&2; exit 2 ;;
    esac
  done
  need_kind "$kind"
  need_size "$size"
  if ! [[ "$slug" =~ $SLUG_RE ]]; then
    res "$slug REFUSED bad_slug"
    err "A slug is 2 to 41 characters: lowercase letters, digits and dashes, starting with a letter or digit."
    exit 2
  fi
  today=${TEAM_TODAY:-$(date +%Y%m%d)}
  if ! [[ "$today" =~ ^[0-9]{8}$ ]]; then err "TEAM_TODAY looks like 20260105 (got '$today')."; exit 2; fi
  id="$today-$slug"
  branch="build/$id"
  dir=$(req_dir "$id")
  if dirty; then res "$id REFUSED dirty"; exit 1; fi
  if git rev-parse --verify -q "refs/heads/$branch" >/dev/null; then res "$id REFUSED branch_exists"; exit 1; fi
  if [ -e "$dir" ]; then res "$id REFUSED request_exists"; exit 1; fi
  if has_origin; then
    if ! git fetch -q origin "+refs/heads/main:refs/remotes/origin/main"; then res "$id FETCH_FAILED"; exit 1; fi
    # build/<id> on origin means someone already started this request.
    out=$(git ls-remote --heads origin "refs/heads/$branch") || { res "$id FETCH_FAILED"; exit 1; }
    if [ -n "$out" ]; then res "$id REFUSED branch_exists_on_origin"; exit 1; fi
    base=origin/main
  else
    base=main
  fi
  # --no-track: build/<id> must never pull from or push to main by a bare `git pull` / `git push`.
  if ! git switch -q --no-track -c "$branch" "$base"; then res "$id FAILED switch"; exit 1; fi
  mkdir -p "$dir/tasks" "$dir/reports" "$dir/reviews" "$dir/handoffs" "$dir/logs"
  {
    echo "id=$id"
    echo "kind=$kind"
    echo "size=$size"
    echo "branch=$branch"
    echo "status=triage"
    echo "created=$(now)"
  } > "$dir/meta"
  : > "$dir/resets"
  log_event "$id" "new kind=$kind size=$size base=$base"
  bash "$CG" ensure "$base" || true
  # Push the still-empty branch now: another builder's `overlap` sees the claim at once.
  if has_origin; then
    rc=0
    push_branch "$id" || rc=$?
    if [ "$rc" = 0 ]; then log_event "$id" "pushed"; else push_note "$id" "$rc"; fi
  fi
  echo "ID=$id"
  echo "BRANCH=$branch"
  echo "DIR=$dir"
}

# ---- cleanup ----
copy_reports() { # id worktree
  # A developer cannot write outside its worktree, so its report is in the worktree's own .build/requests/<id>/reports/.
  local id=$1 wt=$2 rep=""
  for rep in "$wt/.build/requests/$id"/reports/*.md; do
    [ -f "$rep" ] || continue
    mkdir -p "$(req_dir "$id")/reports"
    cp "$rep" "$(req_dir "$id")/reports/" && echo "copied report $(basename "$rep")"
  done
  return 0
}
cleanup_one() { # id branch force
  local id=$1 br=$2 force=${3:-0} wt=""
  if ! task_branch_ok "$br"; then
    echo "skipped $br: not a task branch"
    return 0
  fi
  wt=$(wt_of "$br")
  if [ -n "$wt" ] && [ "$wt" = "$ROOT" ]; then
    echo "skipped $br: it is the current checkout"
    return 0
  fi
  if [ -n "$wt" ]; then
    # Copy the report before anything else, so it survives even when the worktree stays.
    copy_reports "$id" "$wt"
    # -f -f below would throw away uncommitted and untracked work: keep such a worktree (and its branch).
    if [ "$force" != 1 ] && [ -n "$(git -C "$wt" status --porcelain 2>/dev/null)" ]; then
      echo "skipped $br: its worktree has uncommitted work"
      return 0
    fi
    if git worktree remove -f -f "$wt"; then echo "removed worktree $wt"; fi
  fi
  if git rev-parse --verify -q "refs/heads/$br" >/dev/null; then
    if git branch -D "$br" >/dev/null 2>&1; then echo "deleted branch $br"; fi
  fi
  return 0
}
cmd_cleanup() {
  local id="" force=0 x="" brs=()
  [ $# -ge 2 ] || { usage >&2; exit 2; }
  id=$1; shift
  need_id "$id"
  for x in "$@"; do
    if [ "$x" = "--force" ]; then force=1; else brs+=("$x"); fi
  done
  [ "${#brs[@]}" -gt 0 ] || { usage >&2; exit 2; }
  for x in "${brs[@]}"; do cleanup_one "$id" "$x" "$force"; done
}

# ---- integrate ----
unsquash() { # branch: take the squash back out of the index and the files; an unstaged edit stays
  git reset --merge -q 2>/dev/null && return 0
  err "The merge of $1 is still staged here: an uncommitted edit is in a file it changed. Copy that edit outside the checkout, run: git checkout -- <file>; then: git reset --merge"
}
# After a failed check: take the squash commit <sha> off build/<id>, and only it. Commits made on top of it and
# uncommitted edits stay; when that cannot be done, nothing changes and stderr says what to do.
undo_squash() { # id pre sha
  local rb="build/$1"
  if ! git merge-base --is-ancestor "$3" "refs/heads/$rb" 2>/dev/null; then
    err "$rb no longer has $3, the merge that failed the check, so nothing was changed. Look at git log before going on."
    return 0
  fi
  if [ "$(cur_branch)" = "$rb" ]; then
    if [ "$(git rev-parse HEAD)" = "$3" ]; then
      git reset --keep -q "$2" && return 0
    elif [ -z "$(git rev-list --merges "$3..HEAD")" ]; then
      git rebase -q --no-autostash --no-update-refs --onto "$2" "$3" >/dev/null 2>&1 && return 0
      git rebase --abort >/dev/null 2>&1
    fi
  fi
  err "The failed merge $3 is still on $rb; nothing was thrown away. Once edits are committed or put aside, run on $rb: git rebase --onto $2 $3"
}
integrate_one() { # id task branch title keep -> 0 merged, 1 not
  local id=$1 tn=$2 br=$3 title=$4 keep=$5 rb="" tag="" ok=1
  rb="build/$id"
  tag="$id/$tn"
  if ! task_branch_ok "$br"; then res "$tag REFUSED not_a_task_branch"; return 1; fi
  if [ "$(cur_branch)" != "$rb" ]; then res "$tag REFUSED not_on_request_branch"; return 1; fi
  if dirty; then res "$tag REFUSED dirty"; return 1; fi
  if ! git rev-parse --verify -q "refs/heads/$br" >/dev/null; then res "$tag REFUSED no_such_branch"; return 1; fi
  if ! acquire_lock; then res "$tag LOCK_TIMEOUT"; return 1; fi
  integrate_locked "$id" "$tn" "$br" "$title" "$keep" || ok=0
  release_lock
  [ "$ok" = 1 ]
}
integrate_locked() {
  local id=$1 tn=$2 br=$3 title=$4 keep=$5 rb="" tag="" dir="" pre="" sha="" wt="" clean_title="" msg="" logf="" tree="" note="" rc=0
  rb="build/$id"
  tag="$id/$tn"
  dir=$(req_dir "$id")
  # The state may have changed while we waited for the lock.
  if [ "$(cur_branch)" != "$rb" ] || dirty; then res "$tag REFUSED dirty"; return 1; fi
  # Guard: no git-ignored working notes in the diff.
  if [ -n "$(git diff --name-only -z "refs/heads/$rb...refs/heads/$br" -- .build | tr '\0' 'x')" ]; then
    res "$tag REFUSED build_files"
    return 1
  fi
  # Guard: the merge-reset trap.
  if [ -f "$dir/resets" ]; then
    while read -r sha; do
      [ -n "$sha" ] || continue
      # One still on build/<id> (a failed merge that was left there) is part of every new branch: not a trap.
      if git merge-base --is-ancestor "$sha" "refs/heads/$br" 2>/dev/null \
        && ! git merge-base --is-ancestor "$sha" "refs/heads/$rb" 2>/dev/null; then
        res "$tag REFUSED reset_trap $sha"
        wt=$(wt_of "$br")
        echo "fix: git -C ${wt:-<worktree of $br>} rebase --onto $rb $sha"
        return 1
      fi
    done < "$dir/resets"
  fi
  err "Commits to merge from $br:"
  git log --oneline "refs/heads/$rb..refs/heads/$br" >&2
  bash "$HERE/load.sh" wait-merge || { res "$tag LOAD_TIMEOUT"; return 1; }
  # That wait can take minutes: look again.
  if [ "$(cur_branch)" != "$rb" ] || dirty; then res "$tag REFUSED dirty"; return 1; fi
  if ! git merge --squash "refs/heads/$br" >/dev/null 2>&1; then
    unsquash "$br"
    res "$tag CONFLICT"
    return 1
  fi
  if git diff --cached --quiet; then
    unsquash "$br"
    res "$tag NOTHING"
    return 1
  fi
  clean_title=$(printf '%s' "$title" | sed -E 's/ \[[^]]*\]$//')
  msg="$clean_title [$tn]"
  if [ -n "${TEAM_COMMIT_TRAILER:-}" ]; then
    msg="$msg

$TEAM_COMMIT_TRAILER"
  fi
  if ! git commit -q -m "$msg"; then
    unsquash "$br"
    res "$tag COMMIT_FAILED"
    return 1
  fi
  sha=$(git rev-parse HEAD)
  # The parent, not what HEAD was before the merge: a commit made between the two must stay.
  pre=$(git rev-parse "$sha^")
  logf="$dir/logs/integrate-$tn.log"
  tree=$(git rev-parse "HEAD^{tree}")
  if tree_checked "$id" "$tree"; then
    log_event "$id" "integrate $tn check_skipped $tree"
    note=" (check skipped: tree checked in review)"
  else
    if ! run_check "$logf"; then
      echo "$sha" >> "$dir/resets"
      undo_squash "$id" "$pre" "$sha"
      log_event "$id" "integrate $tn check_failed $sha"
      res "$tag CHECK_FAILED $logf"
      return 1
    fi
    record_tree "$id" "$tree" "integrate-$tn"
  fi
  log_event "$id" "integrate $tn merged $sha"
  res "$tag MERGED $(git rev-parse --short "$sha")$note"
  # The report is copied on every merge; cleanup (below, or later for --keep) copies it again, harmlessly.
  if [ "$keep" = 1 ]; then
    wt=$(wt_of "$br")
    [ -z "$wt" ] || copy_reports "$id" "$wt"
  else
    cleanup_one "$id" "$br" 0
  fi
  # Best effort: another builder's `overlap` sees this request's real files within minutes of each merge.
  if has_origin; then
    rc=0
    push_branch "$id" || rc=$?
    if [ "$rc" = 0 ]; then
      dry || echo "pushed build/$id"
    else
      push_note "$id" "$rc"
    fi
  fi
  return 0
}
cmd_integrate() {
  local id=${1:-} keep=0 x="" args=() nargs=0 rc=0 i=0
  [ -n "$id" ] || { usage >&2; exit 2; }
  need_id "$id"
  shift
  for x in "$@"; do
    if [ "$x" = "--keep" ]; then keep=1; else args+=("$x"); fi
  done
  nargs=${#args[@]}
  if [ "$nargs" -eq 0 ] || [ $((nargs % 3)) -ne 0 ]; then usage >&2; exit 2; fi
  # Every triple is checked before anything merges: exit 2 always means nothing changed.
  i=0
  while [ "$i" -lt "$nargs" ]; do
    need_task "${args[$i]}"
    i=$((i + 3))
  done
  i=0
  while [ "$i" -lt "$nargs" ]; do
    integrate_one "$id" "${args[$i]}" "${args[$((i + 1))]}" "${args[$((i + 2))]}" "$keep" || rc=1
    i=$((i + 3))
  done
  exit $rc
}

# ---- bringing origin/main in: shared by sync and pr ----
RSHA=""
fetch_remote() { # id with_main -> fetch origin's build/<id> (and main when with_main=1); sets RSHA; 1 on failure
  local id=$1 with_main=$2 out="" refs=()
  out=$(git ls-remote --heads origin "refs/heads/build/$id") || return 1
  [ "$with_main" = 1 ] && refs+=("+refs/heads/main:refs/remotes/origin/main")
  [ -n "$out" ] && refs+=("+refs/heads/build/$id:refs/remotes/origin/build/$id")
  if [ "${#refs[@]}" -gt 0 ]; then git fetch -q origin "${refs[@]}" || return 1; fi
  RSHA=""
  if [ -n "$out" ]; then RSHA=$(git rev-parse -q --verify "refs/remotes/origin/build/$id"); fi
  return 0
}
follow_remote() { # id -> 0 fine (fast-forwarded when origin's build/<id> only adds commits), 1 diverged
  local id=$1 head="" lp=""
  [ -n "$RSHA" ] || return 0
  head=$(git rev-parse HEAD)
  [ "$RSHA" = "$head" ] && return 0
  git merge-base --is-ancestor "$RSHA" HEAD 2>/dev/null && return 0
  # Origin is ahead of us, for instance after GitHub's "Update branch" button or a hand-back: take its commits.
  if git merge-base --is-ancestor HEAD "$RSHA" 2>/dev/null; then
    git merge -q --ff-only "$RSHA" || return 1
    log_event "$id" "fast-forwarded to origin's build/$id $RSHA"
    err "Fast-forwarded build/$id to origin's copy ($(git rev-parse --short "$RSHA"))."
    return 0
  fi
  # Both moved. Fine only when origin holds exactly our own last push (after `next`): the push will replace it.
  lp=$(cat "$(push_dir "$id")/last-push" 2>/dev/null)
  [ "$RSHA" = "$lp" ] && return 0
  return 1
}
MERGE_STATE=""
# Returns 0 (MERGE_STATE up_to_date|merged), 1 conflict (CONFLICT_FILE lines printed, the merge taken back, uncommitted
# edits kept), 2 git did not start the merge (git's own words on stderr, nothing touched), or a merge someone else
# started is under way (MERGE_STATE foreign, nothing touched), or a conflicting one of ours could not be taken back
# without touching an edit (MERGE_HEAD is there, nothing reset).
merge_main() { # id
  local id=$1 files="" logl="" f="" why=""
  MERGE_STATE=up_to_date
  git merge-base --is-ancestor refs/remotes/origin/main HEAD && return 0
  # Someone may have started a merge since the checkout was looked at: it is not ours to commit or take back.
  if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    MERGE_STATE=foreign
    return 2
  fi
  if why=$(git merge -q --no-edit refs/remotes/origin/main 2>&1); then
    MERGE_STATE=merged
    log_event "$id" "merged origin/main $(git rev-parse refs/remotes/origin/main)"
    return 0
  fi
  # No merge under way: an edit made meanwhile is in its way, say. There is nothing to undo, so nothing is reset.
  if ! git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    printf '%s\n' "$why" | head -4 >&2
    log_event "$id" "git did not merge origin/main"
    return 2
  fi
  # The same, started between that look and our merge: MERGE_HEAD is not what we asked git to merge.
  if [ "$(git rev-parse MERGE_HEAD)" != "$(git rev-parse refs/remotes/origin/main)" ]; then
    MERGE_STATE=foreign
    return 2
  fi
  files=$(git -c core.quotePath=false diff --name-only --diff-filter=U)
  if [ "$files" = "pnpm-lock.yaml" ]; then
    # The lockfile alone: take main's, then let pnpm rebuild it for the merged package.json files.
    logl="$(push_dir "$id")/logs/lockfile.log"
    mkdir -p "$(dirname "$logl")"
    if git checkout -q --theirs -- pnpm-lock.yaml \
      && bash -c "${TEAM_LOCKFILE_CMD:-pnpm install --lockfile-only}" > "$logl" 2>&1 \
      && git add -- pnpm-lock.yaml \
      && git -c core.editor=true commit -q --no-edit; then
      MERGE_STATE=merged
      log_event "$id" "merged origin/main $(git rev-parse refs/remotes/origin/main) (lockfile rebuilt)"
      return 0
    fi
    err "Rebuilding pnpm-lock.yaml failed (log $logl)."
  fi
  if ! git merge --abort >/dev/null 2>&1; then
    log_event "$id" "merge of origin/main conflicted and could not be taken back"
    return 2
  fi
  ! dirty || err "Uncommitted edits were kept."
  while IFS= read -r f; do
    [ -n "$f" ] && echo "CONFLICT_FILE $f"
  done <<EOF
$files
EOF
  log_event "$id" "merge of origin/main conflicted"
  return 1
}
merge_refused() { # id -> exits: what to say when merge_main returned 2
  if [ "$MERGE_STATE" = foreign ]; then
    res "$1 REFUSED dirty"
    err "origin/main was not merged: a merge that this command did not start is under way in this checkout. Nothing was touched. Finish or abort it where it was started, then run again."
  elif git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    res "$1 REFUSED dirty"
    err "The merge of origin/main is still under way: a file it changed has an edit, so git could not take it back. Copy that edit outside the checkout, run: git checkout -- <file>; then: git merge --abort; then this command again."
  elif dirty; then
    res "$1 REFUSED dirty"
    err "origin/main was not merged: there is uncommitted work. Nothing was reset. Commit or remove it, then run again."
  else
    res "$1 FAILED merge"
    err "origin/main was not merged; git says why above. Nothing was reset."
  fi
  exit 1
}
# Whether <merge> holds what git itself makes of its two parents; only pnpm-lock.yaml may differ, or be in conflict.
# The same rule as cleanMerge in scripts/devflow/flow/publish.ts. 1 also when git cannot say.
clean_merge() { # merge first second
  local made="" differs="" rc=0
  made=$(git --no-replace-objects -c core.quotePath=false merge-tree --write-tree "$2" "$3") || rc=$?
  [ "$rc" -le 1 ] || return 1
  # With a conflict (1) git lists the files after the tree, up to the first empty line.
  if [ "$rc" = 1 ]; then
    printf '%s\n' "$made" | awk -F'\t' 'NR>1 { if ($0 == "") exit; if ($2 != "pnpm-lock.yaml") other=1 } END { exit other }' || return 1
  fi
  differs=$(git --no-replace-objects diff-tree -r --name-only --no-renames --ignore-submodules=none \
    "$(printf '%s\n' "$made" | head -1)" "$1^{tree}") || return 1
  [ -z "$differs" ] || [ "$differs" = pnpm-lock.yaml ]
}
# The check after a merge: skipped on a recorded tree, recorded on a pass. 0 pass, 1 fail.
# With <commit>, its tree is what is recorded, and only while the checkout still is that commit.
check_tree() { # id logfile label [commit]
  local tree="" commit=${4:-}
  tree=$(git rev-parse "${commit:-HEAD}^{tree}")
  if tree_checked "$1" "$tree"; then
    log_event "$1" "$3 check_skipped $tree"
    return 0
  fi
  run_check "$2" || return 1
  if [ -n "$commit" ] && ! still_at "$1" "$commit"; then return 0; fi
  record_tree "$1" "$tree" "$3"
  return 0
}
still_at() { # id sha -> 0 when build/<id> is checked out, at <sha>, with nothing uncommitted
  [ "$(cur_branch)" = "build/$1" ] && [ "$(git rev-parse HEAD)" = "$2" ] && ! dirty
}
# After a failed check: build/<id> goes back to <pre> only while it still is <checked>, so that a commit made during
# the check is never thrown away; --keep leaves an uncommitted edit too.
undo_merge() { # id pre checked -> 1 when the branch stays as it is, and stderr says so
  if [ "$(cur_branch)" = "build/$1" ] && [ "$(git rev-parse HEAD)" = "$3" ]; then
    [ "$2" = "$3" ] && return 0
    git reset --keep -q "$2" && return 0
  fi
  err "build/$1 changed during the check, so it was left as it is and nothing was thrown away."
  return 1
}
branch_moved() { # id -> exits
  res "$1 REFUSED branch_moved"
  err "build/$1 is not what was judged any more; nothing was pushed. Check it (publish --check; after a change, Verify again), then publish again."
  exit 1
}
on_request_branch_clean() { # id -> exits with a RESULT unless on build/<id>, clean, with an origin
  if [ "$(cur_branch)" != "build/$1" ]; then res "$1 REFUSED not_on_request_branch"; exit 1; fi
  if dirty; then res "$1 REFUSED dirty"; exit 1; fi
  if ! has_origin; then res "$1 NO_REMOTE"; exit 1; fi
}

# ---- sync ----
cmd_sync() {
  local id=${1:-} from="" dir="" pre="" logf="" rc=0 head="" checked=""
  [ -n "$id" ] || { usage >&2; exit 2; }
  need_id "$id"
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --from) [ $# -ge 2 ] || { usage >&2; exit 2; }; from=$2; shift 2 ;;
      *) usage >&2; exit 2 ;;
    esac
  done
  on_request_branch_clean "$id"
  if ! acquire_lock; then res "$id LOCK_TIMEOUT"; exit 1; fi
  dir=$(push_dir "$id")
  logf="$dir/logs/sync.log"
  # With --from, origin/main is not fetched again: the developer merged the origin/main this clone has, and a
  # fresher one would make their branch look incomplete.
  if [ -n "$from" ]; then
    fetch_remote "$id" 0 || { res "$id FETCH_FAILED"; exit 1; }
  else
    fetch_remote "$id" 1 || { res "$id FETCH_FAILED"; exit 1; }
  fi
  if ! follow_remote "$id"; then
    res "$id REMOTE_DIVERGED"
    err "origin's build/$id has commits this checkout did not push. Fetch it and look before going on."
    exit 1
  fi
  pre=$(git rev-parse HEAD)
  if [ -n "$from" ]; then
    if ! task_branch_ok "$from" || ! git rev-parse -q --verify "refs/heads/$from" >/dev/null \
      || ! git merge-base --is-ancestor HEAD "refs/heads/$from" \
      || ! git merge-base --is-ancestor refs/remotes/origin/main "refs/heads/$from"; then
      res "$id REFUSED not_a_sync_branch"
      err "--from needs a branch made from the tip of build/$id on which origin/main was merged."
      exit 1
    fi
    git merge -q --ff-only "refs/heads/$from" || { res "$id FAILED fast_forward"; exit 1; }
    MERGE_STATE=merged
    log_event "$id" "sync from $from $(git rev-parse HEAD)"
  else
    rc=0
    merge_main "$id" || rc=$?
    [ "$rc" != 2 ] || merge_refused "$id"
    if [ "$rc" != 0 ]; then res "$id CONFLICT"; exit 1; fi
  fi
  if [ "$MERGE_STATE" = merged ]; then
    checked=$(git rev-parse HEAD)
    if ! check_tree "$id" "$logf" sync; then
      if undo_merge "$id" "$pre" "$checked"; then
        log_event "$id" "sync check_failed, reset to $pre"
      else
        log_event "$id" "sync check_failed, branch left as it is"
      fi
      res "$id CHECK_FAILED $logf"
      exit 1
    fi
  fi
  head=$(git rev-parse HEAD)
  [ -z "$from" ] || cleanup_one "$id" "$from" 0
  bash "$CG" ensure origin/main || true
  rc=0
  push_branch "$id" || rc=$?
  [ "$rc" = 0 ] || push_note "$id" "$rc"
  if [ "$MERGE_STATE" = up_to_date ]; then
    res "$id SYNCED up_to_date"
  else
    log_event "$id" "synced $head"
    res "$id SYNCED $(git rev-parse --short "$head")"
  fi
}

# ---- pr ----
cmd_pr() {
  local id=${1:-} title="" body="" rb="" dir="" logf="" pre="" rc=0 view="" pstate="" url=""
  local commit="" pinned=0 mainsha="" head=""
  [ -n "$id" ] || { usage >&2; exit 2; }
  need_id "$id"
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --title) [ $# -ge 2 ] || { usage >&2; exit 2; }; title=$2; shift 2 ;;
      --body-file) [ $# -ge 2 ] || { usage >&2; exit 2; }; body=$2; shift 2 ;;
      --commit) [ $# -ge 2 ] || { usage >&2; exit 2; }; commit=$2; pinned=1; shift 2 ;;
      *) usage >&2; exit 2 ;;
    esac
  done
  if [ "$pinned" = 1 ]; then
    if ! [[ "$commit" =~ ^[0-9a-fA-F]{40}$ ]]; then err "--commit takes a full commit id: 40 hex digits."; exit 2; fi
    commit=$(printf '%s' "$commit" | tr 'A-F' 'a-f')
  fi
  if ! [[ "$title" =~ $TITLE_RE ]]; then
    err "The title must look like 'feat(scope): what changed' (types: feat fix docs refactor test chore perf build ci)."
    exit 2
  fi
  if [ -z "$body" ] || [ ! -f "$body" ]; then err "Give --body-file with an existing file."; exit 2; fi
  rb="build/$id"
  on_request_branch_clean "$id"
  if ! acquire_lock; then res "$id LOCK_TIMEOUT"; exit 1; fi
  dir=$(push_dir "$id")
  if [ "$pinned" = 1 ]; then
    # The state may have changed since it was judged, also while we waited for the lock.
    if [ "$(cur_branch)" != "$rb" ]; then res "$id REFUSED not_on_request_branch"; exit 1; fi
    if dirty; then res "$id REFUSED dirty"; exit 1; fi
    [ "$(git rev-parse HEAD)" = "$commit" ] || branch_moved "$id"
  fi
  fetch_remote "$id" 1 || { res "$id FETCH_FAILED"; exit 1; }
  # Before the heavy check: find out now whether we could push at all.
  if [ "$pinned" = 1 ]; then
    # Origin's copy must add nothing to the judged commit: what it adds was not looked at.
    if [ -n "$RSHA" ] && ! git merge-base --is-ancestor "$RSHA" "$commit" 2>/dev/null; then
      res "$id REFUSED origin_ahead"
      err "origin's $rb has new commits. Run: request.sh sync $id, then publish again."
      exit 1
    fi
    mainsha=$(git rev-parse refs/remotes/origin/main)
  elif ! follow_remote "$id"; then
    res "$id REMOTE_DIVERGED"
    err "The remote branch $rb has commits this checkout did not push. Fetch it and look before pushing."
    exit 1
  fi
  pre=$(git rev-parse HEAD)
  merge_main "$id" || rc=$?
  [ "$rc" != 2 ] || merge_refused "$id"
  if [ "$rc" != 0 ]; then res "$id CONFLICT"; exit 1; fi
  head=$(git rev-parse HEAD)
  if [ "$pinned" = 1 ]; then
    # What is published is fixed here: the judged commit, or one merge of the fetched main on top of it.
    if [ "$MERGE_STATE" = up_to_date ]; then
      head=$commit
    elif [ "$(git rev-parse "$head^@")" != "$commit"$'\n'"$mainsha" ] \
      || ! clean_merge "$head" "$commit" "$mainsha"; then
      # Also what another session staged while the lockfile was rebuilt: nobody looked at it.
      branch_moved "$id"
    fi
    still_at "$id" "$head" || branch_moved "$id"
  fi
  logf="$dir/logs/pr.log"
  if ! check_tree "$id" "$logf" pr ${commit:+"$head"}; then
    # Like sync: a failed check leaves build/<id> as it was before this command's merge.
    undo_merge "$id" "$pre" "$head" || true
    res "$id CHECK_FAILED $logf"
    exit 1
  fi
  rc=0
  if [ "$pinned" = 1 ]; then
    still_at "$id" "$head" || branch_moved "$id"
    push_commit "$id" "$head" || rc=$?
  else
    push_branch "$id" || rc=$?
  fi
  case "$rc" in
    0) ;;
    2) res "$id REMOTE_DIVERGED"; exit 1 ;;
    3) res "$id NO_REMOTE"; exit 1 ;;
    *) res "$id PUSH_FAILED"; exit 1 ;;
  esac
  if dry; then
    echo "DRY-RUN gh pr view $rb --json url,state,baseRefName"
    echo "DRY-RUN gh pr create --base main --head $rb --title $title --body-file $body"
    res "$id DRY_RUN"
    exit 0
  fi
  view=$(gh pr view "$rb" --json url,state,baseRefName 2>/dev/null)
  pstate=$(printf '%s' "$view" | jget state)
  url=$(printf '%s' "$view" | jget url)
  if [ "$pstate" = "OPEN" ]; then
    need_into_main "$id" "$view" "Its pull request is open into another branch. Change its base to main on GitHub, then run this again." \
      "GitHub did not say which branch the open pull request goes into, so it was not changed. Change its base to main on GitHub if it is another one, then run this again."
    gh pr edit "$rb" --title "$title" --body-file "$body" >/dev/null || { res "$id PR_FAILED"; exit 1; }
  else
    url=$(gh pr create --base main --head "$rb" --title "$title" --body-file "$body" | tail -1)
    [ -n "$url" ] || { res "$id PR_FAILED"; exit 1; }
  fi
  meta_set "$id" pr "$url"
  meta_set "$id" status pr_open
  log_event "$id" "pr open $url"
  res "$id PR_OPEN $url"
}

# ---- push ----
cmd_push() {
  local id=${1:-} rc=0
  [ -n "$id" ] && [ $# -eq 1 ] || { usage >&2; exit 2; }
  need_id "$id"
  on_request_branch_clean "$id"
  push_branch "$id" || rc=$?
  case "$rc" in
    0) log_event "$id" "pushed $(git rev-parse HEAD)"; res "$id PUSHED $(git rev-parse --short HEAD)" ;;
    2) res "$id REMOTE_DIVERGED"; exit 1 ;;
    3) res "$id NO_REMOTE"; exit 1 ;;
    *) res "$id PUSH_FAILED"; exit 1 ;;
  esac
}

# ---- claim: one holder at a time, team-wide, kept as a branch on origin ----
claim_holder() { # sha -> "<holder id> <author>, <relative date>" (the claim commit's first line is the holder's id)
  echo "$(git log -1 --format=%s "$1") $(git log -1 --format='%an, %cr' "$1")"
}
claim_read() { # name -> prints the sha of origin's claim/<name> (nothing when free); 1 when origin cannot be read
  local ref="refs/heads/claim/$1" out="" sha=""
  out=$(git ls-remote origin "$ref") || return 1
  sha=$(printf '%s\n' "$out" | awk -v r="$ref" '$2==r{print $1}' | head -1)
  if [ -n "$sha" ]; then
    git fetch -q origin "+$ref:refs/remotes/origin/claim/$1" || return 1
  fi
  echo "$sha"
}
claim_release() { # id name sha -> delete origin's claim/<name> only while it still is <sha> (ours)
  run git push -q --force-with-lease="refs/heads/claim/$2:$3" origin ":refs/heads/claim/$2"
}
cmd_claim() {
  local id=${1:-} name=${2:-} release=0 sha="" holder="" tree="" new=""
  [ -n "$id" ] && [ -n "$name" ] || { usage >&2; exit 2; }
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in --release) release=1; shift ;; *) usage >&2; exit 2 ;; esac
  done
  need_id "$id"
  if ! [[ "$name" =~ $CLAIM_RE ]]; then err "A claim name looks like db-schema (got '$name')."; exit 2; fi
  if ! has_origin; then res "$id NO_REMOTE"; exit 1; fi
  sha=$(claim_read "$name") || { res "$id FETCH_FAILED"; exit 1; }
  if [ "$release" = 1 ]; then
    if [ -z "$sha" ]; then res "$id RELEASED $name"; return 0; fi
    holder=$(git log -1 --format=%s "$sha")
    if [ "$holder" != "$id" ]; then res "$id REFUSED not_ours $holder"; exit 1; fi
    claim_release "$id" "$name" "$sha" || { res "$id PUSH_FAILED"; exit 1; }
    log_event "$id" "released claim $name"
    res "$id RELEASED $name"
    return 0
  fi
  if [ -n "$sha" ]; then
    holder=$(claim_holder "$sha")
    if [ "${holder%% *}" = "$id" ]; then res "$id CLAIMED $name"; return 0; fi
    res "$id REFUSED claimed $holder"
    exit 1
  fi
  tree=$(git rev-parse -q --verify "refs/remotes/origin/main^{tree}" || git rev-parse "HEAD^{tree}")
  new=$(printf '%s\n\nclaim %s\n' "$id" "$name" | git commit-tree "$tree") || { res "$id FAILED commit"; exit 1; }
  # An empty expected value means "only if origin has no such branch": the server decides, so exactly one of two
  # builders claiming at the same moment wins.
  if run git push -q --force-with-lease="refs/heads/claim/$name:" origin "$new:refs/heads/claim/$name"; then
    dry && { res "$id DRY_RUN"; return 0; }
    log_event "$id" "claimed $name"
    res "$id CLAIMED $name"
    return 0
  fi
  sha=$(claim_read "$name") || sha=""
  if [ -n "$sha" ]; then
    holder=$(claim_holder "$sha")
    if [ "${holder%% *}" = "$id" ]; then res "$id CLAIMED $name"; return 0; fi
    res "$id REFUSED claimed $holder"
    exit 1
  fi
  res "$id PUSH_FAILED"
  exit 1
}
release_claims() { # id -> give back every claim/* on origin this request holds (best effort)
  local id=$1 ref="" sha="" name=""
  git fetch -q --prune origin "+refs/heads/claim/*:refs/remotes/origin/claim/*" 2>/dev/null || return 0
  while read -r sha ref; do
    [ -n "$ref" ] || continue
    [ "$(git log -1 --format=%s "$sha")" = "$id" ] || continue
    name=${ref#refs/remotes/origin/claim/}
    if claim_release "$id" "$name" "$sha"; then echo "released claim $name"; log_event "$id" "released claim $name"; fi
  done < <(git for-each-ref --format='%(objectname) %(refname)' refs/remotes/origin/claim/)
  return 0
}

# ---- record-pass ----
cmd_record_pass() {
  local id=${1:-} tn=${2:-} f="" tree=""
  [ -n "$id" ] && [ -n "$tn" ] || { usage >&2; exit 2; }
  need_id "$id"
  need_task "$tn"
  if dirty; then res "$id REFUSED dirty"; exit 1; fi
  f=$(trees_file "$id")
  if [ -z "$f" ]; then res "$id REFUSED no_such_request"; exit 1; fi
  tree=$(git rev-parse "HEAD^{tree}")
  echo "$tree $tn $(now)" >> "$f"
  res "$id RECORDED $(git rev-parse --short "$tree")"
}

# ---- mark ----
cmd_mark() {
  local id=${1:-} st=${2:-}
  [ -n "$id" ] && [ -n "$st" ] || { usage >&2; exit 2; }
  need_id "$id"
  if ! [[ "$st" =~ $STATUS_RE ]]; then
    err "Status is one of: triage planning waiting_go running needs_user verifying pr_open done cancelled handed_over."
    exit 2
  fi
  [ -f "$(req_dir "$id")/meta" ] || { res "$id REFUSED no_such_request"; exit 1; }
  meta_set "$id" status "$st"
  log_event "$id" "mark $st"
  res "$id MARKED $st"
}

# ---- next / close ----
PR_VIEW=""
pr_state() { # id -> 0 with PR_VIEW set to gh's JSON; 1 when gh failed or said nothing
  PR_VIEW=$(gh pr view "build/$1" --json state,headRefOid,baseRefName 2>/dev/null) || return 1
  [ -n "$(printf '%s' "$PR_VIEW" | jget state)" ]
}
# Whether the merged pull request, whose head is $2, held commit $1 (squash-merged, so main cannot tell).
# 0: it did; 1: it did not; 2: cannot be found out (no head in gh's answer, or the head cannot be fetched).
pr_head_holds() { # sha head
  [[ "$2" =~ ^[0-9a-f]{40}$ ]] || return 2
  [ "$1" != "$2" ] || return 0
  # GitHub's "Update branch" adds a merge on top of ours before the PR merges, so ours may be behind the head.
  git fetch -q origin "$2" >/dev/null 2>&1
  git cat-file -e "$2^{commit}" 2>/dev/null || return 2
  git merge-base --is-ancestor "$1" "$2" 2>/dev/null || return 1
}
close_refused() { # id word line -> exits
  res "$1 REFUSED $2"
  err "$3"
  exit 1
}
# Exits unless the pull request that gh described goes into main: merged into another branch, it brought main nothing.
need_into_main() { # id json how-to-go-on [what-to-say-without-a-base]
  local base=""
  base=$(printf '%s' "$2" | jget baseRefName)
  [ "$base" != main ] || return 0
  [ -n "$base" ] || close_refused "$1" no_pr_base "${4:-GitHub did not say which branch the pull request goes into, so nothing was removed. Run it again when GitHub answers.}"
  close_refused "$1" pr_not_into_main "$3"
}
into_main_advice() { # id
  echo "The pull request was merged into another branch than main, so nothing was removed. Open one into main with request.sh pr $1, merge it, then run this again."
}
# 0 when commit $1 is a merge that adds nothing: its content is that of the newest main it took in. That is a parent
# which is on $2 (main) and holds all of main that any parent holds; an older one would take main back.
adds_nothing() { # sha main
  local tree="" p="" o="" base="" bases="" parents=()
  parents=($(git rev-parse "$1^@"))
  [ "${#parents[@]}" -ge 2 ] || return 1
  tree=$(git rev-parse "$1^{tree}")
  for p in "${parents[@]}"; do
    [ "$(git rev-parse "$p^{tree}")" = "$tree" ] && git merge-base --is-ancestor "$p" "$2" 2>/dev/null || continue
    for o in "${parents[@]}"; do
      # "Nothing in common" fails too: it is also what git says when the history between them is not here.
      bases=$(git merge-base --all "$o" "$2" 2>/dev/null) || return 1
      for base in $bases; do
        git merge-base --is-ancestor "$base" "$p" 2>/dev/null || continue 3
      done
    done
    return 0
  done
  return 1
}
CHECKED_LOCAL="" CHECKED_REMOTE="" # what close_keeps_work found build/<id> to be; only that may be deleted
# Exits unless deleting build/<id>, here and on origin, loses nothing: every commit of it was in the merged pull
# request, or is on main already (as after `next`, before anything new), or is a merge of main that adds nothing.
# With --no-pr there is no pull request: head is empty.
close_keeps_work() { # id head [no-pr]
  local id=$1 head=$2 nopr=${3:-} rb="build/$1" main=main lsha="" rsha="" out="" sha="" where="" rc=0 newer="" c=""
  local not=()
  lsha=$(git rev-parse -q --verify "refs/heads/$rb")
  if has_origin; then
    main=refs/remotes/origin/main
    out=$(git ls-remote --heads origin "refs/heads/$rb") || { res "$id FETCH_FAILED"; exit 1; }
    rsha=$(printf '%s\n' "$out" | awk '{print $1}' | head -1)
    if [ -n "$rsha" ] && ! git cat-file -e "$rsha^{commit}" 2>/dev/null; then
      git fetch -q origin "refs/heads/$rb" || { res "$id FETCH_FAILED"; exit 1; }
    fi
  fi
  not=("$main")
  [ -z "$head" ] || not+=("$head")
  for where in here "on origin"; do
    if [ "$where" = here ]; then sha=$lsha; else sha=$rsha; fi
    [ -n "$sha" ] || continue
    if [ -z "$nopr" ]; then
      rc=0
      pr_head_holds "$sha" "$head" || rc=$?
      [ "$rc" != 0 ] || continue
      if [ "$rc" = 2 ]; then
        if [[ "$head" =~ ^[0-9a-f]{40}$ ]]; then
          close_refused "$id" pr_head_missing "The merged pull request's head $head cannot be fetched, so nothing was removed. Run it again when GitHub answers."
        fi
        close_refused "$id" no_pr_head "GitHub did not say which commit was merged, so nothing was removed. Run it again when GitHub answers."
      fi
    fi
    newer=$(git rev-list "$sha" --not "${not[@]}" 2>/dev/null) || { res "$id FETCH_FAILED"; exit 1; }
    for c in $newer; do
      # A shallow clone may show an older main and hide a newer one, so no merge is excused in one.
      if git rev-parse -q --verify "$c^2" >/dev/null && [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" != false ]; then
        close_refused "$id" shallow_clone "This clone is shallow: what a merge in $rb took in cannot be told. Nothing was removed. Run git fetch --unshallow, then close again."
      fi
      adds_nothing "$c" "$main" && continue
      [ -z "$nopr" ] || close_refused "$id" unmerged_commits "--no-pr is for a spike. Commits $where are not in main; nothing was removed. Open a pull request: request.sh pr $id"
      close_refused "$id" unmerged_commits "$rb has unmerged commits $where; nothing was removed. Open a pull request: request.sh pr $id"
    done
  done
  CHECKED_LOCAL=$lsha CHECKED_REMOTE=$rsha
}
close_moved() { # id where removed -> exits
  close_refused "$1" branch_moved "build/$1 got new commits $2 while it was being closed, so it was not deleted there. Already removed: $3. Look at the new commits, then run the same close again."
}
# Deletes build/<id> only while it is still what close_keeps_work checked: each deletion is one step that git refuses
# when the branch has moved. Origin's goes first, so that a moved branch there leaves everything. Sets CLOSE_KEPT.
close_delete_checked() { # id
  local id=$1 rb="build/$1" ref="refs/heads/build/$1" out="" now="" removed=nothing
  CLOSE_KEPT=""
  if has_origin; then
    if [ -n "$CHECKED_REMOTE" ] && run git push -q --force-with-lease="$ref:$CHECKED_REMOTE" origin ":$ref"; then
      echo "deleted origin's $rb"
      removed="origin's $rb"
    else
      # Nothing was there to delete, or the deletion failed: GitHub may have deleted it, or it moved.
      out=$(git ls-remote --heads origin "$ref") || { res "$id FETCH_FAILED"; exit 1; }
      now=$(printf '%s\n' "$out" | awk '{print $1}' | head -1)
      if [ -n "$now" ]; then
        [ "$now" = "$CHECKED_REMOTE" ] || close_moved "$id" "on origin" nothing
        err "Note: could not delete origin's $rb."
      fi
    fi
  fi
  git rev-parse -q --verify "$ref" >/dev/null || return 0
  # update-ref would delete a branch that another worktree has checked out, which `git branch -D` does not.
  if [ -z "$(wt_of "$rb")" ] && [ -n "$CHECKED_LOCAL" ] && git update-ref -d "$ref" "$CHECKED_LOCAL" 2>/dev/null; then
    git config --remove-section "branch.$rb" 2>/dev/null
    return 0
  fi
  now=$(git rev-parse -q --verify "$ref") || return 0 # gone by now: as good as deleted
  [ "$now" = "$CHECKED_LOCAL" ] || close_moved "$id" here "$removed"
  CLOSE_KEPT=" branch_kept"
}
cmd_next() {
  local id=${1:-} rb="" pstate="" head="" old=""
  [ -n "$id" ] || { usage >&2; exit 2; }
  need_id "$id"
  rb="build/$id"
  if dirty; then res "$id REFUSED dirty"; exit 1; fi
  # gh failing (offline, signed out) is not the same as "not merged".
  pr_state "$id" || { res "$id GH_FAILED"; exit 1; }
  pstate=$(printf '%s' "$PR_VIEW" | jget state)
  head=$(printf '%s' "$PR_VIEW" | jget headRefOid)
  if [ "$pstate" != "MERGED" ]; then res "$id REFUSED pr_not_merged"; exit 1; fi
  need_into_main "$id" "$PR_VIEW" "$(into_main_advice "$id")"
  old=$(git rev-parse -q --verify "refs/heads/$rb")
  if ! pr_head_holds "$old" "$head"; then res "$id REFUSED head_mismatch"; exit 1; fi
  git fetch -q origin "+refs/heads/main:refs/remotes/origin/main" || { res "$id FETCH_FAILED"; exit 1; }
  # Origin's build/<id> holds the merged PR's head: the first push after this may replace exactly that.
  [ -d "$(push_dir "$id")" ] && echo "$head" > "$(push_dir "$id")/last-push"
  bash "$CG" ensure origin/main || true
  git switch -q --no-track -C "$rb" origin/main || { res "$id FAILED switch"; exit 1; }
  meta_set "$id" status running
  log_event "$id" "next: $rb restarted from origin/main; old tip $old"
  # Task branches made from the old tip move with: git rebase --onto build/<id> <OLD_TIP>
  echo "OLD_TIP=$old"
  res "$id NEXT_READY"
}
# Print how many code graph calls were made since the request's `new` line. Never fails.
cg_calls() { # id
  local t="" n=""
  t=$(awk '$2=="new"{print $1; exit}' "$(req_dir "$1")/log" 2>/dev/null) || t=""
  if ! [[ "$t" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
    echo "CODEGRAPH_CALLS=unknown since=-"
    return 0
  fi
  n=$(bash "$CG" calls-since "$t" 2>/dev/null) || n=""
  if [[ "$n" =~ ^[0-9]+$ ]]; then
    echo "CODEGRAPH_CALLS=$n since=$t"
  else
    echo "CODEGRAPH_CALLS=unknown since=$t"
  fi
  return 0
}
cmd_close() {
  local id=${1:-} mode=merged x="" rb="" lsha="" rsha="" out="" st="" kept="" head="" checked=0
  [ -n "$id" ] || { usage >&2; exit 2; }
  need_id "$id"
  shift
  for x in "$@"; do
    case "$x" in
      --abandon|--no-pr|--handover)
        [ "$mode" = merged ] || { err "Give only one of --abandon, --no-pr and --handover."; exit 2; }
        mode=${x#--} ;;
      *) usage >&2; exit 2 ;;
    esac
  done
  rb="build/$id"
  if dirty; then res "$id REFUSED dirty"; exit 1; fi
  case "$mode" in
    merged)
      pr_state "$id" || { res "$id GH_FAILED"; exit 1; }
      if [ "$(printf '%s' "$PR_VIEW" | jget state)" != "MERGED" ]; then res "$id REFUSED pr_not_merged"; exit 1; fi
      need_into_main "$id" "$PR_VIEW" "$(into_main_advice "$id")"
      head=$(printf '%s' "$PR_VIEW" | jget headRefOid)
      ;;
    handover)
      # The other builder continues from origin's copy: it must hold exactly what this checkout has.
      if ! has_origin; then res "$id NO_REMOTE"; exit 1; fi
      lsha=$(git rev-parse -q --verify "refs/heads/$rb")
      out=$(git ls-remote --heads origin "refs/heads/$rb") || { res "$id FETCH_FAILED"; exit 1; }
      rsha=$(printf '%s\n' "$out" | awk '{print $1}' | head -1)
      if [ -z "$lsha" ] || [ "$rsha" != "$lsha" ]; then
        res "$id REFUSED not_pushed"
        err "Run request.sh push $id first, so origin's build/$id holds this checkout's work."
        exit 1
      fi
      ;;
  esac
  # Fetch before moving anything, so an offline close changes nothing.
  if has_origin; then git fetch -q origin "+refs/heads/main:refs/remotes/origin/main" || { res "$id FETCH_FAILED"; exit 1; }; fi
  # `checked`: build/<id> is deleted only as close_keeps_work found it.
  case "$mode" in
    merged) checked=1; close_keeps_work "$id" "$head" ;;
    no-pr)
      if [ "$(meta_get "$id" kind)" != spike ]; then checked=1; close_keeps_work "$id" "" no-pr; fi ;;
  esac
  if [ "$(git symbolic-ref -q HEAD)" != "refs/heads/main" ] && [ -n "$(wt_of main)" ]; then
    # `main` is checked out in another worktree: git refuses a second checkout of it. Detach at the fresh remote main
    # instead, and never move local `main` or touch the other worktree.
    if has_origin; then
      git switch -q --detach origin/main || { res "$id FAILED switch_detach"; exit 1; }
      bash "$CG" ensure origin/main || true
    else
      git switch -q --detach main || { res "$id FAILED switch_detach"; exit 1; }
      bash "$CG" ensure main || true
    fi
  else
    git switch -q main || { res "$id FAILED switch_main"; exit 1; }
    # Not `git pull`: main may have no upstream, and only a fast-forward is ever right here.
    if has_origin; then git merge -q --ff-only refs/remotes/origin/main || { res "$id FAILED update_main"; exit 1; }; fi
    bash "$CG" ensure main || true
  fi
  if [ "$checked" = 1 ]; then
    close_delete_checked "$id"
    kept=$CLOSE_KEPT
  elif git rev-parse -q --verify "refs/heads/$rb" >/dev/null; then
    # Fails when build/<id> is checked out in another worktree: say so instead of claiming it is gone.
    git branch -D "$rb" >/dev/null 2>&1 || kept=" branch_kept"
  fi
  if [ "$mode" = abandon ] && has_origin && command -v gh >/dev/null 2>&1; then
    if pr_state "$id" && [ "$(printf '%s' "$PR_VIEW" | jget state)" = "OPEN" ]; then
      run gh pr close "$rb" >/dev/null 2>&1 && echo "closed the pull request of $rb"
    fi
  fi
  if [ "$mode" != handover ] && [ "$checked" = 0 ] && has_origin; then
    # Otherwise it would show as open work in `overlap`.
    out=$(git ls-remote --heads origin "refs/heads/$rb" 2>/dev/null)
    rsha=$(printf '%s\n' "$out" | awk '{print $1}' | head -1)
    if [ -n "$rsha" ]; then
      if run git push -q --force-with-lease="refs/heads/$rb:$rsha" origin ":refs/heads/$rb"; then
        echo "deleted origin's $rb"
      else
        err "Note: could not delete origin's $rb."
      fi
    fi
  fi
  if [ "$mode" != handover ] && has_origin; then release_claims "$id"; fi
  case "$mode" in
    merged|no-pr) st=done ;;
    abandon) st=cancelled ;;
    handover) st=handed_over ;;
  esac
  meta_set "$id" status "$st"
  log_event "$id" "close mode=$mode status=$st${kept}"
  cg_calls "$id"
  res "$id CLOSED$kept"
}

# ---- overlap: what the other builders' open branches change ----
is_ours() { # id -> 0 when this clone runs that request (a meta in any worktree) and has not handed it over
  local d=""
  d=$(find_req_dir "$1")
  [ -n "$d" ] || return 1
  [ "$(awk -F= '$1=="status"{s=substr($0,8)} END{print s}' "$d/meta")" != "handed_over" ]
}
cmd_overlap() {
  local id="" files=0 x="" mine="" ref="" name="" n=0 shared=0 total_shared=0 branches=0 list="" who="" sha=""
  local summary=""
  for x in "$@"; do
    case "$x" in
      --files) files=1 ;;
      -*) usage >&2; exit 2 ;;
      *) id=$x ;;
    esac
  done
  [ -z "$id" ] || need_id "$id"
  if ! has_origin; then res "overlap NO_REMOTE"; exit 1; fi
  # Explicit refspecs: a single-branch or shallow clone has a configured refspec that fetches main only.
  git fetch -q --prune origin "+refs/heads/build/*:refs/remotes/origin/build/*" \
    "+refs/heads/claim/*:refs/remotes/origin/claim/*" "+refs/heads/main:refs/remotes/origin/main" \
    || { res "overlap FETCH_FAILED"; exit 1; }
  summary=0
  if [ -n "$id" ]; then
    if git rev-parse --verify -q "refs/heads/build/$id" >/dev/null; then
      mine=$(git -c core.quotePath=false diff --name-only "refs/remotes/origin/main...refs/heads/build/$id" | LC_ALL=C sort)
    else
      # Nothing to compare with: say so rather than a reassuring shared=0.
      summary=n/a
    fi
  fi
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    name=${ref#refs/remotes/origin/}
    is_ours "${name#build/}" && continue
    # Only files whose content on the branch still differs from main: a branch that was squash-merged and not
    # deleted then shows nothing and disappears.
    list=$(LC_ALL=C comm -12 \
      <(git -c core.quotePath=false diff --name-only "refs/remotes/origin/main...$ref" | LC_ALL=C sort) \
      <(git -c core.quotePath=false diff --name-only "refs/remotes/origin/main" "$ref" | LC_ALL=C sort))
    [ -n "$list" ] || continue
    branches=$((branches + 1))
    n=$(printf '%s\n' "$list" | wc -l | tr -d ' ')
    who=$(git log -1 --format='%an, %cr' "$ref")
    echo "BRANCH $name files=$n last=$who"
    # The parts of the repo it changes: the first two folders of each path, with a count.
    printf '%s\n' "$list" | awk -F/ '{k=(NF>2)?$1"/"$2:(NF>1?$1:"(root)"); c[k]++} END{for(k in c) print "  AREA " k " " c[k]}' | LC_ALL=C sort
    if [ "$files" = 1 ]; then printf '%s\n' "$list" | sed 's/^/  FILE /'; fi
    if [ -n "$mine" ]; then
      shared=0
      while IFS= read -r x; do
        [ -n "$x" ] || continue
        echo "  SHARED $x"
        shared=$((shared + 1))
      done < <(LC_ALL=C comm -12 <(printf '%s\n' "$mine") <(printf '%s\n' "$list"))
      total_shared=$((total_shared + shared))
    fi
  done < <(git for-each-ref --format='%(refname)' refs/remotes/origin/build/)
  while read -r sha ref; do
    [ -n "$ref" ] || continue
    echo "CLAIM ${ref#refs/remotes/origin/claim/} $(claim_holder "$sha")"
  done < <(git for-each-ref --format='%(objectname) %(refname)' refs/remotes/origin/claim/)
  [ "$summary" = n/a ] || summary=$total_shared
  res "overlap OK branches=$branches shared=$summary"
}

# ---- adopt: take over a request another builder pushed ----
cmd_adopt() {
  local id=${1:-} kind="" size="" again=0 branch="" dir="" out="" wt="" old=""
  [ -n "$id" ] || { usage >&2; exit 2; }
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --kind) [ $# -ge 2 ] || { usage >&2; exit 2; }; kind=$2; shift 2 ;;
      --size) [ $# -ge 2 ] || { usage >&2; exit 2; }; size=$2; shift 2 ;;
      --again) again=1; shift ;;
      *) usage >&2; exit 2 ;;
    esac
  done
  [ -z "$kind" ] || need_kind "$kind"
  [ -z "$size" ] || need_size "$size"
  need_id "$id"
  branch="build/$id"
  dir=$(req_dir "$id")
  if dirty; then res "$id REFUSED dirty"; exit 1; fi
  if [ "$again" = 1 ]; then
    # Taking back a request this checkout handed over: the old local copy goes, origin's copy wins.
    wt=$(wt_of "$branch")
    if [ -n "$wt" ] && [ "$wt" != "$ROOT" ]; then res "$id REFUSED branch_in_worktree $wt"; exit 1; fi
  else
    if [ -e "$dir" ]; then res "$id REFUSED request_exists"; exit 1; fi
    if git rev-parse --verify -q "refs/heads/$branch" >/dev/null; then res "$id REFUSED branch_exists"; exit 1; fi
  fi
  if ! has_origin; then res "$id NO_REMOTE"; exit 1; fi
  out=$(git ls-remote --heads origin "refs/heads/$branch") || { res "$id FETCH_FAILED"; exit 1; }
  if [ -z "$out" ]; then res "$id REFUSED no_remote_branch"; exit 1; fi
  # "+": the other builder may have replaced the branch since our last fetch (after their `next`).
  if ! git fetch -q origin "+refs/heads/$branch:refs/remotes/origin/$branch"; then res "$id FETCH_FAILED"; exit 1; fi
  if [ "$again" = 1 ] && [ -e "$dir" ]; then
    old="$dir.old-$(date -u +%Y%m%dT%H%M%SZ)"
    mv "$dir" "$old" || { res "$id FAILED move_old_folder"; exit 1; }
    echo "OLD_DIR=$old"
  fi
  if [ "$again" = 1 ]; then
    git switch -q -C "$branch" --track "origin/$branch" || { res "$id FAILED switch"; exit 1; }
  else
    git switch -q -c "$branch" --track "origin/$branch" || { res "$id FAILED switch"; exit 1; }
  fi
  mkdir -p "$dir/tasks" "$dir/reports" "$dir/reviews" "$dir/handoffs" "$dir/logs"
  {
    echo "id=$id"
    [ -z "$kind" ] || echo "kind=$kind"
    [ -z "$size" ] || echo "size=$size"
    echo "branch=$branch"
    echo "status=running"
    echo "created=$(now)"
  } > "$dir/meta"
  : > "$dir/resets"
  # What is on origin is what the other builder pushed: after our `next`, a push here may replace exactly that.
  git rev-parse HEAD > "$dir/last-push"
  log_event "$id" "new adopted from origin/$branch again=$again"
  bash "$CG" ensure origin/main || true
  echo "ID=$id"
  echo "BRANCH=$branch"
  echo "DIR=$dir"
}

# ---- status ----
show_one() { # id
  echo "$1 $(meta_get "$1" status) $(meta_get "$1" branch) pr=$(meta_get "$1" pr)"
}
cmd_status() {
  local any="" d="" id=""
  if [ -z "${1:-}" ]; then
    for d in "$ROOT"/.build/requests/*/; do
      [ -f "${d}meta" ] || continue
      any=1
      id=$(basename "$d")
      show_one "$id"
    done
    [ -n "$any" ] || echo "No requests in this checkout."
    echo "The big picture of a request is in .build/requests/<id>/board.md."
    return 0
  fi
  id=$1
  need_id "$id"
  [ -f "$(req_dir "$id")/meta" ] || { res "$id REFUSED no_such_request"; exit 1; }
  show_one "$id"
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  new) cmd_new "$@" ;;
  integrate) cmd_integrate "$@" ;;
  cleanup) cmd_cleanup "$@" ;;
  sync) cmd_sync "$@" ;;
  pr) cmd_pr "$@" ;;
  push) cmd_push "$@" ;;
  claim) cmd_claim "$@" ;;
  record-pass) cmd_record_pass "$@" ;;
  mark) cmd_mark "$@" ;;
  next) cmd_next "$@" ;;
  close) cmd_close "$@" ;;
  overlap) cmd_overlap "$@" ;;
  adopt) cmd_adopt "$@" ;;
  status) cmd_status "$@" ;;
  -h|--help|help|"") usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
