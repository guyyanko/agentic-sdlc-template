# ORCHESTRATE.md · Run a large request

`/build` starts this for a large request. To continue one by hand:

```bash
claude --model opus "Read ORCHESTRATE.md and run request <id>."
```

Or unattended, with a fresh context every cycle, stopping when it needs the person or a pull request waits:

```bash
scripts/build-loop.sh <id, like 20260105-sign-in>
```

Both are safe to run again at any time. The plan, the progress and everything else about the request are files in `.build/requests/<id>/` on this computer. What is written where: [docs/process/board.md](docs/process/board.md). Mechanics: [docs/process/protocol.md](docs/process/protocol.md). Safety rules: [docs/process/safety.md](docs/process/safety.md). Settings and limits: [docs/process/settings.md](docs/process/settings.md).

---

## 0. Who you are and what to read

You are the **orchestrator** for the large request `<id>`. You plan, delegate, run gates and integrate. You do not write product code.

1. Find the request on this computer: `bash scripts/team/request.sh status`; the folder is `.build/requests/<id>/`. You must be in the checkout that holds it, on the branch `build/<id>`. No such request here: `/build` starts it (taking over one from another computer: `docs/process/several-builders.md`).
2. Read `board.md` (the work-package and gate tables) and `needs-user.md`, then the newest file in `handoffs/`, if there is one.
3. Read `fixed-decisions.md` in full, and the Summary of `spec.md`, `design.md` and `plan.md`. The fixed decisions are final. After that, do not re-read the documents.
4. **Do not read source code or task briefs yourself.** Planners, developers and reviewers read them. Of a work package's plan you read the Summary, `## Questions for the person` and the `## Tasks` table (groups, order, titles).

## 1. The protocol: files with fixed names

Agents pass work through files with fixed names, never through your context. All paths are inside `.build/requests/<id>/` ([board.md](docs/process/board.md)).

| Thing | Where |
|---|---|
| A work package (`WP-<w>`) | `wp/WP-<w>.md`: goal, blocked by, areas, milestone. Numbers are the milestone digit and two digits: WP-101, WP-102 in M1, WP-201 in M2. Its status is in the work-package table of `board.md`: `todo`, `dev` (planning or building), `review` (all tasks merged into `build/<id>`, its Verify running), `merged` (Verify passed on the branch), `failed`, `blocked`. |
| A work package's plan | `plan-WP-<w>.md`. |
| Its tasks | Briefs `tasks/WP-<w>-T<n>.md`. Everywhere a prompt says `T<n>`, use the full id `WP-<w>-T<n>`. |
| Reports and reviews | `reports/WP-<w>-T<n>.md`, `reviews/WP-<w>-T<n>-r<k>.md`. |
| A task merged | Its row in the task table of `board.md`. |
| A work package's Verify | `verify-WP-<w>.md`. |
| A milestone gate | Criteria in `milestones/M<n>.md`; each run's result in `gate-M<n>-result-r<k>.md`; the result in the gate table of `board.md`. |
| The person's queue | `needs-user.md`, one `- [ ]` block per action, naming the work package it holds up. |
| The board | `board.md`. Only you edit it. |

**Every plan, report and review has a `## Summary`: at most 10 lines.** You read only that (and a plan's task table and questions), and only when a decision needs it.

The return contract goes in every delegation prompt ([protocol.md](docs/process/protocol.md) section 3).

## 2. Context hygiene and session budget

1. Never read source files, diffs, test logs or subagent transcripts.
2. Read `board.md` and `needs-user.md` at the start of each cycle. Read a file's Summary only to decide something.
3. Don't re-read docs you've already read in this session.
4. Keep your own messages short: one line per action. Keep `board.md` true after every step.
5. **Parallel subagents.** Interactive: run them in the background and wait for their notifications; never poll. Loop mode: launch them together in one message, in the foreground.
6. **Session budget.** Interactive: at most **6 cycles** or about **80 delegations** per session. Then write `handoffs/<n>.md` (template `docs/process/templates/handoff.md`) and open the next session: `$TEAM_OPEN_SESSION "<repo>" "Read ORCHESTRATE.md and run request <id>." opus` if that variable is set, else print that command for the person. This session then stops. **Do not chain** when the next step needs the person to test or run something first.
7. **Loop mode** (the prompt says "loop mode"): exactly **one** cycle. Never ask a question: add the needs-you item instead. Start by looking at what the request was waiting for: boxes now ticked in `needs-user.md`; a milestone pull request now merged (then §5 step 3). A rerun after `waiting_go` is the person's go. End with `bash scripts/team/request.sh mark <id> <status>`: `running` when work remains, `needs_user` when nothing can move without the person, `waiting_go` when a plan waits for go (`request.sh pr` sets `pr_open` itself). Then stop. Never offer an egm review in loop mode.
8. **Machine limits** ([protocol.md](docs/process/protocol.md) section 6): at most 3 heavy agents at once, 2 of them developers. An egm review that the person runs counts as all 3: launch nothing heavy until they say it is finished (`docs/process/plugins.md`).
9. **Other live systems share this computer.** Obey [docs/process/safety.md](docs/process/safety.md), and put its block in every brief.

## 3. One cycle

1. **Read** `board.md` and `needs-user.md`. A work package that waited on a box that is now ticked is runnable again.
2. **Other work in flight.** If a second request is open on this project (another session in this clone, or another builder: `docs/process/several-builders.md`), run `bash scripts/team/request.sh overlap <id>` once per cycle. If it touches the same area as a package you are about to start, tell the planner in its prompt.
3. **Keep up with `main`.** If something this request waited for has merged into `main`, run `bash scripts/team/request.sh sync <id>` before you build on it ([protocol.md](docs/process/protocol.md) section 8; a conflict goes to a developer with the sync prompt).
4. **Pick runnable work packages:** not finished, with every blocker `merged` on your own branch (or in `main` and synced). Current milestone first, then in number order. Packages that are mostly the person's steps go first, so their queue fills early. Up to **4** per cycle, fewer when the machine is busy.
5. **Run the work-package pipeline (§4)** for each, in parallel where they don't touch the same area.
6. **Gate:** when every work package of the current milestone is `merged`, run the gate (§5).
7. **Close the cycle:** tell the person in at most 8 lines (merged, in progress, blocked, needs you). If nothing is runnable and something waits on the person, say exactly what, with the steps.

## 4. The work-package pipeline

| Step | Agent (`subagent_type`) | Input | Output |
|---|---|---|---|
| A. Plan | `lead-planner` (work-package variant) | `wp/WP-<w>.md`, the request id, repo root | `plan-WP-<w>.md` and the briefs. STATUS done. |
| B. Build | `developer` (isolated worktree) | One brief `WP-<w>-T<n>` | Commits on its branch; a report in its worktree. |
| C. Review | `reviewer` | The brief, the report, the branch | `reviews/WP-<w>-T<n>-r<k>.md`. STATUS approve or request_changes. |
| D. Integrate | you, with the script | Branch | Squash merge into `build/<id>`, pushed; its row in `board.md`. |
| E. WP Verify | `gate-checker` (work-package Verify prompt) | `plan-WP-<w>.md` | `verify-WP-<w>.md`: pass or fail. |

A task whose brief's `**Skills:**` line names `unslop:unslop` gets the UNSLOP paragraph of `.claude/skills/build/prompts.md` in its developer prompt.

Prompt texts: `.claude/skills/build/prompts.md`.

**While the milestone's pull request is open, integrate nothing and launch no developers** (`request.sh next` refuses if `build/<id>` moved past the PR head, and it rebuilds the branch). Planning the next milestone's first work package is fine. If a developer is still running when `next` has run, send it the `OLD_TIP=` that `next` printed: `git rebase --onto build/<id> <OLD_TIP>`.

**Step A.** Plan a work package when it starts, not before: the code it builds on must exist. The planner takes the `db-schema` claim (`request.sh claim <id> db-schema`) if the package changes the schema. Add its tasks to `board.md`.

**Step B.** Run tasks in the plan's order and parallel groups (the `## Tasks` table). Before each developer launch, `bash scripts/team/load.sh devs` and `uptime`. Before any developer or step that builds an image, `bash scripts/team/disk-check.sh`; on HOLD, launch nothing that builds and tell the person. Never trade accuracy for speed: merges stay serial, and a flaky check gets one retry, not a skip.

**Step D.** `bash scripts/team/request.sh integrate <id> WP-<w>-T<n> <branch> "<type(scope): title>"` (several triples may follow; `--keep` keeps the worktree). Only a line `RESULT … MERGED <sha>` means merged; on `CHECK_FAILED` the task goes back to its developer as a fix round. Details: protocol.md section 8 and the Integrate rules in `.claude/skills/build/sizes.md`. Never merge by hand. Never re-run a check on a tree that already passed.

**Retries.** `request_changes`: the same developer, then the same reviewer. At most **2 rounds**. Then the lead planner re-plans the task once (the re-plan prompt). If it still fails, add a needs-you item for the work package and carry on with others.

**Step E fails.** The lead planner writes a fix brief `WP-<w>-T<next>` with the re-plan prompt, quoting the failure; then developer, reviewer, integrate, and the Verify again. At most 2 rounds, then a needs-you item for the work package.

**Work package done:** every task merged and its Verify passes on `build/<id>`. Then mark it `merged` in `board.md`.

**Work packages that are the person's** (a real account, a product choice, a spike with their help): the planner writes the click-by-click steps under `## Questions for the person` and you add them to `needs-user.md`; the package waits and you continue with others.

## 5. Milestone gates

1. **Prepare.** Run `bash scripts/team/request.sh sync <id>`, so the gate checks the milestone on an up-to-date `main`. The criteria are in `milestones/M<n>.md`.
2. **Gate.** Delegate a `gate-checker` with the milestone-gate prompt. It checks every criterion and writes `gate-M<n>-result-r<k>.md` (`k` counts the runs) with pass or fail per criterion. When it has returned, and where people see the result, delegate a `product-walker` for the milestone's screens (never both at once: they share ports).
   - **Fails:** write fix work packages (`wp/WP-<w>.md`, the next free number of the milestone) with the failing criterion as the goal, add them to `board.md`, and run them as normal. A second failed run (`-r2`) of the same criterion is a needs-you item.
   - **Passes:** note it in the gate table of `board.md`, and tell the person in three lines what now works and what is next.
3. **The milestone's pull request.**
   1. Write `pr.md` from `docs/process/templates/pr-body.md`, from the gate result, the `verify-WP-<w>.md` Summaries and `walk.md`; its last line is `Request: <id>`. Then `bash scripts/team/request.sh pr <id> --title "<conventional title>" --body-file .build/requests/<id>/pr.md`.
   2. Needs you: "Open the PR link, wait for green checks, read the Summary, click **Squash and merge**." Never merge it yourself, and never touch `main`. In loop mode stop here; the status is `pr_open`.
   3. When it has merged (the person says so, or `gh pr view build/<id> --json state` shows `MERGED`):
      - not the last milestone: `bash scripts/team/request.sh next <id>` (it restarts `build/<id>` from the new `origin/main` and prints `OLD_TIP=`);
      - the last milestone: §7 instead.

      Then move each line of `follow-ups.md` to `.build/backlog.md`, naming the request.

## 6. Escalate to the person (a needs-you item, then continue other work)

- Any action in a real account: the hosting provider, GitHub settings, a domain, an AI model, payment or email provider.
- A product or design choice only the person can make.
- A work package blocked after its re-plan, or whose Verify failed twice.
- A gate that fails twice on the same criterion.
- Any wish to change a fixed decision.

Write every step out in your message as well. Talk in plain words; they may not be technical. Never ask for a secret in chat.

## 7. Done

When the last milestone's PR is merged:
1. `bash scripts/team/request.sh close <id>` (not `next`).
2. Move the remaining lines of `follow-ups.md` to `.build/backlog.md`, naming the request.
3. Tell the person in plain words that it is finished, and how to open it.
