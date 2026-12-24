<!-- How to use: the coordinator writes this to .build/requests/<id>/pr.md and passes it to `request.sh pr --body-file`. It is the durable record of the request on GitHub, and the person reads the Summary before clicking Squash and merge. It carries what stays on this computer otherwise: the Verify and product-walk results and the review rounds. The "Request" line names the request; a milestone PR of a large request also names the milestone and its work packages. -->
## Summary
<At most 6 lines, plain language: what changed for the user and why.>

## What changed
- <area>: <one line>

## How it was checked
- `<command>`: <result>
- Mutation probes: <checks removed, how many were caught>
- Product walk: <pass, screens walked | not needed>

## Reviews
- T<n> <title>: round 1 <verdict>, round 2 <verdict>

## Follow-ups (moved to the backlog after the merge)
<None | one line each, from follow-ups.md>

## Shared contracts changed
<None | which of: docs/decisions.md, interfaces the project has frozen, database migrations, .claude/, docs/process/, scripts/team/. Other open requests pick these up at their next sync.>

## Needs you after merge
<Nothing | numbered steps>

## Cloud
<Nothing changes in the cloud | what the deploy will change, and what it costs>

## Request
Request: <id>
