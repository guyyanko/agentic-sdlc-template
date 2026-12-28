# Step lists by size

## Rules that apply to every size

The coordinator follows one list. `<id>` is the request id (`20260105-<slug>`); `REQ_DIR` is the request folder `.build/requests/<id>/`. Tasks are `T1`, `T2`, ... in `REQ_DIR`. Keep `board.md` and `needs-user.md` true after every step (`docs/process/board.md`). Each step names its prompt: `devflow prompt NAME <id>`, used as SKILL.md section 5 says. Mechanics are in `docs/process/protocol.md`.

What you may read of an agent's file: `protocol.md` section 5 (its form: section 4).

**Task pipeline.** developer, then reviewer, then integrate.

**Spec and design** (medium and large; a small request only when the person asks for it). A `feat` request people will see whose `request.md` has no acceptance criteria yet gets a `product-manager` pass first (`devflow prompt spec <id>`: `spec.md`). If it adds or changes screens, a `ux-designer` pass follows (`devflow prompt design <id>`: `design.md`). Skip both for bug fixes, refactors, infra and chores, and when the person already wrote what they want precisely. Their open questions for the person become `needs-user.md` blocks: show them before planning.

**The whole product** is not specified this way: it has its own steps ("Product definition" below), and comes before the first `feat` request. If `docs/product/definition.md` does not exist and the person asks for a feature, say so and propose `/build define the product` first.

**Screen tasks.** For a task whose brief's `**Skills:**` line names `unslop:unslop`, the command adds the UNSLOP paragraph to the developer prompt; a missing plugin is reported, never installed (SKILL.md section 8).

**An egm review (person-run).** Required ask for the stack plan of a product definition: the coordinator asks for it and waits. Offered (recommended) for a large request's plan. For medium only if the person asks, never for small requests, and never in loop mode: in loop mode nothing is offered or asked, and a product-definition stack plan ends at `waiting_go`; the ask happens in the next interactive session. Rules: `docs/process/plugins.md`. Steps for the coordinator:
1. Tell the person, with every step written out, how to run it: a new terminal in this checkout, `claude`, then `/egm:egm-review .build/requests/<id>/plan.md` (plus `.build/requests/<id>/definition.md` for a stack plan); decline any save into the repo.
2. Launch nothing heavy until the person says it is done: it counts as all 3 heavy agents.
3. Copy the report from `.build/egm/` to `REQ_DIR/egm-review.md` as `docs/process/plugins.md` says (never egm's "Resolve findings with agent", which edits the plan).
4. Send the lead planner `devflow prompt plan-egm <id>` (the line goes to the same planner, or a new `lead-planner`).
5. Show the person the plan's `## egm review` section with the Summary before "go".
For the stack plan, go on only after the person says "egm review done" or says explicitly to skip it; then follow steps 3 to 5 for "done" and go straight on for a skip. For every other plan, if the person declines, go on.

**Retries.** The reviewer returns `request_changes`:
1. Round 1: `devflow prompt fix <id> T<n>` to the same developer; when it reports back, `devflow prompt review-again <id> T<n>` to the same reviewer. A developer that cannot be reached: `developer-again` (`protocol.md` section 7).
2. Round 2: the same again.
3. Still failing: `devflow prompt replan <id> --from tasks/T<n>.md --from reviews/T<n>-r<k>.md` once (a new brief with the next free number), then one more developer and reviewer pass.
4. Still failing: a needs-you item (SKILL.md section 8); continue other work.

**Integrate.** After approval run `bash scripts/team/request.sh integrate <id> T<n> <branch> "<type(scope): title>"`, one task at a time.
- Only a line `RESULT ... MERGED <sha>` counts as merged. Set the task's `board.md` row to `merged`.
- `REFUSED reset_trap <sha>`: it also prints a `fix:` line with a `git rebase --onto` command. Send it with `devflow prompt fix <id> T<n> --note "<that command>"`; the developer runs it, reruns the checks and reports; then integrate again.
- `CONFLICT`: `fix` with `--note "integrate answered CONFLICT"`. If only the conflict changed, `git merge-tree` is clean and the integrate check passes, no re-review is needed.
- `CHECK_FAILED <log>`: `fix` with `--from logs/<its name>`; do not read the log yourself (a log over 1,000,000 bytes is refused: name it in `--note`). It counts as one of the two rounds, and needs a new review only if code beyond the fix changed.
- A line `skipped <branch>: its worktree has uncommitted work` after a merge: the task is merged, but the developer left files behind. Look at what they are (names only) and then run `request.sh cleanup <id> <branch> --force`.
- Any other `RESULT` line (`REFUSED dirty`, `REFUSED not_a_task_branch`, `LOAD_TIMEOUT`, `NOTHING`): it is not merged. Read the word, fix the cause, or tell the person.

**Verify.** Always after integrate, on `build/<id>`. Small: `devflow prompt verify-small <id> T<n>`, to the reviewer that approved the task, or a new `reviewer` if it cannot be reached. Medium: `devflow prompt verify <id>`. A pull request opens only for the commit in `verify.md`'s `Commit:` line. Only a clean merge of main may follow it; after a merge with a resolved conflict Verify runs again. A failure found after integrate: `protocol.md` section 9, step 1.

**Keeping up with `main`.** Run `bash scripts/team/request.sh sync <id>` when a request this one waited for has merged, and at the start of a session when the request is more than three days old. What it answers, and what to do: `protocol.md` section 8.

**The database schema.** A task that changes the schema starts only when the claim is ours: `bash scripts/team/request.sh claim <id> db-schema` prints `CLAIMED` (the planner normally took it already). `REFUSED claimed <their id>` and the rest: `docs/process/several-builders.md`, "The database schema claim".

**Other work in flight.** When a second request is open on this project (another session in this clone, or another builder: `docs/process/several-builders.md`), name it in `notes.md`, run `devflow look <id>` before "go" and keep tasks off the files it changes.

## Small

1. **Intake and triage** (SKILL.md section 3). State the one-line plan. Ask questions only if they change it.
2. `devflow start` (SKILL.md section 4), then `request.md`, `notes.md` and `board.md`.
3. **Plan and task.** Write `REQ_DIR/plan.md` (10 lines, from `docs/process/templates/plan.md`, with a `Verify for the whole request` block) and `REQ_DIR/tasks/T1.md` from `docs/process/templates/task-brief.md` (its `## Safety rules`: only what is special for the task, or `none`). Name the files with the `codegraph` tools and `git grep`; if you cannot name them with confidence, use `devflow prompt plan <id>` instead (a one-task plan). Bug fix: the task holds the failing test (RED) before the fix. Refactor: characterization tests come first, so it is a medium request. Add the task to `board.md`.
4. `load.sh devs`, then `devflow prompt developer <id> T1`.
5. **Review.** `devflow prompt reviewer <id> T1`.
6. `request_changes`: the retry rules. `approve`: integrate, and after `MERGED` `devflow prompt verify-small <id> T1` to the same reviewer, which writes `REQ_DIR/verify.md`.
7. **Specialists** as the kind needs (SKILL.md section 7). Any request that changes what people see: `devflow prompt walk <id>`.
8. The pull request (SKILL.md section 9).
9. After the merge: `devflow finish <id>`.

## Medium

1. **Intake and triage**, then `devflow start`, `request.md`, `notes.md`, `board.md`.
2. **Spec and design** if the rule above says so: `spec`, then `design`.
3. **Plan.** `devflow prompt plan <id>`. Output: `REQ_DIR/plan.md` and 2 to 6 briefs `tasks/T<n>.md` in parallel groups; proposed decisions in `decisions.md`; the `db-schema` claim taken if the plan changes the schema. Add the tasks to `board.md`.
4. **Before "go".** If a second request is open, run the overlap check above; on a shared file, `devflow prompt plan <id> --note "<the files to keep off>"`, to the same planner. If the person asks for an egm review: see the rules above. Then show the plan `## Summary` and any open decisions and questions. Wait for "go".
5. **Build.** Per group: `load.sh devs` and the limits of `protocol.md` section 6, then `devflow prompt developer <id> T<n>` for each; start a later group once the tasks it depends on are merged. Run `disk-check.sh` first if a task builds images.
6. **Review.** When a developer returns `done`, `devflow prompt reviewer <id> T<n>`. Reviewers are heavy too: count them.
7. **Integrate** approved tasks, serially, in group order. Update `board.md` each time.
8. **Verify.** `devflow prompt verify <id>`: the gate-checker writes `REQ_DIR/verify.md`.
9. **Specialists** (SKILL.md section 7): for a security or infra kind, `devflow prompt request-review <id> --specialist security` (or `infra-deploy`); then `walk` for anything people see (after the gate-checker has returned: they use the same ports).
10. PR and close as in Small steps 8 and 9.

## Product definition

For "define the product", "plan the whole product", or a change of its direction. It ends with documents and decisions, never with product code. Kind `chore`, size `medium`.

1. **Intake and triage**, then `devflow start`, `request.md`, `notes.md`, `board.md`.
2. **Definition.** `devflow prompt definition <id>`. Output: `REQ_DIR/definition.md`. Its questions for the person that block the plan become `needs-user.md` blocks.
3. **The person answers.** Show the Summary, the first version's scope, the milestones and every question with its recommended answer, written out in your message. Write the answers into `request.md`, then `devflow prompt definition-answers <id>` for the same `product-manager`. Repeat until they say the definition is right.
4. **Design.** `devflow prompt design-first-version <id>` (a `ux-designer`). Output: `REQ_DIR/design.md`.
5. **Stack and order of work.** `devflow prompt plan-product <id>` (a `lead-planner`). Output: `REQ_DIR/plan.md`, proposed decisions for the stack in `decisions.md`, and briefs that change docs only.
6. Ask for an egm review and wait for "egm review done" or an explicit skip from the person: see the rules above. Then show the plan and the decisions. Wait for "go". Then go on from Medium step 5. The pull request puts the definition, the glossary and the decisions in git.
7. Each milestone of the definition is then its own `/build` request.

## Spike

A spike answers a question and merges nothing.

1. **Intake and triage**, then `devflow start` (kind `spike`), `request.md`, `notes.md`, `board.md`.
2. Write `REQ_DIR/plan.md`: the questions, the time box, what to do when it runs out (`docs/process/specialists/spike.md`).
3. `devflow prompt spike <id>` (a `gate-checker`). It writes `REQ_DIR/findings.md`.
4. Tell the person the Summary of `findings.md`.
5. `devflow finish <id> --no-pr`. If the person wants the findings kept in the repo, that is a new small `chore` request.

## Large

1. **Intake and triage.** `devflow start`, `request.md`, `notes.md`, `board.md`.
2. **Spec, design, plan** (`protocol.md` sections 2 and 13). `spec`, then `design`, then `devflow prompt plan-large <id>`: `REQ_DIR/plan.md`, `fixed-decisions.md`, one `milestones/M<n>.md` per milestone with its gate criteria, and one `wp/WP-<n>.md` per work package (goal, blocked by, areas, milestone). No task briefs yet: each work package is planned when it starts. Put the work-package and gate tables in `board.md`.
3. Offer an egm review first: see the rules above. Show the plan Summary, the milestones and the fixed decisions. Wait for "go". Note the go in `board.md`.
4. **Run `ORCHESTRATE.md`** with this request.
5. **One PR per milestone**, published and closed as `ORCHESTRATE.md` section 5 says.
