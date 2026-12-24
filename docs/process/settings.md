# Settings: the knobs

Every knob is an environment variable. The defaults suit most machines, so you only set one when you want something different.

## How to set them

Personally, in either of these:

- `.claude/settings.local.json` (git-ignored, yours alone), in an `env` block that reaches Claude's Bash commands:

  ```json
  { "env": { "TEAM_DEVS_MAX": "2", "TEAM_OPEN_SESSION": "my-terminal-opener" } }
  ```

- or `export TEAM_DEVS_MAX=2` in the shell that starts Claude.

**Never** put them in the committed `.claude/settings.json`: that file is shared by everyone who works on the project.

## Table

| Variable | Default | Meaning |
|---|---|---|
| `TEAM_CORES` | detected | Core count used by `load.sh` (set in tests) |
| `TEAM_LOADAVG` | read from the machine | Fake load average `load.sh` uses (tests) |
| `TEAM_DEVS_DEFAULT` | clamp(0.4 x cores, 1, 4) | Developers launched at once under normal load |
| `TEAM_DEVS_MAX` | clamp(0.6 x cores, 1, 6) | Developers allowed at once while the load is low |
| `TEAM_LOAD_FULL_PER_CORE` | 6 | Full speed (up to the max) while the 5-minute load is below this times cores |
| `TEAM_LOAD_HOLD_PER_CORE` | 15 | Launch no developer while the 5-minute load is above this times cores; merges wait while the 1-minute load is at or above it |
| `TEAM_DISK_PRUNE_GB` | 30 | Below this much free disk, `disk-check.sh` prunes the Docker build cache (never images, containers or volumes) |
| `TEAM_DISK_HOLD_GB` | 15 | Below this, `disk-check.sh` prints HOLD: build nothing and tell the person |
| `TEAM_TESTPG_PORT` | 55443 | Port of the throwaway test Postgres made by `testpg.sh` (127.0.0.1 only) |
| `TEAM_TESTPG_NAME` | `project-build-testpg` | Its container name |
| `TEAM_TODAY` | today | The day `request.sh new` puts in a request's id, as `yyyymmdd` (tests) |
| `TEAM_OPEN_SESSION` | unset | A command that opens a new terminal with Claude. Called as `$TEAM_OPEN_SESSION "<repo>" "<one-sentence message>" opus`. Unset: the coordinator prints one line for you instead |
| `TEAM_COMMIT_TRAILER` | unset | Extra commit trailer lines added to every integrate commit |
| `TEAM_CHECK_CMD` | `pnpm install --frozen-lockfile --prefer-offline && pnpm check` | The check `request.sh integrate`, `sync` and `pr` run |
| `TEAM_LOCKFILE_CMD` | `pnpm install --lockfile-only` | What `request.sh sync` runs to rebuild the lockfile after it took `main`'s copy in a lockfile-only conflict |
| `TEAM_ALWAYS_CHECK` | unset | `1`: never skip a check on a tree a reviewer already recorded |
| `TEAM_DRY_RUN` | unset | `1` makes `request.sh pr` and `scripts/build-loop.sh` print the commands instead of running them |
| `ALLOW_MAIN_PUSH` | unset | **The first push of the repository, and emergencies only.** `ALLOW_MAIN_PUSH=1 git push …` lets one push to `main` through the git guard and prints a warning. Say why in the chat |
| `ORCHESTRATOR_MODEL` | `opus` | Model `scripts/build-loop.sh` gives each unattended cycle |
| `TEAM_CLAUDE_BIN` | `claude` | The Claude command `scripts/build-loop.sh` runs (tests replace it) |

The load numbers from `load.sh` are an upper bound. The rule in `protocol.md` section 6 (at most 3 heavy agents, 2 of them developers) comes first, because the machine also runs other sessions and editors that `load.sh` cannot see.

The app's own settings are the project's to define. Keep their names, never their values, in a committed example file.
