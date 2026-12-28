<!-- How to use: the lead planner (or the coordinator, for small requests) writes this to .build/requests/<id>/tasks/T<n>.md. A Sonnet developer must be able to finish it without asking questions: put everything it needs here or name the file. Screen tasks name Unslop in the Skills line, see docs/process/plugins.md. -->
# T<n> · <the squash commit title, a Conventional Commit: "feat(web): …">

## Goal
<one paragraph, plain words: what exists after this task that does not exist now>

## Acceptance criteria
- [ ] <testable statement>
- [ ] <testable statement>
- [ ] `pnpm check` passes.
- [ ] (Fixes only) RED: a test that reproduces the problem fails before the fix. GREEN: it passes after. Both results are in the report.

## Out of scope
- <what not to touch>

**Touches:** `<path>`, `<path>` (every file or folder this task may change; stay inside it)
**Group:** <G1> · **Starts from:** the tip of `build/<id>` <after T<x> merges>
**Est.:** <hours, at most 3> · **Image rebuild:** <YES (which image) | NO>
**Neighbours:** <none | open request <id> changes <paths> nearby: do not touch them>
**Skills:** <none | `unslop:unslop` (a task that builds or changes a screen; direction: `design.md` `## Direction` | the five lines below)>

## Context to read first
- `CLAUDE.md`
- <`.build/requests/<id>/spec.md` or `design.md` and the section, by absolute path>
- <source file or interface the work touches>
- <large requests: `.build/requests/<id>/fixed-decisions.md`, by absolute path>
Use the codegraph tools first for who-calls-what and which files use a module; use git grep for files changed since the graph's commit (it lists them).

## Deliverables
- <file paths to create or change>

## Verify
```
<exact commands, e.g. pnpm --filter <pkg> test>
pnpm check
```
For integration tests: `bash scripts/team/testpg.sh up`, then `export TEST_DATABASE_URL="$(bash scripts/team/testpg.sh url)"`.

## Safety rules
<Only what is special for this task, or `none`. Never paste the block of docs/process/safety.md here: every prompt carries it (a prompt filled by hand gets it pasted).>

## If this task changes the database schema
- The request holds the `db-schema` claim (the planner took it). Generate the migration on the branch as it is now; never edit the migration journal by hand. If a rebase or merge conflicts in a migration, delete ours and generate it again.

## Report and return
- Write your report inside your own worktree at `.build/requests/<id>/reports/T<n>.md` (template `docs/process/templates/report.md`).
- Commit on your own branch with a Conventional Commit message ending in `[T<n>]`. Never commit to or merge into `main` or `build/<id>`. Never push.
- Your final message is the return contract of `docs/process/protocol.md` section 3, and nothing else.
