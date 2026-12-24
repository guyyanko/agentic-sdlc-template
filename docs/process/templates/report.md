<!-- How to use: a developer writes this inside its own worktree at .build/requests/<id>/reports/T<n>.md (git-ignored; never git add -f) and returns that absolute path. A fix round adds a "## Round <k>" section at the end. -->
## Summary
<At most 10 lines: done or not, what changed, the checks and their result, anything the reviewer should look at first.>

Branch: `<branch>` · Worktree: `<absolute path>` · Image rebuild: <YES (which image) | NO>

## What changed
- <file or area: one line each>

## RED / GREEN
- RED: <the failing test and its failure message before the fix; "n/a" for a feature>
- GREEN: <the same test passing after the fix>

## Checks run
| Command | Result |
|---|---|
| `<command>` | <pass, N/N> |
| `pnpm check` | <pass> |

## Notes
- <decisions you made, things you noticed, disagreements with the brief>
- Needs a person: <nothing | exactly what they must do, step by step>
