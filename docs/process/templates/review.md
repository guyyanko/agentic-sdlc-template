<!-- How to use: a reviewer writes this to .build/requests/<id>/reviews/T<n>-r<k>.md in the coordinator's checkout. Out-of-scope findings go into .build/requests/<id>/follow-ups.md, one line each, and each line begins with `- `: `devflow finish` moves only those to the backlog when the request ends. -->
## Summary
- Verdict: **approve | request_changes**. <Branch, scope check, merge-tree result in one line.>
- Checks (in my own detached worktree): <results>.
- Findings: <count by severity; the one that matters most>.
- Mutation probes: <how many checks removed, how many killed>.
- Follow-ups added: <count>.

## Findings

### F1 (high | medium | low, security | bug | test gap | scope | style): <title>
- Where: `<file>:<line>`
- Probe: <what you ran or wrote (not committed) and what happened>
- Fix: <what the developer should change>

## Checks run
Load at the time (`uptime`): <the load averages>

| Command | Result |
|---|---|
| `<the brief's Verify command>` | <result> |
| `pnpm check` | <result> |

Checked tree: <short hash> (record-pass)

## Mutation probes
| Check removed (file:line) | Suite result | Killed? |
|---|---|---|
| `<file>:<line>` | <green or red, counts> | <yes or no> |

A check whose removal leaves the suite green is a finding: its test cannot fail.
