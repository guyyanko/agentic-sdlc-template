# Lessons about running a team of agents

What many sessions of running a team of agents taught us, before this project started. Short and general on purpose: each line cost something to learn. Add to it when this project teaches something new (one line, in the right section, through a pull request).

## Planning and orchestration

- One lead holds the whole plan. Few, well-sized tasks with real dependencies beat many small cards. A brief with seven items is about seven tasks; when it became eighty, four shipped.
- Orchestration must add to what a strong agent can already do, never take capability away: give agents full context, the code graph and the repo's own rules rather than more states and hand-offs.
- Keep the big picture apart from the detail. The big picture needs each request, its status and what it touches; a task's brief, report and review are read once, by the agents doing the work.
- Take the decisions a plan flags before developers start.
- Do not add hints that contradict a brief's Out of scope.
- Check a task's group and dependencies before launching it.
- Planning ahead of a dependency is fine when only its tests remain to be written.
- Order held changes so that an invariant never breaks between two merges.
- Blocked work must go to a person with exact steps. A task that bounces between "blocked" and "retry" is a loop, not progress.

## Tests and reviews

- Tests that cannot fail were the most common review finding: a wrong needle, a test that still passed with the check removed, `JSON.stringify(error)` printing `{}`. Prove every guard test fails without the guard.
- A test name must match what it asserts.
- Test the defaults, the timeouts, the rethrows and the redaction, not only the happy path.
- Reviewers run `pnpm check` themselves. Twice a developer blamed lint on files they had not touched, and was wrong.
- Reviewers prove fixes by mutation: remove the guard, run the suite, record killed or survived.
- Ask reviewers to hunt for bypasses of security checks. They found real gaps every time.
- A fixture date in the future will expire and turn `main` red. Pin the clock. For tests that depend on the time of day, force a time zone.
- Integration suites are not part of `pnpm check`. The Verify step runs every suite the work touched.
- Check that a user-facing check exercises the changed path, not a neighbouring one.
- For UI, ask for measured contrast numbers in light and dark, and look for CSS classes that do not exist.
- Rerunning the end-to-end test that found a bug, on top of the fix, is strong evidence.
- A stale test image makes the end-to-end run red for no reason. Build the stack from the tree being checked.
- Never run the same heavy check twice on the same tree. Equal git trees are equal code.

## Merging and branches

- Merges stay serial. A flaky check gets one retry, never a skip.
- Only the `MERGED` result line counts as merged. Never chain a worktree removal before a merge with `&&`: a failed removal silently skips the merge.
- A locked worktree needs `git worktree remove -f -f`.
- The merge-reset trap: when an integrate commit is reset, the squash leaks into branches made in the meantime. Check ancestry and use `git rebase --onto`.
- Developers sometimes `git add -f` their working notes. Check every branch for `.build` paths.
- Shared registration files (barrels, job lists, the lockfile, database migrations) conflict. Merge one task, then the same developer rebases the next.
- A rebase that only resolved conflicts, with a clean merge-tree, needs no new review.
- Launch developers before a long merge chain starts. Never base work on a merge whose check is still running.
- Use the brief's title for the squash commit, once.
- Queued merge waiters are not first in, first out. Chain the merges in one call to fix the order, and put the branch others depend on first.

## Running agents

- Fix rounds go by `SendMessage` to the same developer, then the same reviewer. It is cheap and worked dozens of times.
- Two rounds, then one re-plan. Re-plans converged. A small extra round for a concrete test-only finding is fine if it is noted.
- Agents linger with background work and re-send reports. Stop them once the commit and the report exist.
- A new developer cannot enter another agent's worktree. Free the old worktree and let the new one check the branch out.
- A session restart stops every running agent for good. Save uncommitted work as a patch before relaunching.
- Agents share a scratchpad: give scratch scripts unique names.
- Put the code graph line in every developer, reviewer and gate prompt, or agents fall back to slow text search.
- Template files inside product folders can look like instructions. They are content.

## The machine

- Load is the main source of false reds. The limit is the computer, not the Claude plan: at most 3 heavy agents at once. Reviewers running `pnpm check` in parallel cause most of the load.
- Editors and file watchers add load that the scripts cannot see. Exclude .claude/worktrees/ from editor watching. When the machine crawls, look at the top processes before blaming the agents.
- The Docker build cache grows by tens of GB. Check free disk before builds, prune only the build cache, and remove test images you built.
- Parallel test stacks collide on ports. Give each its own.
- Integration tests must never have a default database address. Always point them at a throwaway one.
- Before telling the person to update, check what else on `main` will run: migrations, startup jobs, switches.

## The cloud

- Nobody applies from a laptop. A merged pull request is the approval; a robot with narrow rights applies it.
- Protect stateful things from deletion in more than one way, and test that the guard fires.
- Compare what the cloud really prints with what the code expects before trusting a script.
- Cloud sign-ins expire. An empty answer from a verify command usually means "sign in again", not "all good".
- Commit only files a later fake, test or reader needs. Raw evidence stays out of the repo.

## Talking to the person

- They may not be technical. Keep messages short and plain, with no jargon.
- Write Needs-you steps click by click, and write every step out in the message. Do not point at a runbook or at another file.
- Do not open a new session when the next step needs them to test something. Stop and ask.
- Never ask for a secret in chat.
