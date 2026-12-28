# How we build: the method on one page

This is the way of working: you say what you want, a team of agents plans it, builds it on its own branch and hands you a pull request. The big picture and the detail of each request are local files.

## What `/build` does

You type `/build` and say what you want, in plain words; the flow is below ("The flow in 8 steps"). Before anything is built, `/build define the product` has the product manager write the whole product down (the "Product definition" steps in `.claude/skills/build/sizes.md`).

**Who runs it.** The main Claude session, the coordinator, is the only one that hands out work ([protocol.md](protocol.md) section 1).

**Where it is written.** The big picture and the detail are local files; what is final is in Git ([board.md](board.md) has the full table). Only the coordinator edits the big-picture files. More than one person building at once: [several-builders.md](several-builders.md).

## Sizes and triage

| Size | When | Team and steps | Ends with |
|---|---|---|---|
| **Small** | One task, 3 hours or less for one developer; one area; no new interface, schema change or decision | Coordinator writes the plan and 1 brief, 1 developer, 1 reviewer (with mutation checks), integrate, the same reviewer runs the request Verify, PR | 1 PR |
| **Medium** | 2 to 6 tasks; one area or two; may need one decision; no milestones | Lead planner, the person says go, parallel developers and reviewers, serial integrate, gate-checker Verify, specialists, PR | 1 PR |
| **Large** | More than 6 tasks, several areas, milestones, or a whole version | Spec, design, plan, fixed decisions, milestones with gates, work packages. The person says go. `ORCHESTRATE.md` runs them, **one PR per milestone** | 1 PR per milestone |

Triage rules:

- Decide **kind** and **size** first. Show both in one or two plain lines, with any other request that is open.
- Ask at most 3 questions, in one message, and only those whose answer changes the plan (who uses it, which real account, keep or replace, how far). Otherwise write the assumptions into `request.md`.
- Medium and large: show the plan Summary and wait for "go". Small: state the plan in one line and go, unless a question is needed.
- When unsure between two sizes, plan at the larger size (a lead planner is cheap) and let the plan decide.
- One lead holds the whole plan, and tasks are few and well sized. Seven items in a brief are about seven tasks, not eighty.

## Kinds and specialists

A specialist is a short add-on prompt (in `specialists/`) that the coordinator appends to a reviewer or planner prompt.

| Kind | What changes | Specialist |
|---|---|---|
| `feat` (a feature people see) | Spec, then design, then the normal flow | **Product walk** after Verify: walk the changed screens on the e2e stack as a user would, plain-language copy, light and dark contrast numbers ([product-walk](specialists/product-walk.md)) |
| `bug-fix` | Task 1 writes a failing test that reproduces the bug (RED in the report) before the fix | Reviewer turns the fix off and proves the test fails ([bug-fix](specialists/bug-fix.md)) |
| `refactor` | Characterization tests first: the first task pins today's behaviour and merges before any refactor task; refactor tasks may not change those tests | Reviewer runs those tests before and after ([refactor](specialists/refactor.md)) |
| `security` (secrets, sign-in, sessions, permissions, payments, personal data, uploads, network) | Normal flow | **Security reviewer** pass: hunt bypasses, prove each guard by mutation ([security](specialists/security.md)) |
| `infra-deploy` (deploy, cloud, CI) | Real-account steps go to Needs you, click by click, with costs and how to undo | **Infra reviewer** ([infra-deploy](specialists/infra-deploy.md)) |
| `spike` | Findings only, written by a gate-checker; nothing merges | [spike](specialists/spike.md) |
| `chore` | Normal flow | — |

## Roles

Role files live in `.claude/agents/`. All carry `disallowedTools: Agent`: **only the coordinator delegates.**

| Role | Model | Isolation | Writes |
|---|---|---|---|
| `product-manager` | opus | none | `spec.md`, or `definition.md` |
| `ux-designer` | opus | none | `design.md` |
| `lead-planner` | opus | none | `plan.md`, the briefs, proposed decisions |
| `developer` | sonnet | worktree | Commits on its branch; its report |
| `reviewer` | opus | none (makes its own detached worktree) | `reviews/T<n>-r<k>.md` |
| `gate-checker` | opus | none | `verify.md` or a gate result file |
| `product-walker` | opus | none | `walk.md` |

What each does: its file in `.claude/agents/`.

**UI design skill: Unslop (`unslop:unslop`).** The `ux-designer` and the `developer` of every screen task must load it before they start, and the lead planner names it in the brief of every screen task (`**Skills:**`). Never its scripts or a live-site link; `docs/design/` wins. Rules in [plugins.md](plugins.md).

**Plan review: egm (Elephant-Goldfish), person-run.** Only a person starts `/egm:egm-review`, on big technical plans. See [plugins.md](plugins.md).

**The code graph.** Every session and role has read-only `codegraph` tools (`.mcp.json`): who calls what, what implements what and which files use a module, for the packages/ and apps/ folders. `request.sh` rebuilds it through `scripts/team/codegraph.sh ensure` as requests start, sync and close; `pnpm codegraph` builds it by hand. It is built at a commit of `main`; each answer names that commit and the files changed since, which agents search directly. Code graph first.

## The flow in 8 steps

1. **Start.** `devflow start` makes the branch `build/<id>` and the folder `.build/requests/<id>/`.
2. **Plan.** Claude decides kind and size; spec and design for what people will see; then the plan and a brief per task. Medium and large wait for your "go".
3. **Build and integrate.** Developers, each in its own worktree; reviewers who try to break the tests; then `request.sh integrate`: one task at a time into the request branch, checked and pushed. A newer `main` comes in with `request.sh sync`.
4. **Verify.** After integrating, the whole request's Verify on the request branch.
5. **Specialists.** Product walk, security or infra review, as the kind says.
6. **Pull request.** `devflow publish` checks that all is ready and opens it.
7. **Needs you.** You click **Squash and merge**. `/build` never merges a PR unless you say so in that session.
8. **Close.** `devflow finish` removes the branch, releases any claim and keeps the follow-ups. Large requests: `--milestone` between milestones.

How the commands are run: [protocol.md](protocol.md) section 9.

## From merge to deploy

`main` changes only through pull requests, checked by CI; a merge is the person's approval. The template deploys nothing: a deploy the project adds runs from `main`, never from someone's computer.

## Where to read more

- [board.md](board.md), [protocol.md](protocol.md): what is written where; the mechanics.
- [safety.md](safety.md) (rules every brief copies), [settings.md](settings.md) (`TEAM_*` knobs), [plugins.md](plugins.md) (Unslop and egm), [several-builders.md](several-builders.md) (more than one builder).
- `templates/` ([task brief](templates/task-brief.md) and the rest), `specialists/` (for example [security](specialists/security.md)): the add-on prompts.
- [lessons.md](lessons.md): what running a team of agents has taught.
- `ORCHESTRATE.md`: the runner for large requests.
