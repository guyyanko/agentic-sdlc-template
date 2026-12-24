# Step lists by size

The coordinator follows one list. `<id>` is the request id (`20260105-<slug>`); `REQ_DIR` is the request folder `.build/requests/<id>/`. Tasks are `T1`, `T2`, ... in `REQ_DIR`. Keep `board.md` and `needs-user.md` true after every step (`docs/process/board.md`). Prompts are in [prompts.md](prompts.md). Mechanics are in `docs/process/protocol.md`.

Every delegation returns the contract in `protocol.md` section 3. Of the file it names, read only the `## Summary`, and only when you must decide. From the plan you also read the `## Tasks` table: it gives each task's group, what it depends on, and its title (the title you pass to `integrate`).

## Rules that apply to every size

**Task pipeline.** developer, then reviewer, then integrate.

**Spec and design** (medium and large; a small request only when the person asks for it). A `feat` request people will see whose `request.md` has no acceptance criteria yet gets a `product-manager` pass first (`spec.md`). If it adds or changes screens, a `ux-designer` pass follows (`design.md`). Skip both for bug fixes, refactors, infra and chores, and when the person already wrote what they want precisely. Their open questions for the person become `needs-user.md` blocks: show them before planning.

**The whole product** is not specified this way: it has its own steps ("Product definition" below), and comes before the first `feat` request. If `docs/product/definition.md` does not exist and the person asks for a feature, say so and propose `/build define the product` first.

**Screen tasks.** A task whose brief's `**Skills:**` line names `unslop:unslop` gets the UNSLOP paragraph in its developer prompt; a missing plugin is reported, never installed (SKILL.md section 8).

**An egm review (person-run).** Required ask for the stack plan of a product definition: the coordinator asks for it and waits. Offered (recommended) for a large request's plan. For medium only if the person asks, never for small requests, and never in loop mode: in loop mode nothing is offered or asked, and a product-definition stack plan ends at `waiting_go`; the ask happens in the next interactive session. Rules: `docs/process/plugins.md`. Steps for the coordinator:
1. Tell the person, with every step written out, how to run it: a new terminal in this checkout, `claude`, then `/egm:egm-review .build/requests/<id>/plan.md` (plus `.build/requests/<id>/definition.md` for a stack plan); decline any save into the repo.
2. Launch nothing heavy until the person says it is done: it counts as all 3 heavy agents.
3. Copy `.build/egm/consolidated_review_report.md` to `REQ_DIR/egm-review.md`. The person picks egm's "Consolidated report" mode, never "Resolve findings with agent", which edits the plan. If only stage reports exist, join every `*_report.md` there into that one file.
4. Send the lead planner the "After a person-run egm review" prompt (`SendMessage` to the same planner, or a new `lead-planner`).
5. Show the person the plan's `## egm review` section with the Summary before "go".
For the stack plan, go on only after the person says "egm review done" or says explicitly to skip it; then follow steps 3 to 5 for "done" and go straight on for a skip. For every other plan, if the person declines, go on.

**Retries.** The reviewer returns `request_changes`:
1. Round 1: `SendMessage` the same developer with the review file's path; when it reports back, `SendMessage` the same reviewer to check again.
2. Round 2: the same again.
3. Still failing: launch a `lead-planner` once with the re-plan prompt (a new brief with the next free number), then one more developer and reviewer pass.
4. Still failing: a needs-you item (SKILL.md section 8); continue other work.

**Integrate.** After approval run `bash scripts/team/request.sh integrate <id> T<n> <branch> "<type(scope): title>"`, one task at a time.
- Only a line `RESULT ... MERGED <sha>` counts as merged. Set the task's `board.md` row to `merged`.
- `REFUSED reset_trap <sha>`: it also prints a `fix:` line with a `git rebase --onto` command. Send that line to the same developer, who runs it, reruns the checks and reports; then integrate again.
- `CONFLICT`: the same developer rebases on `build/<id>` and reports. If only the conflict changed, `git merge-tree` is clean and the integrate check passes, no re-review is needed.
- `CHECK_FAILED <log>`: a fix round to the developer: it rebases on `build/<id>`, fixes and reruns the checks. Give it the log path; do not read the log yourself. It counts as one of the two rounds, and needs a new review only if code beyond the fix changed.
- A line `skipped <branch>: its worktree has uncommitted work` after a merge: the task is merged, but the developer left files behind. Look at what they are (names only) and then run `request.sh cleanup <id> <branch> --force`.
- Any other `RESULT` line (`REFUSED dirty`, `REFUSED not_a_task_branch`, `LOAD_TIMEOUT`, `NOTHING`): it is not merged. Read the word, fix the cause, or tell the person.

**Verify.** Small: the reviewer runs the request Verify. Medium: the `gate-checker` does. A failure found after integrate (Verify, the product walk, or a `request_changes` from a whole-request security or infra pass) cannot go back to a developer, because integrate has removed the task worktrees and branches. Launch the `lead-planner` with the re-plan prompt to write a fix brief (the next task number, quoting the finding), then developer, reviewer and integrate as usual. Two such rounds at most, then a needs-you item.

**Keeping up with `main`.** Run `bash scripts/team/request.sh sync <id>` when a request this one waited for has merged, and at the start of a session when the request is more than three days old. `SYNCED`: go on. `CONFLICT` (it lists the files): launch a developer with the sync prompt, a reviewer for its branch, then `request.sh sync <id> --from <branch>` (`REFUSED not_a_sync_branch` means `main` moved again meanwhile: the developer merges once more). `CHECK_FAILED <log>`: the new `main` breaks this request: a fix brief from the lead planner, then sync again.

**The database schema.** Before a task that changes the schema starts, the claim must be ours: `bash scripts/team/request.sh claim <id> db-schema` prints `CLAIMED` (the planner normally took it already). `REFUSED claimed <their id>`: that task waits until their request merges; then `sync`, then start it. A second request in the same clone claims it too.

**Other work in flight.** When a second request is open on this project (another session in this clone, or another builder: `docs/process/several-builders.md`), run `bash scripts/team/request.sh overlap <id>` before "go" and keep tasks off the files it changes.

## Small

1. **Intake and triage** (SKILL.md section 3). State the one-line plan. Ask questions only if they change it.
2. `request.sh new`, then `request.md` and `board.md`.
3. **Plan and task.** Write `REQ_DIR/plan.md` (10 lines, from `docs/process/templates/plan.md`, with a `Verify for the whole request` block) and `REQ_DIR/tasks/T1.md` from `docs/process/templates/task-brief.md` (its Safety block filled). Name the files with the `codegraph` tools and `git grep`; if you cannot name them with confidence, launch a `lead-planner` instead (it is then a one-task plan). Bug fix: the task holds the failing test (RED) before the fix. Refactor: characterization tests come first, so it is a medium request. Add the task to `board.md`.
4. `load.sh devs`, then launch the `developer` in the background (developer prompt).
5. **Review.** Launch the `reviewer` (reviewer prompt, plus the specialist add-on for the kind). It also runs the request Verify and writes `REQ_DIR/verify.md`.
6. `approve`: integrate. `request_changes`: the retry rules.
7. **Specialists** as the kind needs (SKILL.md section 7). Any request that changes what people see: the `product-walker`.
8. The pull request (SKILL.md section 9).
9. After the merge: `request.sh close <id>`; move the follow-ups to `.build/backlog.md`.

## Medium

1. **Intake and triage**, then `request.sh new`, `request.md`, `board.md`.
2. **Spec and design** if the rule above says so: `product-manager`, then `ux-designer`.
3. **Plan.** Launch the `lead-planner` (planner prompt, plus the specialist add-on for the kind). Output: `REQ_DIR/plan.md` and 2 to 6 briefs `tasks/T<n>.md` in parallel groups; proposed decisions in `decisions.md`; the `db-schema` claim taken if the plan changes the schema. Add the tasks to `board.md`.
4. **Before "go".** If a second request is open, run the overlap check above; on a shared file, send the planner back (`SendMessage`). If the person asks for an egm review: see the rules above. Then show the plan `## Summary` and any open decisions and questions. Wait for "go".
5. **Build.** Per group: `load.sh devs` and the limits of `protocol.md` section 6, then launch developers in the background; start a later group once the tasks it depends on are merged. Run `disk-check.sh` first if a task builds images.
6. **Review.** When a developer returns `done`, launch a `reviewer` for that task. Reviewers are heavy too: count them.
7. **Integrate** approved tasks, serially, in group order. Update `board.md` each time.
8. **Verify.** Launch the `gate-checker` (Verify prompt). It writes `REQ_DIR/verify.md`.
9. **Specialists** (SKILL.md section 7): for a security or infra kind, a `reviewer` with the whole-request prompt and that specialist appended; then the `product-walker` for anything people see (after the gate-checker has returned: they use the same ports).
10. PR and close as in Small steps 8 and 9.

## Product definition

For "define the product", "plan the whole product", or a change of its direction. It ends with documents and decisions, never with product code. Kind `chore`, size `medium`.

1. **Intake and triage**, then `request.sh new`, `request.md`, `board.md`.
2. **Definition.** Launch the `product-manager` with the product definition variant. Output: `REQ_DIR/definition.md`. Its questions for the person that block the plan become `needs-user.md` blocks.
3. **The person answers.** Show the Summary, the first version's scope, the milestones and every question with its recommended answer, written out in your message. Send the answers back to the same product manager. Repeat until they say the definition is right.
4. **Design.** Launch the `ux-designer` with the first-version variant. Output: `REQ_DIR/design.md`.
5. **Stack and order of work.** Launch the `lead-planner` with the "After a product definition" variant. Output: `REQ_DIR/plan.md`, proposed decisions for the stack in `decisions.md`, and briefs that change docs only.
6. Ask for an egm review and wait for "egm review done" or an explicit skip from the person: see the rules above. Then show the plan and the decisions. Wait for "go". Then go on from Medium step 5. The pull request puts the definition, the glossary and the decisions in git.
7. Each milestone of the definition is then its own `/build` request.

## Spike

A spike answers a question and merges nothing.

1. **Intake and triage**, then `request.sh new` (kind `spike`), `request.md`, `board.md`.
2. Write `REQ_DIR/plan.md`: the questions, the time box, what to do when it runs out (`docs/process/specialists/spike.md`).
3. Launch a `gate-checker` with the spike prompt. It writes `REQ_DIR/findings.md`.
4. Tell the person the Summary of `findings.md`.
5. `bash scripts/team/request.sh close <id> --no-pr`. If the person wants the findings kept in the repo, that is a new small `chore` request.

## Large

1. **Intake and triage.** `request.sh new`, `request.md`, `board.md`.
2. **Spec, design, plan.** Launch the `product-manager`, then the `ux-designer`, then the `lead-planner` with the large variant: `REQ_DIR/plan.md`, `fixed-decisions.md`, one `milestones/M<n>.md` per milestone with its gate criteria, and one `wp/WP-<n>.md` per work package (goal, blocked by, areas, milestone). No task briefs yet: each work package is planned when it starts. Put the work-package and gate tables in `board.md`.
3. Offer an egm review first: see the rules above. Show the plan Summary, the milestones and the fixed decisions. Wait for "go". Note the go in `board.md`.
4. **Run `ORCHESTRATE.md`** with this request: work packages per milestone (planner, developers, reviewers, serial integrate, a `gate-checker` gate per milestone, a product walk where people see the result).
5. **One PR per milestone.** At each gate pass: write `pr.md`, run `request.sh pr`, send the Squash and merge message, and after the merge run `request.sh next <id>` for the next milestone. After the last milestone's merge run `request.sh close <id>` instead.
