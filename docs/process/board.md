# The board: task tracking in local files

## Summary
- Work is tracked in local files (section 1).
- Only the coordinator edits `board.md`, `needs-user.md`, `request.md` and the backlog. Every other role writes only its own file.
- `.build/` is git-ignored. It stays on this computer and is never committed.

This page says what is written where and when. The mechanics of `/build`, and the full layout of the folder, are in [protocol.md](protocol.md). More than one person building at once: [several-builders.md](several-builders.md).

## 1. The levels

| Level | Where | What |
|---|---|---|
| All requests | `.build/backlog.md` | One line each for ideas and follow-ups not yet started |
| One request, the big picture | `board.md`, `needs-user.md`, `request.md` in the request folder | Tasks and their status, what waits for the person, what was asked |
| One request, the detail | The other files of the request folder | The plan, briefs, reports, reviews, check logs |
| What is final | Git | The code, `docs/decisions.md`, `docs/architecture.md`, `docs/design/`, `docs/product/` |

## 2. What is written where

Paths are inside the request folder.

| Thing | File | Who writes it |
|---|---|---|
| The request as typed, kind, size, questions and answers, assumptions | `request.md` (`templates/request.md`) | Coordinator |
| The big picture: tasks, groups, statuses | `board.md` (section 4) | Coordinator |
| Something the person must do | `needs-user.md`, one block per action with a checkbox (`templates/needs-you.md`) | Coordinator |
| Product spec | `spec.md` (`templates/spec.md`) | Product manager |
| The definition of the whole product | `definition.md` (`templates/product-definition.md`); once approved, `docs/product/definition.md` in git | Product manager |
| Flows, screens, states, copy | `design.md` (`templates/design.md`) | UX designer |
| The plan | `plan.md` (`templates/plan.md`); for a work package, `plan-WP-<n>.md` | Lead planner (coordinator for a small request) |
| A proposed decision | `decisions.md`; accepted ones are copied to `docs/decisions.md` | Lead planner (coordinator for a small request) |
| A task brief | `tasks/T<n>.md` (`templates/task-brief.md`) | Lead planner (coordinator for a small request) |
| A developer's report | `reports/T<n>.md` (`templates/report.md`) | Developer |
| A review | `reviews/T<n>-r<k>.md` (`templates/review.md`) | Reviewer |
| Verify, the product walk | `verify.md`, `walk.md`, `walk/`; their results go into the pull request body | Gate-checker or reviewer, product walker |
| Spike findings | `findings.md` | Gate-checker |
| An out-of-scope finding | `follow-ups.md`, one `- ` line each | Reviewers and gate-checkers |
| A hand-off to the next session | `handoffs/<n>.md` (`templates/handoff.md`) | Coordinator |
| Large requests: fixed decisions, milestones, work packages | `fixed-decisions.md`, `milestones/M<n>.md`, `wp/WP-<n>.md` | Lead planner |
| The pull request | `pr.md` (`templates/pr-body.md`), then GitHub. Its body ends with `Request: <id>` | Coordinator |

Never write a secret, a token or `.env` content into any of these files.

## 3. When the coordinator updates which file

Keep the board true after each step. A board that lags is worse than none.

| Moment | Update |
|---|---|
| The request starts (`devflow start`, which makes an empty `board.md`) | Write `request.md` |
| The person answers a question | `request.md`, under questions and answers |
| The plan is ready | Fill the task table in `board.md` from the plan: every task `todo` |
| A developer starts | The task is `dev`, with its branch |
| A review starts | The task is `review`; add one to its rounds |
| A task merges (`RESULT … MERGED`) | The task is `merged` |
| A task fails after its re-plan, or waits on the person | The task is `failed` or `blocked` |
| A re-plan or a fix brief | Add the new task's row; after a re-plan, mark the old row `replaced` |
| A person is needed | A block in `needs-user.md`, and every step written out in the chat |
| The person says it is done | Tick the box |
| A large request: a work package or a gate moves | Its row in the work-package or gate table |
| Close | `devflow finish` moves each `- ` line of `follow-ups.md` to `.build/backlog.md`, naming its request |

`meta` holds the request's own status and is written by `request.sh`, never by hand: `triage planning waiting_go running needs_user verifying pr_open done cancelled handed_over`. Set one with `request.sh mark <id> <status>`; the table of when is in [protocol.md](protocol.md) section 12.

## 4. `board.md`

One table. The statuses are `todo`, `dev`, `review`, `merged`, `failed`, `blocked`, `replaced` (a task that a re-plan replaced).

```
# Board: <id>

| Task | Title | Group | Status | Rounds | Branch |
|---|---|---|---|---|---|
| T1 | <title> | G1 | merged | 1 | <branch> |
| T2 | <title> | G1 | review | 1 | <branch> |
| T3 | <title> | G2 | todo | 0 | - |
```

A large request adds two tables:

```
## Work packages
| WP | Title | Milestone | Blocked by | Status |
|---|---|---|---|---|

## Gates
| Milestone | Runs | Result | Pull request |
|---|---|---|---|
```

A work package uses the same words: `dev` is planning or building, `review` is all tasks merged and its Verify running, `merged` is Verify passed on the request branch.

## The backlog

`.build/backlog.md` is one list for all requests, newest last. One line each: what, why it matters, and the request it came from. It lives only on this computer, so anything that must survive a lost disk goes into a request, a decision or a doc in git.

```
- <what to do, one line> (from <id>)
```

## 5. The lifecycle of a request

The steps are in [README.md](README.md), "The flow in 8 steps"; `ORCHESTRATE.md` adds milestones and work packages for large requests. `/build status` shows where every request stands, from `devflow status` ([protocol.md](protocol.md) section 9).
