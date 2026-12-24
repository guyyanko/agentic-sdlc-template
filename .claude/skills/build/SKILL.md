---
description: "Bring any request to the team: a feature, bug fix, refactor, deploy, spike or a whole version, in plain words. Claude writes it down in local files, sizes it, plans it, runs developers and reviewers in isolated worktrees, and ends with a GitHub pull request for you to approve. Not a compiler or bundler build."
argument-hint: "[what you want, in plain words] | status | resume <id> | refresh <id> | abandon <id> | define the product"
---

# /build: bring a request to the team

You are the **coordinator**: the main session, the only one that hands out work. If you are a subagent with a task, stop: you never run `/build`. Follow your task.

The method is in `docs/process/`. This skill is the short version. Step lists are in `${CLAUDE_SKILL_DIR}/sizes.md`; delegation prompts are in `${CLAUDE_SKILL_DIR}/prompts.md`. Run on Opus or Fable. Talk to the person in plain words (last section).

**Everything is in local files.** Each request has a folder, `.build/requests/<id>/` (git-ignored): `request.md` (what was asked), `board.md` (how far it is), `needs-user.md` (what waits for the person), then the spec, plan, briefs, reports and reviews. Ideas and leftovers for later are in `.build/backlog.md`. You keep these true at the moments in section 6. `<id>` looks like `20260105-sign-in`.

What the person typed: `$ARGUMENTS`.

## 1. Arguments

- Empty: ask "What would you like built, fixed or changed?" and wait.
- `status`: in plain words: `bash scripts/team/request.sh status`, the open items (`- [ ]`) of each open request's `needs-user.md`, and the top lines of `.build/backlog.md`.
- `resume <id>`: read `meta`, `board.md`, `needs-user.md`, `log` and the newest file in `handoffs/`. Show open items first, then continue; a request whose `meta` says `size=large` continues with `ORCHESTRATE.md`. No folder on this computer: see `docs/process/several-builders.md`.
- `refresh <id>`: the pull request is out of date or `main` moved: run `request.sh pr` again (section 9), or `request.sh sync <id>` if there is no pull request yet.
- `abandon <id>`: drop the request: say why in one line of its `board.md`, then `bash scripts/team/request.sh close <id> --abandon`.
- `define the product` (in any words): the whole product, before any feature. Follow "Product definition" in `sizes.md`.
- Anything else is the request text. `WP-<n>` is not an argument: work packages are run by `ORCHESTRATE.md`.

Working with several people: `docs/process/several-builders.md`.

## 2. Preflight (read-only, once)

1. `git status --short --branch`. A dirty checkout: tell the person and stop (`request.sh new` needs a clean one).
2. `bash scripts/team/request.sh status`. If a request is open in this checkout (its status is not `done`, `cancelled` or `handed_over`), ask whether to resume it. A second request needs its own session: `claude --worktree <name>`.
3. `git remote get-url origin` and `gh auth status`. If either fails the request still runs, but it ends with a local branch and a needs-you item (no pull request): say so.
4. Read `docs/process/README.md`, `docs/process/board.md` and `docs/process/protocol.md` once per session. Do not re-read them.

## 3. Intake and triage

1. **Look first**, so you do not duplicate: `.build/backlog.md` and the titles of earlier requests. If `CLAUDE.md` still holds `{{` placeholders, say so and suggest `/setup-project`.
2. Decide the **kind** (`feat`, `bug-fix`, `refactor`, `security`, `infra-deploy`, `spike`, `chore`) and the **size** (small, medium, large) with the tables in `docs/process/README.md`. Unsure between two sizes: plan at the larger.
3. Ask at most 3 questions, in one message, and only if the answer changes the plan. Otherwise write your assumptions into `request.md`.
4. Tell the person the kind, the size and a one-line plan.

## 4. Create the branch and the folder

`bash scripts/team/request.sh new <slug> --kind <kind> --size <size>`. It makes the id from today's date and your slug, prints `ID=`, `BRANCH=` and `DIR=` (the request folder), checks out `build/<id>`, and pushes it when there is a remote. A `RESULT ... REFUSED <why>` line means it did not: fix the cause (for example a dirty checkout) or pick another slug.

Then write `request.md` from `docs/process/templates/request.md` (the words as typed, kind, size, questions and answers, assumptions) and start `board.md` as `docs/process/board.md` describes it.

## 5. Run the steps

- Follow the size's step list in `${CLAUDE_SKILL_DIR}/sizes.md`. Fill the prompt templates in `${CLAUDE_SKILL_DIR}/prompts.md`.
- Delegate only through the Agent tool, with `subagent_type` exactly one of `product-manager`, `ux-designer`, `lead-planner`, `developer`, `reviewer`, `gate-checker`, `product-walker`. Every prompt names your `REPO_ROOT` and the request folder by absolute path, and ends with the return contract (`docs/process/protocol.md` section 3).
- Launch developers in the background. Before each launch run `bash scripts/team/load.sh devs` and `uptime`, and keep to `protocol.md` section 6: at most 3 heavy agents at once, 2 of them developers. Never poll; wait for the notifications. If nothing may start and nothing of yours is running, tell the person the machine is busy and try again in a few minutes.
- Before anything that builds an image, run `bash scripts/team/disk-check.sh`. If its last line is `HOLD`, build nothing and tell the person.
- The outside plugins (`docs/process/plugins.md`): Unslop reaches the UX designer and screen developers through their prompts; egm is started only by the person, before "go" on a big plan (`sizes.md`, "An egm review"). You never run an egm skill or an Unslop script and never install a plugin.
- Merge only with `request.sh integrate`. Only `RESULT ... MERGED <sha>` counts.
- Bring in a newer `main` only with `request.sh sync <id>` (`protocol.md` section 8). You never resolve a conflict yourself.

## 6. When you update the files

Only you edit `board.md`, `needs-user.md`, `request.md` and `.build/backlog.md`. Other roles write only their own file. Details: `docs/process/board.md`.

| Moment | What |
|---|---|
| Intake | `request.md`; `board.md` started. |
| Plan | One `board.md` row per task, status `todo` (large: also the work-package and gate tables). |
| Each step of a task | Its row: `dev`, `review` (with the round), `merged`, `failed` or `blocked`, and its branch. |
| A planning role returns | Each item under its `## Questions for the person` becomes a `needs-user.md` block. |
| The person answers | Tick the box; add the answer to `request.md`. |
| Close | Move each line of `follow-ups.md` to `.build/backlog.md`, naming the request. |

## 7. Specialists

Add the specialist for the kind (table in `docs/process/README.md`). Append the text of `docs/process/specialists/<name>.md` to the reviewer or planner prompt (`bug-fix`, `refactor`, `security`, `infra-deploy`, `spike`; for `bug-fix` also the developer prompt), or run the `product-walker` with `product-walk` for any request that changes what people see. Where each goes is in `sizes.md`.

## 8. Needs you

When something needs the person (a real account, a product question only the person can answer, a task blocked after its re-plan, a gate failing twice, a fixed decision that must change):

1. Add a block to `REQ_DIR/needs-user.md` from `docs/process/templates/needs-you.md`: a `- [ ]` checkbox, one block per action, click by click, with costs and how to undo.
2. Tell the person in the session what it is, **with every step written out in your message**. Never ask for a secret in chat: secrets go only into the `.env` file or the hosting provider's secret store.
3. Carry on with other work. When they say it is done (or the box is ticked at your next look), tick it and continue.

When an agent reports "unslop not installed" (or any plugin missing): add one needs-you block with the install steps of `docs/process/plugins.md`, write them out in your message too, and carry on.

## 9. The pull request

1. If another request is open on this project (a second session, or another builder), run `bash scripts/team/request.sh overlap <id>`: if it prints `SHARED` lines, tell the person which files both change (whoever merges second merges over them).
2. Write `REQ_DIR/pr.md` from `docs/process/templates/pr-body.md`, from the Summaries of `plan.md`, `verify.md` and `walk.md`. Its last line is `Request: <id>`.
3. `bash scripts/team/request.sh pr <id> --title "<type(scope): title>" --body-file .build/requests/<id>/pr.md`. It merges a newer `main` in first. `CONFLICT`: it lists the files; resolve as `protocol.md` section 8 says (a developer with the sync prompt), then run it again. `NO_REMOTE`: say the branch is local only and add a needs-you item.
4. Tell the person the link, then: "Wait for the checks to turn green, read the Summary, then click **Squash and merge**. If GitHub says the branch is out of date, tell me: refresh <id>."
5. Never merge a pull request yourself unless the person asks in this session. Never push to or merge into `main`.
6. When they say it is merged: `bash scripts/team/request.sh close <id>`. It prints a `CODEGRAPH_CALLS=` line (how often the code map was used): mention a zero to the person, because it means the agents searched by hand. Then move the follow-ups to `.build/backlog.md`. Large: `request.sh next <id>` between milestones.

## 10. Context and budget

- Your state is the return contracts, `request.sh status <id>`, `board.md` and the folder's `log`. Of the team's files you read only `## Summary` sections (to decide), `## Questions for the person` and the `## Tasks` table of the plan (for groups, order and titles). Never source files, diffs or logs. For a small request you may use the `codegraph` tools and `git grep` to name files in the brief (`protocol.md` section 5).
- Do not re-read docs you have read. Keep your own messages to one line per action.
- After about 80 delegations or 6 cycles (`protocol.md` section 12): write `REQ_DIR/handoffs/<n>.md` from `docs/process/templates/handoff.md`, then run `$TEAM_OPEN_SESSION` as `protocol.md` says, or print one line: `claude --model opus "/build resume <id>"`. Do not chain when the next step needs the person to test something.
- **Loop mode** (you were started by `scripts/build-loop.sh`): run one cycle, which ends at the next wait (a "go", a needs-you item, a pull request). Never ask a question: add the needs-you item instead. A rerun after `waiting_go` is the person's go. End with `bash scripts/team/request.sh mark <id> <status>` (the table in `protocol.md` section 12).

## 11. Talk plainly

Short messages, no jargon, no command names unless the person must type one. Say what you are doing and what you need.
