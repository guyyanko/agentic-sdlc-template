# How we build: the method on one page

This is the way of working: you say what you want, a team of agents plans it, builds it on its own branch and hands you a pull request. The big picture and the detail of each request are local files.

## What `/build` does

0. Before anything is built, `/build define the product` has the product manager write the whole product down (the "Product definition" steps in `.claude/skills/build/sizes.md`).
1. You type `/build` and say what you want, in plain words.
2. Claude decides the kind and size, and asks at most three questions, only if the answers change the plan.
3. For something people will see, a product manager writes the spec and a UX designer the flows. A planner writes the plan and a brief per task. Developers build each one in a separate copy of the repo (a worktree). Reviewers check every piece and try to break its tests.
4. Each approved piece is merged into one request branch, one at a time, with all checks run after each merge.
5. The request ends as a **GitHub pull request**. You read the Summary and click **Squash and merge**.

**Who runs it.** The main Claude session you started is the coordinator. It is the only one that hands out work. Subagents never start `/build` and never hand out work themselves; every role file carries `disallowedTools: Agent` to enforce it.

**Where it is written.** Three places ([board.md](board.md) has the full table):

| Level | Where | What |
|---|---|---|
| The big picture | `board.md`, `needs-user.md` and `request.md` in the request folder; `.build/backlog.md` | Tasks and their status, what waits for you, what was asked, what is left for later |
| The detail | The other files in `.build/requests/<id>/` | The full plan, task briefs, developer reports, reviews, check logs |
| What is final | Git | The code, `docs/decisions.md`, architecture, design and product docs |

Only the coordinator edits the big-picture files. More than one person building at once: [several-builders.md](several-builders.md).

## Sizes and triage

| Size | When | Team and steps | Ends with |
|---|---|---|---|
| **Small** | One task, 3 hours or less for one developer; one area; no new interface, schema change or decision | Coordinator writes the plan and 1 brief, 1 developer, 1 reviewer (with mutation checks; it also runs the request Verify), integrate, PR | 1 PR |
| **Medium** | 2 to 6 tasks; one area or two; may need one decision; no milestones | (Spec and design if people will see it.) Lead planner writes the plan and 2 to 6 tasks, the person says go, parallel developers (load-aware), reviewers, serial integrate, specialists, gate-checker Verify, PR | 1 PR |
| **Large** | More than 6 tasks, several areas, milestones, or a whole version | Spec, design and plan in the request folder, fixed decisions, milestones with gates, work packages. The person says go. `ORCHESTRATE.md` runs the work packages per milestone, a gate per milestone, **one PR per milestone** | 1 PR per milestone |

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

| Role | Model | Isolation | Writes | Notes |
|---|---|---|---|---|
| `product-manager` | opus | none | `spec.md` | Users, stories, acceptance criteria, out of scope; questions for the person go in its report. In **product definition** mode: `definition.md` (the whole product, from which the stack is chosen) |
| `ux-designer` | opus | none | `design.md` | Flows, screens, every state, real copy; uses the design system; no production code |
| `lead-planner` | opus | none | `plan.md`, the briefs `tasks/T<n>.md`, proposed decisions (milestones and work packages for large) | Reads code, writes no production code; at most 7 tasks of 3 hours or less; parallel groups; flags decisions |
| `developer` | sonnet | worktree | Commits on its branch; `reports/T<n>.md` in its worktree | Starts from the request branch tip; runs Verify and `pnpm check`; RED before GREEN for fixes |
| `reviewer` | opus | none (makes its own detached worktree) | `reviews/T<n>-r<k>.md` | Runs Verify and `pnpm check` itself; mutation checks; merge-tree; stray-commit and `.build` checks |
| `gate-checker` | opus | none | `verify.md` or a gate result file | Request Verify or milestone gate; runs every integration suite the work touched; takes any task that commits nothing |
| `product-walker` | opus | none | `walk.md` | Screens against the spec, as a user would; copy, contrast, phone width |

**UI design skill: Unslop (`unslop:unslop`).** The `ux-designer` and the `developer` of every screen task must load it before they start, and the lead planner names it in the brief of every screen task (`**Skills:**`). Never its scripts or a live-site link; `docs/design/` wins. Rules in [plugins.md](plugins.md).

**Plan review: egm (Elephant-Goldfish), person-run.** Only a person starts `/egm:egm-review`, on big technical plans (first the product definition's stack plan), in a separate session. It runs 7 or more reviewer agents, so nothing heavy runs meanwhile; the lead planner records each finding. See [plugins.md](plugins.md).

The coordinator has no role file: it is the main session. It should run on Opus or Fable.

**The code graph.** Every session and role has six read-only `codegraph` tools, registered in `.mcp.json`: who calls what, what implements what and which files use a module, from a graph of the code in the packages/ and apps/ folders (when the project has them), kept outside the repo. It answers in one call what a text search answers in twenty, and it is exact. `request.sh` starts a background rebuild through `scripts/team/codegraph.sh ensure` when a request starts, syncs with `main`, moves to its next milestone or closes, and `pnpm codegraph` builds one by hand. The graph is built at a commit of `main`; each answer names that commit and lists the files changed since, which agents then search directly. Every developer, reviewer and gate prompt says: code graph first.

## The flow in 8 steps

1. **Start.** `request.sh new <slug>` makes the id from today, the branch `build/<id>` from `origin/main` and the folder `.build/requests/<id>/`.
2. **Build.** Developers start from the request branch tip, each on its own branch, and write a report file.
3. **Review and integrate.** Reviewer approves, then `request.sh integrate` squash-merges the task into the request branch, runs the checks, pushes the branch and removes the worktree. `board.md` is updated. If `main` moved underneath, `request.sh sync` merges it in.
4. **Verify.** The reviewer (small) or the gate-checker (medium) runs the whole request's Verify.
5. **Specialists.** Product walk, security or infra review, as the kind says.
6. **Pull request.** `request.sh pr` merges the latest `main` in, pushes `build/<id>` and opens the PR with the plain-language body that ends with `Request: <id>`.
7. **Needs you.** The person opens the link, reads the Summary and clicks **Squash and merge**. `/build` never merges a PR unless the person says so in that session.
8. **Close.** `request.sh close <id>` returns to `main`, removes the branch here and on GitHub, and releases any claim. Large requests use `request.sh next <id>` between milestones.

## From merge to deploy

`main` changes only through pull requests, and CI runs the checks on each one. A merge to `main` is the person's approval. The template deploys nothing: when the project adds a deploy, it runs from `main` after the merge, and nobody deploys from their own computer.

## Where to read more

- [board.md](board.md): what is written where and when, and the lifecycle of a request.
- [protocol.md](protocol.md): the mechanics (branches, return contract, integration, retries, load, disk, sessions).
- [safety.md](safety.md): the Docker, cloud and git rules every brief copies.
- [settings.md](settings.md): the personal knobs (`TEAM_*`).
- [plugins.md](plugins.md): the outside plugins Unslop and egm, their pins, install steps and rules.
- [several-builders.md](several-builders.md): only when more than one person builds at once.
- `templates/` ([task brief](templates/task-brief.md) and the rest): request, product definition, spec, design, plan, report, review, needs-you, handoff, PR body.
- `specialists/` (for example [security](specialists/security.md)): the add-on prompts.
- [lessons.md](lessons.md): what running a team of agents has taught, so we do not pay for it twice.
- `ORCHESTRATE.md`: the runner for large requests.
