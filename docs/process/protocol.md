# Protocol: the mechanics of `/build`

For agents and for anyone who wants the details. The one-page version is [README.md](README.md). What is written where, and when, is [board.md](board.md).

## 1. Roles and delegation

- **Who writes the big picture.** Only the coordinator edits `board.md`, `needs-user.md`, `request.md` and `.build/backlog.md`, at the fixed moments of [board.md](board.md) section 3. Every other role writes only its own file (the product manager writes `spec.md`, not `request.md`). A planning role puts its questions for the person in its report; the coordinator turns them into `needs-user.md` blocks.
- **Flat.** The coordinator is the main session running `/build` (or `ORCHESTRATE.md` for large requests). It is the only one that delegates, through the Agent tool with `subagent_type: "<role>"`. Every role file in `.claude/agents/` carries `disallowedTools: Agent`, so no subagent can spawn another. A subagent that has a task is already inside `/build`: it follows its task and never starts `/build`.
- **Roles and models:** `product-manager` (opus), `ux-designer` (opus), `lead-planner` (opus), `developer` (sonnet, isolated worktree), `reviewer` (opus), `gate-checker` (opus), `product-walker` (opus). The coordinator should run on Opus or Fable.
- Specialists are not roles. They are prompt add-ons from `docs/process/specialists/` appended to a reviewer or planner prompt (and, for a bug fix, the developer prompt).

## 2. Request id, branch and folder

- A request's id is the day it started plus a slug: `20260105-sign-in`, matching `^[0-9]{8}-[a-z0-9][a-z0-9-]{1,40}$`. Branch: `build/<id>`. `bash scripts/team/request.sh new <slug> [--kind K] [--size S]` makes the id from today, creates the branch and the folder, pushes the branch at once when there is an `origin`, and refuses when the branch already exists here or on `origin`.
- A task is a line of the plan, with the id `T<n>` (`T1`, `T2`, ...). That id names the brief, the report and the reviews, is what `request.sh integrate` takes, and ends the squash commit title (`feat(web): … [T1]`).
- **Inside a work package that an orchestrator runs on a large request's branch, every task id carries the work package: `WP-101-T1`.** A work package's number is its milestone's digit and then two digits (`WP-101`, `WP-102` in M1, `WP-201` in M2). Wherever a prompt, a role file or a template says `T<n>`, read the full id there: in file names (`tasks/WP-101-T1.md`), in `REF`, in commit tags and in `request.sh` arguments.
- **Everything about a request is in its folder** ([board.md](board.md) section 2): `.build/requests/<id>/` at the root of the coordinator's checkout. It is git-ignored and stays on this computer. Beside the request folders are `.build/backlog.md` (the backlog for all requests) and `.build/egm/` (egm's output).

```
.build/requests/<id>/
  meta              # id, kind, size, branch, pr, status (request.sh writes it; the loop script reads it)
  log               # one line per script event
  request.md        # the person's words, kind, size, questions and answers, assumptions
  board.md          # the big picture of the request: tasks, groups, statuses
  needs-user.md     # what the person must do, one checkbox per action
  decisions.md      # proposed decisions; accepted ones are copied to docs/decisions.md
  spec.md           # product manager
  definition.md     # the definition of the whole product (product definition steps only)
  design.md         # UX designer
  plan.md           # lead planner, or 10 lines by the coordinator
  egm-review.md     # a person-run egm review of the plan, copied from .build/egm/ (optional)
  tasks/T<n>.md     # briefs (templates/task-brief.md)
  reports/T<n>.md   # developer reports (copied out of the worktrees by integrate and cleanup)
  reviews/T<n>-r<k>.md          # task reviews
  reviews/request-<kind>-r<k>.md  # a security or infra pass over the whole request
  verify.md         # gate-checker or reviewer Verify result
  walk.md           # product walk
  walk/             # its screenshots
  findings.md       # a spike's findings
  follow-ups.md     # out-of-scope findings, one line each; moved to the backlog at close
  handoffs/<n>.md   # session hand-offs
  pr.md             # the PR body
  logs/             # check logs of integrate, sync and pr
  resets            # SHAs of integrate commits that were reset (merge-reset trap guard)
  checked-trees     # git trees that already passed the check (no duplicate heavy runs)
  last-push         # what this checkout last pushed
  # large requests only:
  fixed-decisions.md     # the project's fixed decisions, for the agents on this computer
  milestones/M<n>.md     # a milestone's gate criteria
  wp/WP-<n>.md           # a work package: goal, blocked by, areas, milestone
  plan-WP-<n>.md         # a work package's plan
  tasks/WP-<n>-T<n>.md   # its briefs (reports and reviews are named the same way)
  verify-WP-<n>.md       # its Verify result
  gate-M<n>-result-r<k>.md  # the gate result, one file per run
```

- **Why the detail is local.** Briefs and reports carry absolute paths, logs and half-finished thinking. Committing them makes noise and merge conflicts. What lasts goes where people look: the pull request body and decision entries in `docs/decisions.md`. The folder can be deleted after the request closes.
- Agents never `git add -f` anything under `.build/`.

## 3. The return contract

Every delegation prompt contains this. A subagent's final message is exactly this, and nothing else:

```
STATUS: done | blocked | failed | approve | request_changes | pass | fail
REF: <id>/<T<n> | plan | spec | definition | design | verify | gate-M<n> | walk | review | findings | sync>
BRANCH: <branch name or ->
REPORT: <absolute path of the file you wrote>
CHECKS: <e.g. "pnpm check pass; vitest 42/42">
NOTE: <one line, max 120 characters>
```

"Never paste code, diffs, logs or file contents into your final message. Write them in your report file."

Developers, planners, product managers and UX designers use `done | blocked | failed`, reviewers `approve | request_changes | blocked`, gate-checkers and product-walkers `pass | fail | blocked`.

## 4. The Summary rule

Every report, review, verify and walk file starts with `## Summary`, at most 10 lines. A spec, a product definition, a design and a plan start with their own heading (`## Spec`, `## Product definition`, `## Design`, `## Plan`) and then `## Summary`. Details follow below it.

## 5. Coordinator context hygiene

1. Never read source files, diffs, test logs or subagent transcripts.
2. Your state is the return contracts you received, `request.sh status <id>`, the request folder's `board.md` and its `log`. At the start of each cycle read the open items in `needs-user.md`, and look at any request yours is waiting for.
3. What you may read of the team's files: a `## Summary`, to decide something; and the **`## Tasks` table** of `plan.md` (or `plan-WP-<n>.md`), which gives you each task's group, what it depends on and its title. The title cell is the title you pass to `integrate`.
4. For a **small** request you write the plan and the one brief yourself. You may use the `codegraph` tools and `git grep` to name the files (the `Touches` line, the context, the Verify commands), but not read file bodies. If you cannot name them with confidence, it is not small: launch a `lead-planner`.
5. Do not re-read docs already read in this session (except after a `sync` whose "Shared contracts changed" touched them).
6. Keep your own messages short: one line per action. Keep `board.md` true after each step ([board.md](board.md) section 3).
7. **Parallel launches.**
   - Interactive: run subagents in the background and wait for their notifications. Never poll.
   - Loop mode (`scripts/build-loop.sh`): launch parallel subagents together in one message, in the foreground. A `claude -p` session ends when you stop, and background work would be lost.

## 6. Launch limits

- Before **each developer launch**: `bash scripts/team/load.sh devs`. It prints what the load allows; the rule here is stricter and wins. Then look at `uptime` yourself: count developers, reviewers, gate-checkers and integrates together as heavy agents (each runs `pnpm check`). At most **3 heavy agents at once, of which 2 developers**; 1 developer while the 5-minute load is above 30; nothing new above 50. Prefer finishing (review, integrate) over starting. Never trade accuracy for speed: merges stay serial, and a flaky check gets one retry, not a skip.
- Before **any image build** (or any developer whose task builds one): `bash scripts/team/disk-check.sh`. It prunes only the Docker build cache when space is low. If it prints **HOLD**, launch nothing that builds and tell the person.
- The gate-checker and the product-walker both start the end-to-end stack on the same ports: run them one after the other, never together.
- An egm review (`/egm:egm-review`, started only by the person) runs at least 7 reviewer agents, about 177k tokens per 6 reviewers by egm's own measure. While it runs it counts as all 3 heavy agents, so nothing heavy starts. Rules: [plugins.md](plugins.md).
- Knobs are in [settings.md](settings.md).

## 7. The task pipeline

developer, then reviewer, then integrate, then cleanup.

- **Fix rounds.** When the reviewer says `request_changes`, tell the **same developer** with `SendMessage` (give it the review file's path); when it reports back, send the same **reviewer** to check again. At most **2 rounds**. After that the lead planner re-plans the task once (the re-plan prompt: a new brief with the next free number; the old one is marked replaced in `plan.md`). If it still fails, the request gets a Needs-you item for it.
- **A failed integrate check** (`CHECK_FAILED`) is a fix round for the same developer: rebase on `build/<id>` (the failure is often an interaction with tasks merged since), fix, rerun the checks. It counts as one of the two rounds. It needs a new review only if code beyond the fix changed.
- **When the first developer is gone** (an earlier session, a restart): a new developer cannot enter another agent's worktree. Copy the report file in the old worktree (under its `.build/`) into the request folder, check the worktree is clean, then `git worktree unlock` and `git worktree remove --force` it. Do not use `request.sh cleanup` here: it also deletes the branch, which the new developer must check out in its own worktree.
- **After a session restart** agents that were stopped cannot be resumed. Ask the person once whether to relaunch. Before relaunching a developer, save its uncommitted work as a patch and tell the new developer to apply it and review every hunk.
- **Conflict-only rebase.** If the only change since approval is a rebase to resolve a conflict, `git merge-tree` shows a clean merge, and the integrate check passes, no re-review is needed.

## 8. Integration, and keeping up with `main`

`bash scripts/team/request.sh integrate <id> <task> <branch> "<type(scope): title>"` does, one at a time per clone (a lock in the git common directory, shared by all worktrees of the clone):

1. Refuses a task branch that is `main` or a `build/*` branch, and a branch whose diff touches `.build/`.
2. Refuses a branch that contains a SHA listed in `resets` (the merge-reset trap) and prints the `git rebase --onto` fix.
3. Waits for the merge load gate.
4. Squash-merges into the request branch and commits `<title> [<task>]`, plus the optional trailer from `TEAM_COMMIT_TRAILER`.
5. Runs the check command (default `pnpm install --frozen-lockfile --prefer-offline && pnpm check`), with one retry.
6. On failure: records the SHA in `resets`, runs `git reset --hard HEAD~1`, prints `RESULT … CHECK_FAILED <log>`.
7. On success: prints `RESULT … MERGED <sha>`, copies the developer's report into the request folder, pushes `build/<id>` to GitHub (so the branch there holds the real state), and removes the worktree and the branch (unless `--keep`, or the worktree holds uncommitted work).

**Only `RESULT … MERGED <sha>` means merged.** Anything else is not. After it, the coordinator sets the task to `merged` in `board.md`.

### Keeping up with `main`: `request.sh sync`

The request branch takes in a newer `main` by **merging**, never by rebasing, so the task branches in flight stay valid and nothing is force-pushed. The pull request is squash-merged, so these merge commits never reach `main`.

`bash scripts/team/request.sh sync <id>` fetches, merges `origin/main` into `build/<id>`, runs the check (skipped on a tree that already passed), rebuilds the code graph and pushes. It prints `RESULT … SYNCED <sha>` (or `SYNCED up_to_date`). A conflict only in the lockfile is resolved by itself. Any other conflict stops it with nothing changed: it prints one `CONFLICT_FILE <path>` line per file and `RESULT … CONFLICT`.

**Resolving a conflict.** The coordinator never resolves one. It launches a developer with the sync prompt: in its own worktree (which starts at the tip of `build/<id>`) the developer runs `git merge origin/main`, resolves the files named, runs the checks and commits the merge. This is the one case where a developer's branch holds a merge commit. A reviewer checks it like any task. Then `bash scripts/team/request.sh sync <id> --from <branch>` fast-forwards the request branch to it. A conflict in a database migration is never resolved by hand: delete our migration and generate it again on top of theirs.

**When to sync:** when a request this one waited for has merged; at the start of a session on a request more than three days old; before a milestone gate; and inside `request.sh pr`, which does the same merge by itself.

### No duplicate heavy runs

A tree that passed `pnpm check` is never checked again by the scripts. The proof is the git tree hash: equal trees mean identical files, lockfile and scripts included.

- After its own passing `pnpm check` on a clean worktree, the reviewer runs `bash scripts/team/request.sh record-pass <id> <task>` from that worktree. It refuses (`RESULT … REFUSED dirty`) when the worktree is not clean, and otherwise appends the tree to `checked-trees` in the request folder of the coordinator's checkout, printing `RESULT … RECORDED <short tree>`.
- `integrate` skips its check when the squash commit's tree is listed (it prints `MERGED <sha> (check skipped: tree checked in review)`). `sync` and `pr` skip theirs the same way. A check that runs and passes records its tree.
- The scripts run the check when in doubt: the request branch moved after the review, a merge changed the tree, the worktree was dirty, `checked-trees` is missing, or `TEAM_ALWAYS_CHECK=1`.
- Who runs what, once: the developer runs targeted tests while working and `pnpm check` once at the end (again only if code changed after it). The reviewer runs Verify and the full `pnpm check` independently, then `record-pass`. The gate-checker skips `pnpm check` on a tip whose tree is recorded and says so, but always runs the integration suites and the e2e it is asked to. CI on GitHub is not affected by this.

## 9. Verify, specialists, PR, close

1. **Verify:** the reviewer (small) or the gate-checker (medium) runs the request's Verify and `pnpm check` and writes `verify.md`. A failure after integrate cannot go back to a task's developer (its worktree is gone): the lead planner writes a fix brief with the re-plan prompt, then developer, reviewer, integrate as usual. Two such rounds at most, then a Needs-you item.
2. **Specialists** from the kind table. The product walk writes `walk.md`. A security or infra request gets a reviewer pass over the whole request diff (`reviews/request-<kind>-r<k>.md`).
3. **PR:** write the body to `.build/requests/<id>/pr.md` from `templates/pr-body.md` (it carries the Verify and walk results and ends with `Request: <id>`), then `bash scripts/team/request.sh pr <id> --title "<conventional title>" --body-file .build/requests/<id>/pr.md`. It merges `origin/main` in if that moved (a conflict stops it, as in `sync`), reruns the check, pushes only `build/<id>`, and opens or updates the PR into `main`. With no remote it prints `NO_REMOTE` and the coordinator tells the person.
4. **Needs you:** "Open <link>, wait for the checks to turn green, read the Summary, click **Squash and merge**." If GitHub says the branch is out of date, run `request.sh pr` again. `/build` never merges a PR unless the person says so in this session.
5. **Close:** `bash scripts/team/request.sh close <id>` after the merge: back to an up-to-date `main`, the local and the GitHub branch removed, any `db-schema` claim released. Then move each line of `follow-ups.md` to `.build/backlog.md`, naming the request, and copy any accepted decision that is not yet in `docs/decisions.md` into a follow-up line, so it is not lost.
6. **Other endings.** `close <id> --abandon` for a request that is dropped (it closes an open pull request and removes the branch from GitHub; say why in `board.md` first). `close <id> --no-pr` for a spike, which ends with findings and no pull request. `close <id> --handover` after `request.sh push <id>`, when another builder takes over ([several-builders.md](several-builders.md)).
7. **Large requests:** `request.sh next <id>` between milestones checks the milestone PR merged, and that `build/<id>` holds nothing beyond that PR's head, then recreates `build/<id>` from the new `origin/main`. It prints `OLD_TIP=<sha>`. No developer should be running across a `next`; if one is, it moves its branch with `git rebase --onto build/<id> <OLD_TIP>`.

## 10. Worktrees and git safety

- **Why `worktree.baseRef` is `"head"`.** `/build` checks out `build/<id>` in the coordinator's checkout, so with `"head"` every developer worktree starts from the request branch tip, including tasks already merged. `"fresh"` would start from `origin/main` and lose them.
- **Isolation is enforced by Claude Code.** An isolated subagent cannot edit or write a path in the main checkout, cannot run Bash with its working directory there, and cannot redirect git there. So a developer writes its report inside its own worktree, at `.build/requests/<id>/reports/T<n>.md` (git-ignored), and returns that absolute path; the reviewer reads it there, and `integrate` copies it to the request folder before it removes the worktree.
- A task that commits nothing (Verify, a spike, a spec) runs **without isolation**.
- Reviewers run without isolation and make their own detached worktree with `git worktree add --detach` for checks and mutation probes, then remove it.
- **A second request in one clone** runs in a session started with `claude --worktree <id>`. The integrate lock is per clone (all its worktrees share it); the load gate looks at the whole computer. Such a request takes the `db-schema` claim like any other (`bash scripts/team/request.sh claim <id> db-schema`) before it changes the database schema. More than one person building at once: [several-builders.md](several-builders.md).
- **Locked leftovers.** Claude Code locks a worktree while an agent runs. After a stopped agent, use `git worktree remove -f -f` (or `git worktree unlock` first).
- **Pushing.** Only `request.sh` pushes (`new`, `integrate`, `sync`, `pr`, `push`), and only `build/<id>` and the team claim `claim/<name>`. A force push happens only inside `request.sh`, with a lease, over exactly the commit this checkout pushed or adopted; never by hand.
- **Guards, in order of strength.** The ruleset on GitHub (`docs/runbooks/github-setup.md`) is the real guard of `main`. The local push guard and the `deny` rules in `.claude/settings.json` only catch accidents; `git push --no-verify` is forbidden. The scripts refuse the destructive cases they know (deleting `main` or a request branch, removing a worktree with uncommitted work).

## 11. Needs you

The coordinator adds a block to the request's `needs-user.md` (and carries on with other work) when:

- an action needs a **real account** (the hosting provider, GitHub settings, a domain, an AI model, payment or email provider);
- a task is **blocked after its re-plan**;
- a gate or the Verify **fails twice**;
- anyone wishes to **change a fixed decision**;
- a product question only the person can answer.

How: one block per action from `templates/needs-you.md`, with its checkbox `- [ ]`, naming the task or work package it holds up. A subagent that hits one of these returns `blocked` and says in its report exactly what the person must do. Then tell the person in the session, **with every step written out in the message**, not a pointer to a runbook. Never ask for a secret in chat or in a file: secrets go only into the local `.env` file or the cloud's secret store. The person ticks the box (or says it is done, and the coordinator ticks it); the coordinator sees it at its next cycle.

## 12. Session budget, handoffs and the loop

- Run at most about **80 delegations** or **6 cycles** per session. Then write `.build/requests/<id>/handoffs/<n>.md` (template `templates/handoff.md`).
- Then open the next session. Small and medium: `/build resume <id>`. Large: `Read ORCHESTRATE.md and run request <id>.` If `TEAM_OPEN_SESSION` is set, run `$TEAM_OPEN_SESSION "<repo>" "<that text>" opus`; if not, print one line for the person: `claude --model opus "<that text>"`. This session then stops.
- **Do not chain** when the next step needs the person to test or run something first. Write the handoff, stop, and ask the person in this session.
- The new session finds the request folder with `request.sh status`, reads the newest hand-off file, and shows the open Needs-you items first. On a computer that has no folder for the request, it is a hand-over from another builder ([several-builders.md](several-builders.md)).
- **Loop mode** (`scripts/build-loop.sh <id>`, a fresh `claude -p` session per cycle). A cycle advances the request until the next wait: a "go", a Needs-you item, or a pull request. It never asks a question: it creates the Needs-you item instead. Each cycle starts by looking at what the request was waiting for (are the Needs-you items ticked, is the pull request merged) and continues from there. It ends with `bash scripts/team/request.sh mark <id> <status>`:

| Status | When |
|---|---|
| `running` | Work remains and nothing waits for a person. The loop runs another cycle. |
| `waiting_go` | A plan is shown and waits for the person's "go". The loop stops; the person says go in a `/build` session, or reruns the loop to mean go. |
| `needs_user` | Nothing can move until a Needs-you item is done. The loop stops; rerun it afterwards. |
| `pr_open` | A pull request waits for the person (`request.sh pr` sets this itself). The loop stops; rerun it after merging. |
| `done`, `cancelled`, `handed_over` | Set by `request.sh close`. The loop has nothing to run. |

  (`triage`, `planning` and `verifying` also exist for a session that stops in the middle of those steps.)

## 13. Large requests

`ORCHESTRATE.md` runs them. The request folder holds `spec.md`, `design.md`, `plan.md`, `fixed-decisions.md`, the gate criteria of each milestone (`milestones/M<n>.md`) and the work packages (`wp/WP-<n>.md`). The person says go. Then work packages run per milestone, each planned into briefs when it starts, with a gate checker per milestone, and **one PR per milestone**. Every planner of a work package names `fixed-decisions.md` in each brief. The first task of the first work package copies the fixed decisions into `docs/decisions.md`.

## 14. Decisions

- One log: `docs/decisions.md`. Ids are `D-1`, `D-2`, ...: an entry takes the next free number at merge. If `main` took that number in the meantime, renumber yours.
- A proposed decision is written in the request's `decisions.md`. An accepted one is copied into the log by the task that owns it. The entry states the decision in full and stands on its own.
- A change to an interface the project has marked as frozen needs an entry.
- A plan's fixed decisions are final for the agents working under it. Anyone who disagrees says so in their report; only the person changes one.
