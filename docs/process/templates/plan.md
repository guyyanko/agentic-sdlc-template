<!-- How to use: the lead planner writes this to .build/requests/<id>/plan.md (small: the coordinator, in 10 lines). The Summary is what the person reads before saying "go", so keep it plain. -->
## Plan

## Summary
<At most 10 lines, plain language for a non-technical reader: what we will build, how many tasks, how long, whether the person must do anything, and what they will see at the end.>

**Branch:** `build/<id>` · **Areas:** <the parts of the code, e.g. web, db>

## Tasks
| Task | Title | Group | Depends on | Est. (h) | Touches |
|---|---|---|---|---|---|
| T1 | <title, a Conventional Commit> | G1 | - | <h> | <every path or folder the task may change> |

## Other work in flight (overlap check)
- <another open request: same area? same files? which goes first> (None in flight.)

## Decisions needed
- <None, or one line per proposed decision; the full text is in `decisions.md`>

## Questions for the person
- <question with your recommended answer, or a step only a person can do, click by click> (None.)

## Decision texts
Ready-to-paste text for `docs/decisions.md`, one per proposed decision (the same text goes into the request's `decisions.md`):

```markdown
## D-? · <title> — PROPOSED
- **Status:** PROPOSED.
- **Date / by:** <date> · <who>
- **Context:** <why>
- **Decision:** <what>
- **Why not:** <alternatives>
- **Applies to:** <files and docs>
```

## Risks
| Risk | Mitigation |
|---|---|
| <risk> | <mitigation> |

## Verify for the whole request
```
<exact commands the gate-checker or reviewer runs on the request branch>
```

## Steps for the person after merge
- <Nothing, or numbered steps (see needs-you.md for the style)>

## Notes for the team
Sources read: <files and docs, one per line>
Findings: <what is true today that shapes the plan, with file paths>
Approach: <how the work is split and why in this order>
