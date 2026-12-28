# Start a new project from this template

## Summary
- This folder holds only the way of working: agent roles, commands, process docs, scripts and guards. No product code.
- Make a copy, open Claude in it, type `/setup-project`.
- Then `/build define the product`, and build from there.

## Start

1. On GitHub, click **Use this template** and clone your new repo. Or copy this folder to a new place, without its `.git` folder. Keep the original clean for the next project.
2. In the copy, open a terminal and type `claude --model opus`. Trust the folder when asked.
3. Type `/setup-project`. It asks a few plain questions, fills in the placeholders, names the package, installs, runs the checks and offers the first commit.
4. Put it on GitHub: [docs/runbooks/github-setup.md](docs/runbooks/github-setup.md).
5. Install the two plugins if you want them: [docs/process/plugins.md](docs/process/plugins.md), "Installing on a builder's computer".
6. Type `/build define the product`.

You need: Claude Code 2.1.324 or later, Node 24 or newer, pnpm (`corepack enable`), git, the GitHub CLI (`gh auth login`), and Docker if the project uses containers or the test database.

## Placeholders

`/setup-project` fills these. It first replaces this repo's `README.md` with a starter page for your project (`.claude/skills/setup-project/README.project.tmpl`). To do it by hand, search the folder for `{{`.

| Placeholder | What it is | Where |
|---|---|---|
| `{{PROJECT_NAME}}` | The display name | `CLAUDE.md`, the project's `README.md`, `CONTRIBUTING.md` |
| `{{PROJECT_SLUG}}` | The name in lowercase with dashes (repository, compose project) | `docs/process/safety.md`, `docs/runbooks/github-setup.md` |
| `{{PRODUCT_DESCRIPTION}}` | One or two sentences | `CLAUDE.md`, `README.md`, `docs/product/README.md`, `docs/design/direction.md` |
| `{{TARGET_USER}}` | Who uses it, a singular noun phrase | `CLAUDE.md`, `docs/product/README.md`, `docs/process/safety.md` |
| `{{OTHER_SYSTEMS}}` | Other live systems on your computer that agents must not touch | `CLAUDE.md`, `CONTRIBUTING.md`, `docs/process/safety.md` |
| `{{DEV_URL}}` | Where the app runs on your computer | `CLAUDE.md`, `README.md`, `CONTRIBUTING.md`, `docs/architecture.md`, `docs/process/safety.md` |
| `{{UI_LANGUAGE}}` | The language of the screens | `CLAUDE.md`, `CONTRIBUTING.md`, `docs/design/voice.md` |

The package in `package.json` is called `project-template`; rename it to your slug. Words in single braces in the docs under `docs/design/`, `docs/product/` and `docs/architecture.md` are filled as the project grows.

## What is optional, and how to remove it

| Part | To remove it |
|---|---|
| The Unslop and egm plugins | Set them to `false` under `enabledPlugins` in `.claude/settings.json`. Removing them fully also means the plugin pins and rules: ask `/build` to do it, since tests check them. |
| Several builders | Delete nothing; ignore [docs/process/several-builders.md](docs/process/several-builders.md). |
| Large requests | Nothing to remove: `ORCHESTRATE.md` runs only when a request is large. |
| The code graph | Ask `/build` to remove it: the role files, `.mcp.json`, the scripts and tests name it. |
| `devflow`, the optional Linear board tool | Delete `scripts/devflow/` and `tests/repo/devflow/`, and take `scripts/devflow` out of `tsconfig.json` and `graphql` out of `package.json`. |
| The default stack | Record another one in `docs/decisions.md` (it replaces D-4) and ask `/build` to change the tooling. |

## What the project still has to add

| What | Now | To do |
|---|---|---|
| `pnpm dev` | Prints "not set up yet" and fails | Point it at the app; describe it in `.claude/skills/dev/SKILL.md` |
| `pnpm e2e` | The same | A browser test on its own copy of the stack and its own ports; `pnpm e2e --up` and `--down` for the product walk |
| `pnpm test:integration` | The same | Database tests that read `TEST_DATABASE_URL` and stop without it |
| Deploy | None | A deploy from `main`, cloud described as code; see [docs/process/specialists/infra-deploy.md](docs/process/specialists/infra-deploy.md) |
| CI | `pnpm check` only | Add the database and browser tests as jobs, and make them required checks |
| Product, design, architecture docs | Skeletons | `/build define the product`, then the first screen request |

The usual way to add each is a `/build` request.
