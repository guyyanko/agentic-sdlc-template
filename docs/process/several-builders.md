# Several builders at once (optional)

## Summary
- The method assumes one person. Read this page only when two or more people build the same project, each on their own computer.
- They meet on GitHub: `main` through pull requests, and the pushed `build/*` branches. The request folders stay local, so people also talk to each other.
- A request is claimed by pushing its branch. `devflow look <id>` shows what the others' branches change.
- Only one request at a time changes the database schema: it holds a claim.

## Claiming
`devflow start <slug> --kind K --size S` (`devflow <command>` is `bash scripts/devflow/devflow.sh <command>`) pushes `build/<id>` at once, so the others see the request from its first minute. It refuses when the branch exists here or on `origin`. A branch belongs to whoever started it: never change or close someone else's request.

Two people can still start the same work under different names. Say what you are starting before you start it.

## Seeing each other's work
Run it at the start of a request and again before "go" and before the pull request:

```bash
bash scripts/devflow/devflow.sh look <id>
```

It prints at most 20 lines about the other open `build/*` branches on GitHub, the parts of the repo each changes and any claim, and also (once your request has code) every file both change, as `SHARED` lines. For every file they change: `bash scripts/team/request.sh overlap <id> --files`. Branches are pushed when a request starts and after every merged task, so it is at most one task behind.

## Who goes first
Where two requests change the same file, one goes first: by default the one whose branch was pushed first. The later one puts its tasks on those files in a later group, "starts after <their id> merges", and says so in its plan. The same area but different files: go, and name the neighbour in the brief. Whoever merges second merges over the first.

## The database schema claim
Numbered migrations that merge out of order can be skipped in production without any error. So before a task that changes the schema:

```bash
bash scripts/team/request.sh claim <id> db-schema
```

GitHub accepts exactly one claimant. The other gets `REFUSED claimed <their id>` and plans its schema task after that request merges, then runs `bash scripts/team/request.sh sync <id>` and only then generates its migration. `claim <id> db-schema --release` gives it back; `devflow finish` releases it too (`--handover` and `--milestone` keep it). A migration is never fixed by hand-editing the journal: delete it and generate it again.

## Handing a request over
Rare, and explicit.

- **The giver:** integrates every approved task; finishes or drops the tasks in flight (task branches never leave the computer); writes `handoffs/<n>.md` from `templates/handoff.md` (what is merged, what was dropped, what is left, the lines of `follow-ups.md`, which stay in the giver's folder, and the Linear issue's id if there is one); runs `bash scripts/team/request.sh push <id>`; sends the handoff file to the taker (it is not in git); then runs `devflow finish <id> --handover`.
- **The taker:** runs `bash scripts/team/request.sh adopt <id> --kind K --size S` (the handoff says which), and puts the handoff file into the new folder's `handoffs/`. `adopt` makes no `board.md`, no `notes.md` and no link to a Linear issue: the taker fills `board.md` from the handoff, writes `notes.md` (`/build` section 4), and writes the issue's id as the only line of the file `issue` in the request folder, or `finish` will not set the issue to Done. Then the taker runs `/build resume <id>`. The planner plans what is left, numbering new tasks after the highest one already merged. Ask the giver for `spec.md`, `design.md` and `plan.md` if they help.
- Taking it back later: `bash scripts/team/request.sh adopt <id> --kind K --size S --again`.

## Keeping up
Keep requests small and merge them soon. `bash scripts/team/request.sh sync <id>` merges the new `main` into the request branch and runs the checks ([protocol.md](protocol.md) section 8). Run it when a request you waited for merges, and on a request more than three days old. A red `main` stops everyone: whoever merged last fixes it first.

The ruleset on GitHub (`docs/runbooks/github-setup.md`) is the real guard of `main`; with several builders, set it up. Two requests that take the same decision id: [protocol.md](protocol.md) section 14.
