# Specialist: refactor

**When to use:** the request changes how the code is built without changing what it does. `devflow prompt` adds this page to the planner and reviewer prompts of a `refactor` request.

## Planner add-on

- **The first task is characterization tests.** It writes tests that pin today's behaviour of the code about to change, and it must pass on the unchanged code. It merges **before** any refactor task starts.
- Refactor tasks depend on it (a later group in the plan). They **may not edit** those tests. If one of them must change, that is a behaviour change: stop and ask the coordinator.
- Keep each refactor task small enough to review (3 hours or less).

## Reviewer add-on

1. In your own detached worktree, run those tests on the branch **before** the refactor's changes (the merge base) and **after**. Both runs must pass with the same results.
2. Check the diff does not touch the characterization test files.
3. Remove a pinned behaviour on purpose (a mutation) and confirm a characterization test fails. If none does, the characterization is too thin: that is a finding.
4. Look for behaviour changes the tests do not cover (error messages, ordering, defaults). Report each as `F<n> (severity, bug)`.
