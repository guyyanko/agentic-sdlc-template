# Working on {{PROJECT_NAME}}

This page is for the person who builds. You describe what you want, Claude plans it, builds it on its own branch and hands you a pull request.

## Before you start

- A Claude plan that includes Claude Code. Sign in once by running `claude`.
- Docker Desktop, running, when the project uses containers or the throwaway test database, and at least 30 GB of free disk.
- Node 24.2 or newer and pnpm (`corepack enable`), and git.
- The GitHub CLI, signed in with `gh auth login`, so Claude can open pull requests.

## First time

1. A new project from the template: follow [TEMPLATE.md](TEMPLATE.md) first. Joining an existing one: clone it and open a terminal in it. Not on GitHub yet? [docs/runbooks/github-setup.md](docs/runbooks/github-setup.md) puts it there, with the protection of `main`.
2. Run `pnpm install`. This also switches on the push guard (it sets git's `core.hooksPath` to `.githooks`).
3. Start Claude in the repo root: `claude --model opus`.
4. Approve the `codegraph` server when asked: it is the code map the agents use.

## Run the product: `/dev`

Type `/dev`. Claude checks your computer, tells you in plain words what is missing, starts what the project needs and gives you the address ({{DEV_URL}}). `/dev stop` stops it; your data is kept. `/dev test` runs the tests. Until the project has set up `pnpm dev`, it says so.

## Build something: `/build <what you want>`

Say what you want in your own words:

- `/build let people sign in with an email link` (feature)
- `/build fix the home page that scrolls sideways on a phone` (bug fix)
- `/build tidy the settings code without changing what it does` (refactor)
- `/build find out how long one upload can take` (spike)
- `/build define the product` (the product manager writes the whole product down, before anything is planned)
- `/build the first milestone of the product definition` (large: milestones and work packages)

Claude sizes your request:

| Size | What it means | What you do |
|---|---|---|
| Small | One focused change | Nothing. It goes straight ahead. |
| Medium | A few tasks | Read the plan and say "go". |
| Large | A slice of the product, with milestones | Read the plan and say "go". One pull request per milestone. |

For something people will see, a product manager agent first writes a short spec and a designer agent the screens; you get asked only what changes the outcome. Every request ends with a pull request. Read its **Summary**, then click **Squash and merge** on GitHub.

- Two requests at once on your machine: start the second in its own session with `claude --worktree <name>`.
- Come back later: `/build resume <id>`. `/build status` shows the board; in a terminal, `bash scripts/devflow/devflow.sh status` gives the same list.
- The pull request is out of date: `/build refresh <id>`.
- Dropping a request: `/build abandon <id>`. It removes the branch.

## The board

Everything about a request is in files on your computer, in `.build/requests/<id>/`: `board.md` (the tasks and their status), `needs-user.md` (what waits for you), the plan, reports and reviews. What is left for later is in `.build/backlog.md`. They are not in git; the pull request sums the request up. The full map is [docs/process/board.md](docs/process/board.md). More than one person building: [docs/process/several-builders.md](docs/process/several-builders.md). A project may also use a Linear board: [the devflow guide](scripts/devflow/README.md#connect-linear).

## How "Needs you" works

Some things only you can do: create an account, click through a consent page, choose between two designs. Claude then adds a block to the request's `needs-user.md`, with the steps click by click and what each costs, and writes the same steps in the chat.

1. Do the steps.
2. Tick the box (or tell Claude "done").
3. Claude carries on from there.

Secrets go only into your local `.env` or into the cloud's secret store. Never paste a key into the chat.

## Never run

- `docker compose down -v` or anything that removes volumes. It deletes your local data.
- Anything against containers you did not start for this project. Other live systems run on the same computer ({{OTHER_SYSTEMS}}).
- `git push` to `main`. It is blocked. The one planned exception is the very first push of the repository (`docs/runbooks/github-setup.md`). Otherwise, for a real emergency only: `ALLOW_MAIN_PUSH=1 git push ...`.
- `--force` pushes to shared branches.
- `terraform apply`, or any change to the cloud, from your computer. The cloud changes only through merged pull requests.
- Committing `.env`, or pasting keys anywhere.

The committed Claude settings refuse most of these as a guard against accidents. They are not a security boundary, so the rule is still yours to keep.
The real guard is on GitHub: the ruleset on `main` and its required checks (`docs/runbooks/github-setup.md`). Merge only when every check is green. A red `main` is a stop: fix it before anything else is merged.

## Where things are

- `docs/process/`: the method, the board, safety rules, lessons and templates. Start at [docs/process/README.md](docs/process/README.md).
- `.build/`: the working files of your requests (git-ignored).
- `.claude/agents/`: the team roles (product manager, UX designer, lead planner, developer, reviewer, gate checker, product walker).
- `.claude/skills/`: the commands `/build`, `/dev` and `/setup-project`.
- `scripts/team/`: the helper scripts those commands run.
- `scripts/devflow/`: the `devflow` command line ([guide](scripts/devflow/README.md)).
- `docs/decisions.md`: decisions that are final. `docs/architecture.md`: how the system fits together.

## Updating dependencies

- **Dependabot** opens update pull requests every Monday (`.github/dependabot.yml`): all minor and patch updates together in one pull request, and one for the GitHub actions. Treat them like any other pull request: merge when green. It does not propose major package updates, because they may need code changes: ask `/build` for one when you want it.
- **pnpm waits a day.** It refuses a package version younger than one day (`minimumReleaseAge` in `pnpm-workspace.yaml`), and re-checks this on every install. If an install fails with "does not meet the minimumReleaseAge constraint", wait a day. Only for an urgent security fix, name that version under `minimumReleaseAgeExclude` in the same file.
- **Node and pnpm are updated by hand,** each in one pull request: Node in `.node-version` and `.github/workflows/ci.yml` (and `engines` in `package.json` for a new major); pnpm in `packageManager` in `package.json` and the `npm install -g pnpm@` line of `.github/workflows/ci.yml`.
- **`devflow`** is updated with its own command, not by Dependabot: see [TEMPLATE.md](TEMPLATE.md#keep-devflow-up-to-date).

## Personal settings

Everything you can tune is an environment variable, listed in [docs/process/settings.md](docs/process/settings.md). Set yours in `.claude/settings.local.json` under `env` (git-ignored). Never put them in the committed `.claude/settings.json`, which is shared.

## Conventions

- Tests go with every change. Tests never call real outside services.
- Run `pnpm check` before you finish. It must pass.
- Database tests need the throwaway Postgres: `bash scripts/team/testpg.sh up`, then `export TEST_DATABASE_URL="$(bash scripts/team/testpg.sh url)"`.
- Conventional Commits, for example `feat(web): add the thing`. Pull requests are squash-merged, so the PR title is the commit.
- Text in the UI is plain language, in {{UI_LANGUAGE}}, for someone who may not be technical.
