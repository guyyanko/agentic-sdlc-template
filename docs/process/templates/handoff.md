<!-- How to use: the coordinator writes this to .build/requests/<id>/handoffs/<n>.md when the session budget is spent. The next session starts from it with `/build resume <id>`, so make it self-contained. When the request goes to another builder, push the branch and send them this file (docs/process/several-builders.md). -->
## Handoff <n>

## Who you are
You are the coordinator of request <id> (kind <kind>, size <size>) on branch `build/<id>`. You run `/build` (or `ORCHESTRATE.md` for a large request). You are the only one who delegates.

## Read first
1. `CLAUDE.md`, `docs/process/README.md`, `docs/process/board.md` and `docs/process/protocol.md` (once).
2. `.build/requests/<id>/meta`, `board.md` and `log`, then only the Summary of what you must decide on.

## State
- Branch: `build/<id>` (pushed: <yes, at <short sha> | no>)
- T<a>: <merged | in review round k | developer running | not started>, one line
- T<b>: <...>
- Running agents when this was written: <none | which, and that they must be relaunched>
- Dropped (hand-over to another builder only): <tasks in flight that were not merged, and why>
- Board: <`board.md` is up to date | what is still to write>

## Open Needs-you items (show these to the person first)
- <the title of each unticked block in `needs-user.md`, or "None">

## Next actions
1. <action>
2. <action>

## Lessons this session
- <what went wrong or right that the next session should know>
