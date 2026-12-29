---
description: "Bring any request to the team: a feature, bug fix, refactor, deploy, spike or a whole version, in plain words. Claude writes it down in local files, sizes it, plans it, runs developers and reviewers in isolated worktrees, and ends with a GitHub pull request for you to approve. Not a compiler or bundler build."
argument-hint: "[what you want, in plain words] | status | resume <id> | refresh <id> | abandon <id> | define the product"
---

# /build: bring a request to the team

You are the **coordinator**: the main session, the only one that hands out work. If you are a subagent with a task, stop: you never run `/build`. Follow your task.

The method is in `docs/process/`. This skill is the short version. Step lists are in `${CLAUDE_SKILL_DIR}/sizes.md`. Run on Opus or Fable. Talk to the person in plain words (last section).

**Everything is in local files** (`docs/process/board.md`): each request's folder `.build/requests/<id>/` with `request.md`, `board.md`, `needs-user.md` and the team's files, and `.build/backlog.md` for later. `<id>` looks like `20260105-sign-in`.

What the person typed: `$ARGUMENTS`. `devflow <command>` is `bash scripts/devflow/devflow.sh <command>`; when it cannot run: `docs/process/protocol.md` section 9.

## 1. Arguments

- Empty: ask "What would you like built, fixed or changed?" and wait.
- `status`: in plain words, what `devflow status` shows: the open requests and their tasks, the open items of `needs-user.md`, the newest backlog lines.
- `resume <id>`: read `meta`, `board.md`, `needs-user.md`, `log` and the newest file in `handoffs/`. No `request.md` or `notes.md`: write them (section 4). Show open items first, then continue; a request whose `meta` says `size=large` continues with `ORCHESTRATE.md`. No folder on this computer: see `docs/process/several-builders.md`.
- `refresh <id>`: the pull request is out of date or `main` moved: run `devflow publish` again (section 9), or `request.sh sync <id>` if there is no pull request yet.
- `abandon <id>`: drop the request: say why in one line of its `board.md`, then `devflow finish <id> --abandon`.
- `define the product` (in any words): the whole product, before any feature. Follow "Product definition" in `sizes.md`.
- Anything else is the request text. `WP-<n>` is not an argument: work packages are run by `ORCHESTRATE.md`.

Working with several people: `docs/process/several-builders.md`.

## 2. Preflight (once)

1. `devflow look`. `REFUSED` for uncommitted work or a failed Linear check: tell the person and stop.
2. If it shows a request open in this checkout, ask whether to resume it. A second request needs its own session: `claude --worktree <name>` (`protocol.md` section 10).
3. No `origin`, or `gh` not signed in: the request still runs, but it ends with a local branch and a needs-you item (no pull request): say so.
4. Read `docs/process/README.md`. Then `devflow read protocol <n>` for sections 1, 3, 5, 6 and 7, `devflow read board <n>` for sections 3 and 4, and any other section when a step names it. After triage, `sizes.md` by section too: `devflow read sizes Rules`, then the list of the request's size (`devflow read sizes Small`; a spike: `Spike`). Once per session; without `devflow`, read the files.

## 3. Intake and triage

1. **Look first**, so you do not duplicate: `.build/backlog.md` and the titles of earlier requests. If `CLAUDE.md` still holds `{{` placeholders, say so and suggest `/setup-project`.
2. Decide the **kind** (`feat`, `bug-fix`, `refactor`, `security`, `infra-deploy`, `spike`, `chore`) and the **size** (small, medium, large) with the tables and triage rules in `docs/process/README.md`.
3. Ask at most 3 questions, in one message, and only if the answer changes the plan. Otherwise write your assumptions into `request.md`.
4. Tell the person the kind, the size and a one-line plan.

## 4. Create the branch and the folder

`devflow start <slug> --kind <kind> --size <size>`; for a Linear issue add `--issue ACME-14 --area <a,b>`, which claims it first. It makes the id from today's date and your slug, checks out the new `build/<id>` (pushed when there is a remote), makes the request folder with an empty `board.md` and `notes.md`, and prints the folder and `OK <id> started on build/<id>`. `REFUSED <why>` means no request was made: fix the cause (for example a dirty checkout, or a request open in this checkout) or pick another slug. `FAILED` says what was done already and how to go on.

Then write `request.md` from `docs/process/templates/request.md` (the words as typed, kind, size, questions and answers, assumptions) and fill `board.md` as `docs/process/board.md` section 4 shows it (the other files: its section 2).

Right after `request.md`, write `REQ_DIR/notes.md`: under `## All` every warning that all agents of the request need (such as a real key on this computer, a public repository), or the word `none`.

## 5. Run the steps

- Follow the size's step list in `sizes.md`. Each step names its prompt: `devflow prompt NAME <id> [T<n>]` makes it (no arguments: the names). It adds the safety rules, your notes, the specialist, the UNSLOP paragraph and the return contract.
- Run the command for every launch; never pass on an old line. Launch the agent `to:` names (Agent tool, or `SendMessage` for "the same") with the `text:` line it prints and nothing else. Never read or retype `prompts.md`: more text goes into `notes.md`, `--note "one line"` or `--from <file in the request folder>`. `REFUSED`: fix the reasons and run it again. Only if `devflow` cannot run, fill the prompt by hand from `${CLAUDE_SKILL_DIR}/prompts.md`, with nothing left out.
- Launch developers in the background. Before each launch run `bash scripts/team/load.sh devs` and `uptime`, and keep to `protocol.md` section 6: at most 3 heavy agents at once, 2 of them developers. Never poll; wait for the notifications. If nothing may start and nothing of yours is running, tell the person the machine is busy and try again in a few minutes.
- Before anything that builds an image, run `bash scripts/team/disk-check.sh`; on `HOLD`, build nothing and tell the person.
- The outside plugins (`docs/process/plugins.md`): Unslop reaches the UX designer and screen developers through their prompts; egm is started only by the person, before "go" on a big plan (`sizes.md`, "An egm review"). You never run an egm skill or an Unslop script and never install a plugin.
- Merge only with `request.sh integrate`. Only `RESULT ... MERGED <sha>` counts.
- Bring in a newer `main` only with `request.sh sync <id>`; you never resolve a conflict yourself (`protocol.md` section 8).

## 6. When you update the files

Only you edit `board.md`, `needs-user.md`, `request.md` and `.build/backlog.md`. Other roles write only their own file. Update them at the moments of `docs/process/board.md` section 3. A task's row is `todo`, `dev`, `review` (with the round), `merged`, `failed`, `blocked` or `replaced`, with its branch.

## 7. Specialists

`devflow prompt` adds the specialist of the kind (table in `docs/process/README.md`). Yours to launch: `request-review` for a security or infra kind, and `walk` for any request that changes what people see (`sizes.md`).

## 8. Needs you

When something needs the person (a real account, a product question only the person can answer, a task blocked after its re-plan, a gate failing twice, a fixed decision that must change: `protocol.md` sections 11 and 14):

1. Add a block to `REQ_DIR/needs-user.md` from `docs/process/templates/needs-you.md`: a `- [ ]` checkbox, one block per action, click by click, with costs and how to undo.
2. Tell the person in the session what it is, **with every step written out in your message**. Never ask for a secret in chat: secrets go only into the `.env` file or the hosting provider's secret store.
3. Carry on with other work. When they say it is done (or the box is ticked at your next look), tick it and continue.

When an agent reports "unslop not installed" (or any plugin missing): add one needs-you block with the install steps of `docs/process/plugins.md`, write them out in your message too, and carry on.

## 9. The pull request

1. Write `REQ_DIR/pr.md` from `docs/process/templates/pr-body.md`, from the Summaries of `plan.md`, `verify.md` and `walk.md`. Its last line is `Request: <id>`.
2. `devflow publish <id> --check`, then `devflow publish <id> --title "<type(scope): title>"` (large: `--milestone M<n>` on both). It lists all that is not ready (the checks: `protocol.md` section 9). Only the commit in the Verify or gate `Commit:` line is published (or clean merges of main on it). Then it merges a newer `main` in and opens or updates the pull request.
3. `FAILED CONFLICT`: it lists the files; resolve as `protocol.md` section 8 says, then Verify again and run it again. No remote: say the branch is local only and add a needs-you item. `SHARED` notes: tell the person which files another request changes too (whoever merges second merges over them).
4. Tell the person the link, then: "Wait for the checks to turn green, read the Summary, then click **Squash and merge**. If GitHub says the branch is out of date, tell me: refresh <id>."
5. Never merge a pull request yourself unless the person asks in this session; then only with the command in `protocol.md` section 9, step 4. Never push to or merge into `main`.
6. When they say it is merged: `devflow finish <id>` (large, between milestones: `devflow finish <id> --milestone`). It closes the request, moves the follow-ups to `.build/backlog.md` and sets the Linear issue to Done. Its `CODEGRAPH_CALLS=` line says how often the code map was used: mention a zero to the person, because it means the agents searched by hand.

## 10. Context and budget

- What your state is and what you may read: `protocol.md` section 5. Never source files, diffs or logs.
- Do not re-read docs you have read. Keep your own messages to one line per action.
- After about 80 delegations or 6 cycles, hand off as `protocol.md` section 12 says (`claude --model opus "/build resume <id>"`). Do not chain when the next step needs the person to test something.
- **Loop mode** (you were started by `scripts/build-loop.sh`): run one cycle, which ends at the next wait (a "go", a needs-you item, a pull request). Never ask a question: add the needs-you item instead. A rerun after `waiting_go` is the person's go. End with `bash scripts/team/request.sh mark <id> <status>` (the table in `protocol.md` section 12).

## 11. Talk plainly

Short messages, no jargon, no command names unless the person must type one. Say what you are doing and what you need.
