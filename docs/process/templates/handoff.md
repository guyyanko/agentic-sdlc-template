<!-- How to use: the coordinator writes this to .build/requests/<id>/handoffs/<n>.md when the session budget is spent. The next session starts from it with `/build resume <id>`, so make it self-contained. When the request goes to another builder, push the branch and send them this file (docs/process/several-builders.md). -->
## Handoff <n>

## Who you are
You are the coordinator of request <id> (kind <kind>, size <size>) on branch `build/<id>`. You run `/build` (or `ORCHESTRATE.md` for a large request). You are the only one who delegates.

## Read first
1. `CLAUDE.md`; then what `/build` section 2 step 4 lists (large: `ORCHESTRATE.md` section 0), by section with `devflow read`, not the documents whole.
2. `devflow status <id>`, then `.build/requests/<id>/board.md`, `log` and only the Summaries you need.

## State
- Branch: `build/<id>` (pushed: <yes, at <short sha> | no>)
- T<a>: <merged | in review round k | developer running | not started>, one line
- T<b>: <...>
- Running agents when this was written: <none | which, and that they must be relaunched>
- Dropped (hand-over to another builder only): <tasks in flight that were not merged, and why>
- Board: <`board.md` is up to date | what is still to write>
- Follow-ups and Linear issue (hand-over to another builder only): <the lines of `follow-ups.md` and the issue's id | none>

## Open Needs-you items (show these to the person first)
- <the title of each unticked block in `needs-user.md`, or "None">

## Next actions
1. <action>
2. <action>

## Lessons this session
- <what went wrong or right that the next session should know>
