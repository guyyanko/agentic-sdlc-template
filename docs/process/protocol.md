# Protocol: the mechanics of `/build`

For agents and for anyone who wants the details. The one-page version is [README.md](README.md). What is written where, and when, is [board.md](board.md).

## 1. Roles and delegation

- **Who writes the big picture.** Only the coordinator edits `board.md`, `needs-user.md`, `request.md` and `.build/backlog.md`, at the fixed moments of [board.md](board.md) section 3. Every other role writes only its own file (the product manager writes `spec.md`, not `request.md`). A planning role puts its questions for the person in its report; the coordinator turns them into `needs-user.md` blocks.
- **Flat.** Only the coordinator (the main session, in `/build` or `ORCHESTRATE.md`) delegates, through the Agent tool with `subagent_type: "<role>"`. Role files carry `disallowedTools: Agent`. A subagent with a task follows it and never starts `/build`.
- **Roles:** their models and isolation are in [README.md](README.md), "Roles". The coordinator should run on Opus or Fable.
- Specialists are not roles. They are prompt add-ons from `docs/process/specialists/` appended to a reviewer or planner prompt (and, for a bug fix, the developer prompt).

## 2. Request id, branch and folder

- A request's id is the day it started plus a slug: `20260105-sign-in`, matching `^[0-9]{8}-[a-z0-9][a-z0-9-]{1,40}$`. Branch: `build/<id>`. `bash scripts/team/request.sh new <slug> [--kind K] [--size S]` makes the id from today, creates the branch and the folder, pushes the branch at once when there is an `origin`, and refuses when the branch already exists here or on `origin`. `devflow start` (section 9) runs it.
- A task is a line of the plan, with the id `T<n>` (`T1`, `T2`, ...). That id names the brief, the report and the reviews, is what `request.sh integrate` takes, and ends the squash commit title (`feat(web): … [T1]`).
- **Inside a work package that an orchestrator runs on a large request's branch, every task id carries the work package: `WP-101-T1`.** A work package's number is its milestone's digit and then two digits (`WP-101`, `WP-102` in M1, `WP-201` in M2). Wherever a prompt, a role file or a template says `T<n>`, read the full id there: in file names (`tasks/WP-101-T1.md`), in `REF`, in commit tags and in `request.sh` arguments.
- **Everything about a request is in its folder** ([board.md](board.md) section 2): `.build/requests/<id>/` at the root of the coordinator's checkout. It is git-ignored and stays on this computer. Beside the request folders are `.build/backlog.md` (the backlog for all requests) and `.build/egm/` (egm's output).

```
.build/requests/<id>/
  meta              # id, kind, size, branch, pr, status (request.sh writes it; the loop script reads it)
  issue             # the Linear issue's id, if any (devflow start); finish adds a 2nd line once it dealt with it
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
  follow-ups.md     # out-of-scope findings, one "- " line each; moved to the backlog at close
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

- **Why the detail is local.** It is noise in Git. What lasts goes into the pull request body and `docs/decisions.md`; the folder can be deleted after the request closes.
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
2. Your state is the return contracts you received, `devflow status <id>`, the request folder's `board.md` and its `log`. At the start of each cycle read the open items in `needs-user.md`, and look at any request yours is waiting for.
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

- **Fix rounds.** When the reviewer says `request_changes`, tell the **same developer** with `SendMessage` (give it the review file's path); when it reports back, send the same **reviewer** to check again. At most **2 rounds**. After that the lead planner re-plans the task once (the re-plan prompt: a new brief with the next free number; the old one is marked replaced in `plan.md`, and its row in `board.md` is `replaced`). If it still fails, the request gets a Needs-you item for it.
- **A failed integrate check** (`CHECK_FAILED`) is a fix round for the same developer: rebase on `build/<id>` (the failure is often an interaction with tasks merged since), fix, rerun the checks. It counts as one of the two rounds. It needs a new review only if code beyond the fix changed.
- **When the first developer is gone** (an earlier session, a restart): a new developer cannot enter another agent's worktree. Copy the report file in the old worktree (under its `.build/`) into the request folder, check the worktree is clean, then `git worktree unlock` and `git worktree remove --force` it. Do not use `request.sh cleanup` here: it also deletes the branch, which the new developer must check out in its own worktree.
- **After a session restart** agents that were stopped cannot be resumed. Ask the person once whether to relaunch. Before relaunching a developer, save its uncommitted work as a patch and tell the new developer to apply it and review every hunk.
- **Conflict-only rebase.** If the only change since approval is a rebase to resolve a conflict, `git merge-tree` shows a clean merge, and the integrate check passes, no re-review is needed.

## 8. Integration, and keeping up with `main`

`bash scripts/team/request.sh integrate <id> <task> <branch> "<type(scope): title>"` merges one task at a time: it squash-merges the branch into `build/<id>` as `<title> [<task>]`, runs the check (with one retry), pushes `build/<id>`, copies the developer's report into the request folder and removes the worktree and the branch (`--keep`, or uncommitted work, keeps them).

It refuses:

- a task branch that is `main` or a `build/*` branch, and a branch whose diff touches `.build/`;
- a branch that contains a SHA listed in `resets` (the merge-reset trap), and prints the `git rebase --onto` fix.

It answers:

- `RESULT … MERGED <sha>`: merged. The coordinator sets the task to `merged` in `board.md`.
- `RESULT … CHECK_FAILED <log>`: the merge was undone and its SHA listed in `resets`. A fix round (section 7).
- any other word (`CONFLICT`, `REFUSED …`, `LOAD_TIMEOUT`, `LOCK_TIMEOUT`, `NOTHING`): not merged. What to do for each: `.claude/skills/build/sizes.md`, "Integrate".

**Only `RESULT … MERGED <sha>` means merged.** Anything else is not.

### Keeping up with `main`: `request.sh sync`

The request branch takes in a newer `main` by **merging**, never by rebasing, so the task branches in flight stay valid and nothing is force-pushed.

`bash scripts/team/request.sh sync <id>` merges `origin/main` into `build/<id>`, runs the check and pushes. It prints `RESULT … SYNCED <sha>` (or `SYNCED up_to_date`). A conflict only in the lockfile is resolved by itself. Any other conflict stops it with nothing changed: it prints one `CONFLICT_FILE <path>` line per file and `RESULT … CONFLICT`. `CHECK_FAILED <log>` means the new `main` breaks this request: a fix brief from the lead planner, then sync again.

**Resolving a conflict.** The coordinator never resolves one. It launches a developer with the sync prompt: in its own worktree (which starts at the tip of `build/<id>`) the developer runs `git merge origin/main`, resolves the files named, runs the checks and commits the merge. This is the one case where a developer's branch holds a merge commit. A reviewer checks it like any task. Then `bash scripts/team/request.sh sync <id> --from <branch>` fast-forwards the request branch to it (`REFUSED not_a_sync_branch` means `main` moved again meanwhile: the developer merges once more). A conflict in a database migration is never resolved by hand: delete our migration and generate it again on top of theirs.

**When to sync:** when a request this one waited for has merged; at the start of a session on a request more than three days old; before a milestone gate; and inside `request.sh pr` (run by `devflow publish`), which does the same merge by itself.

### No duplicate heavy runs

A tree that passed `pnpm check` is not checked again by the scripts: equal git tree hashes mean identical files, lockfile and scripts included.

- After its own passing `pnpm check` on a clean worktree, the reviewer runs `bash scripts/team/request.sh record-pass <id> <task>` from that worktree (`RESULT … REFUSED dirty` when it is not clean).
- `integrate`, `sync` and `pr` then skip their check for that same tree, and run it in any doubt. `TEAM_ALWAYS_CHECK=1` makes them always run it.
- Who runs what, once: the developer runs targeted tests while working and `pnpm check` once at the end (again only if code changed after it). The reviewer runs Verify and the full `pnpm check` independently, then `record-pass`. The request's Verify may skip `pnpm check` on a tip whose tree is recorded; the gate-checker says so when it does, and always runs the integration suites and the e2e it is asked to. CI on GitHub is not affected by this.

## 9. Verify, specialists, PR, close

**The lifecycle commands** are run as `bash scripts/devflow/devflow.sh <command>` (written `devflow <command>`). Without a `devflow.config.json` there is no Linear and nothing else changes. If `devflow` cannot run, `request.sh` does the same git steps, and the checks of `publish`, the follow-ups and Linear are done by hand.

1. **Verify,** after the tasks are integrated: the reviewer that approved the task (small) or the gate-checker (medium) runs the request's Verify and `pnpm check` on `build/<id>` and writes `verify.md` with its `Commit: <full id>` (`pnpm check` may be skipped when the tip's tree is in `checked-trees`). A new run replaces that file, never adds to it. A failure found after integrate (Verify, product walk, or a `request_changes` from a whole-request security or infra pass) cannot go back to a task's developer, whose worktree is gone: the lead planner writes a fix brief with the re-plan prompt (next task number, quoting the finding), then developer, reviewer, integrate, and the Verify again. Two such rounds at most, then a Needs-you item. After a `request_changes`, that whole-request pass is done again too (next `r<k>`); a gate is run again after a later fix.
2. **Specialists** from the kind table. The product walk writes `walk.md`. A security or infra request gets a reviewer pass over the whole request diff (`reviews/request-<kind>-r<k>.md`).
3. **PR:** write `.build/requests/<id>/pr.md` from `templates/pr-body.md` (it carries the Verify and walk results). Run `devflow publish <id> --check`, then `devflow publish <id> --title "<type(scope): title>"` (large: `--milestone M<n>` on both). It lists all that is not ready:
   - `build/<id>` checked out, nothing uncommitted, the request open, `meta` with a known kind and size, not a spike, `log` there.
   - Small and medium: every task in `board.md` is `merged` (a row marked `replaced` does not count), at least one, each with a `[<task>]` commit `main` lacks; every brief in `tasks/` has a row, and no row is outside the task table. The first `Verify:` line of `verify.md` is `Verify: pass`, no line says fail or blocked, and the file is newer than the last merged task.
   - Large: the first `Gate` line of the highest run `gate-M<n>-result-r<k>.md` is `Gate M<n>: pass`; that file says fail or blocked nowhere and is newer than the last merged task and the last `--milestone`; all the milestone's result files are named so.
   - Their `Commit:` is the tip, or only clean merges of `main` follow it; else Verify again.
   - `walk.md`, if there: its first `Product walk:` line is `Product walk: pass`, and none says fail or blocked.
   - The newest `reviews/request-<kind>-r<k>.md` of each kind says approve, after the last merged task; security and infra need one.
   - `pr.md`: the last line is `Request: <id>` (attribution goes above `## Request`); no `<...>` template text, no HTML comment (delete the template's first line), nothing shaped like a key.

   Open Needs-you items and files another request changes are only notes. It then runs `request.sh pr`: merge `origin/main` if it moved (a conflict stops it, as in `sync`), check, push only `build/<id>`, open or update the PR into `main` (an open PR into another branch is refused). A linked issue goes from In Progress to In Review. With no remote it answers `FAILED`: tell the person the branch is local only.
4. **Needs you:** "Open <link>, wait for the checks to turn green, read the Summary, click **Squash and merge**." If GitHub says the branch is out of date, run `devflow publish` again. `/build` never merges a PR unless the person says so in this session.
5. **Close:** after the merge, `devflow finish <id>`. First put any accepted decision not yet in `docs/decisions.md` into a `- ` line of `follow-ups.md`, so it is not lost. It runs `request.sh close` (up-to-date `main`, the local and GitHub branch removed, any `db-schema` claim released), moves the `- ` lines of `follow-ups.md` to `.build/backlog.md` naming the request, sets a linked issue to Done, and lists task branches left over (it removes none). It refuses, removing nothing, when the PR is not merged into `main` or GitHub does not say so, or the branch has commits that neither the merged PR nor `main` has (a late merge of `main` alone is fine). The issue is set to Done once: run again, `finish` leaves it alone. It also leaves alone an issue that another open request here names, and, run again, one that another person holds. `finish` and `publish` answer `FAILED` when Linear could not be asked because of the key or the settings: fix that, run the same command again.
6. **Other endings.** `devflow finish <id> --abandon` drops a request (closes an open PR, removes the branch from GitHub; say why in `board.md` first). `--no-pr` ends a spike: findings, no PR; for another kind it is refused while the branch has commits `main` lacks. `--handover`, after `request.sh push <id>`, when another builder takes over ([several-builders.md](several-builders.md)); the follow-ups stay in the folder. None of the three changes the issue.
7. **Large requests:** `devflow finish <id> --milestone` between milestones runs `request.sh next`: it checks that the milestone PR merged into `main` and `build/<id>` holds nothing beyond its head, recreates `build/<id>` from the new `origin/main` and prints `OLD_TIP=<sha>` (the issue stays as it is). No developer should be running across it; one that is moves its branch with `git rebase --onto build/<id> <OLD_TIP>`. After the last milestone: `devflow finish <id>`.

## 10. Worktrees and git safety

- **`worktree.baseRef` is `"head"`,** so every developer worktree starts from the request branch tip, merged tasks included. `"fresh"` would lose them.
- **Isolation is enforced by Claude Code:** an isolated subagent cannot write, run or use git in the main checkout. So a developer writes its report inside its own worktree, at `.build/requests/<id>/reports/T<n>.md` (git-ignored), and returns that absolute path; the reviewer reads it there, and `integrate` copies it to the request folder before it removes the worktree.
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
- The new session finds the request folder with `devflow status`, reads the newest hand-off file, and shows the open Needs-you items first. On a computer that has no folder for the request, it is a hand-over from another builder ([several-builders.md](several-builders.md)).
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

`ORCHESTRATE.md` runs them, with **one PR per milestone** (their files: section 2). Every planner of a work package names `fixed-decisions.md` in each brief. The first task of the first work package copies the fixed decisions into `docs/decisions.md`.

## 14. Decisions

- One log: `docs/decisions.md`. Ids are `D-1`, `D-2`, ...: an entry takes the next free number at merge. If `main` took that number in the meantime, renumber yours.
- A proposed decision is written in the request's `decisions.md`. An accepted one is copied into the log by the task that owns it. The entry states the decision in full and stands on its own.
- A change to an interface the project has marked as frozen needs an entry.
- A plan's fixed decisions are final for the agents working under it. Anyone who disagrees says so in their report; only the person changes one.
