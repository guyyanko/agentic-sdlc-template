# Specialist: spike

**When to use:** the person wants an answer, not a change ("can we...", "what would it take to..."). The coordinator writes the plan (the questions and the time box) and a `gate-checker` runs it with the spike prompt; the steps are under "Spike" in `.claude/skills/build/sizes.md`.

## Rules

- **Findings only.** A spike changes no product code. Nothing merges unless the person asks.
- **Questions up front.** The plan starts with the list of questions the spike must answer. Each is one line and can be answered with evidence.
- **Time box.** State the limit (for example 2 hours) and what to do when it runs out: report what is known and what is not.
- **Output.** `findings.md` in the request folder, with:
  1. `## Summary` (at most 10 lines, plain language, the recommendation first).
  2. One section per question: the answer, then the evidence (commands run, results, links).
  3. Recommendation and the next request to run, if any.
- The work runs without isolation (the `gate-checker` role), because it commits nothing. The request ends with `request.sh close <id> --no-pr`.
- **Repo hygiene.** Commit only what a later fake, test or reader needs: recordings a fake will replay, or a short research note under `docs/research/`. Raw evidence (logs, measurement dumps, screenshots, network captures) stays out of the repo; the findings quote the numbers.
- Anything that needs a real account goes to Needs you with costs.
- If the person wants the findings kept in the repo, that is a new small request for a docs-only pull request. Otherwise the request ends with the findings and is `done`.
