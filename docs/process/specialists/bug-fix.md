# Specialist: bug fix

**When to use:** the request fixes something that is broken. `devflow prompt` adds this page to the planner, developer and reviewer prompts of a `bug-fix` request. The coordinator uses the planner part when it writes the brief of a small request.

## Planner and developer add-on

- Task 1 **reproduces the bug with a failing test first**. Put the failing output in the report as **RED**.
- Then make the fix and show the same test passing as **GREEN**.
- The test must fail for the reason the bug is reported, not for an unrelated reason.

## Reviewer add-on

1. In your own detached worktree, turn the fix **off** (revert the fix lines, keep the test) and run the test. It must fail with the reported symptom. If it still passes, the test does not cover the bug: `request_changes`.
2. Turn the fix back on and run the test, then `pnpm check`.
3. Check the fix is no wider than the bug. Report anything extra as `F<n> (severity, scope)`.
