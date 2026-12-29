# Agentic SDLC template

A ready-made team of Claude Code agents that covers the whole software development life cycle (SDLC): product, design, planning, building, review and release. You say what you want in plain words. The team plans it, builds it, reviews it and hands you a pull request to approve.

This repo holds only **the way of working**: agent roles, commands, rules, scripts and guards. There is no app inside. Copy it to start a new project.

## How it works

```mermaid
flowchart TD
    You(["You: /build add a sign-in page"]) --> Size{"How big is it?"}
    Size -->|Small: 1 task| Brief["Coordinator writes a short plan"]
    Size -->|Medium: 2 to 6 tasks| Spec["Product manager: what and why<br/>UX designer: screens and words"]
    Size -->|Large: milestones| Large["The medium flow,<br/>repeated for each milestone"]
    Spec --> Plan["Lead planner: plan and task briefs"]
    Plan --> Go(["You say: go"])
    Brief --> Dev["Developers build,<br/>each in a separate copy of the code"]
    Go --> Dev
    Dev --> Review{"Reviewer<br/>approves?"}
    Review -->|No, fix it| Dev
    Review -->|Yes| Merge["Merge into the request's branch<br/>and run all checks"]
    Merge --> Check["Check the whole request<br/>and walk through the screens"]
    Check --> PR(["You approve the pull request"])
```

Five ideas hold it together:

1. **One coordinator.** The Claude session you type in hands out the work. The other agents never start agents of their own.
2. **Nobody approves their own work.** A different agent reviews every task, runs the checks again and tries to break the tests.
3. **Developers work apart.** Each one gets its own copy of the code (a git worktree), so they don't get in each other's way.
4. **Files are the memory.** Plans, briefs, reviews and progress are local files, so a new session can pick up where the last one stopped.
5. **You decide.** You say "go" on bigger plans, and only you approve what reaches `main`.

## The team

| Role | What it does | Model |
|---|---|---|
| Coordinator | Your main session. Sizes the request, hands out work, talks to you | Opus or Fable |
| `product-manager` | Writes who it is for and what "done" means | Opus |
| `ux-designer` | Designs the screens, every state and the exact words | Opus |
| `lead-planner` | Splits the work into tasks and writes a brief for each | Opus |
| `developer` | Builds one task, with tests | Sonnet |
| `reviewer` | Checks one task and tries to break it | Opus |
| `gate-checker` | Checks the finished request as a whole | Opus |
| `product-walker` | Uses the screens the way a real person would | Opus |

The planning roles join only when a request needs them. A bug fix usually takes one developer and one reviewer.

## What a session looks like

An illustration of a medium request:

```text
You     /build let customers save items to a wishlist

Claude  This is a new feature, medium size.
        Question: do people need to be signed in to save an item?
You     Yes.

        product-manager   writes the spec
        ux-designer       designs the screens
        lead-planner      writes the plan: 3 tasks

Claude  The plan: T1 saves the items, T2 adds the button, T3 adds the page.
        T1 goes first, then T2 and T3 together. Say "go" to start.
You     go

        developer (T1)    builds     ->  reviewer approves          ->  merged
        developer (T2)    builds     ->  reviewer asks for a fix
                          fixes it   ->  reviewer approves          ->  merged
        developer (T3)    builds     ->  reviewer approves          ->  merged
        gate-checker      checks the whole request: pass
        product-walker    tries the screens: pass

Claude  The pull request is ready. Read the Summary, then click Squash and merge.
```

The same session, showing who works when:

```mermaid
sequenceDiagram
    actor You
    participant C as Coordinator
    participant P as Planning roles
    participant D as Developers
    participant R as Reviewers
    You->>C: /build a wishlist
    C->>P: Write the spec, design and plan
    P-->>C: 3 tasks
    C->>You: Here is the plan
    You->>C: go
    C->>D: T1
    D-->>C: done
    C->>R: Review T1
    R-->>C: approved, so T1 is merged
    par At the same time
        C->>D: T2
    and
        C->>D: T3
    end
    D-->>C: done
    C->>R: Review T2 and T3
    R-->>C: approved, so both are merged
    Note over C: Final check of the whole request
    C->>You: Pull request ready
```

A small request skips the planning roles and the "go":

```text
You     /build fix the typo on the checkout button
        coordinator writes the brief  ->  developer  ->  reviewer  ->  quick look at the screen
Claude  The pull request is ready.
```

## Start a project

You need [Claude Code](https://code.claude.com/docs), Node 24.2 or newer, pnpm, git and the GitHub CLI. Some projects also need Docker.

1. Click **Use this template** on GitHub, then clone your new repo.
2. Open a terminal in it and type `claude --model opus`.
3. Type `/setup-project`. It asks a few questions, fills in your project's details and runs the checks.
4. Type `/build define the product`, then `/build` for each thing you want.

[TEMPLATE.md](TEMPLATE.md) has the details: what is optional, and what your project still has to add.

## What you type

| Command | What it does |
|---|---|
| `/setup-project` | Turns a fresh copy into your project. Run it once |
| `/build <what you want>` | Builds, fixes or changes something |
| `/build status` | Shows what is going on and what waits for you |
| `/build resume <id>` | Continues a request in a new session |
| `/dev` | Runs the app on your computer, once your project has one |

## devflow

`devflow` is a small command line in `scripts/devflow/` that takes a request from its branch to its
close. It can also keep a Linear board for agents, but Linear is optional.

```bash
bash scripts/devflow/devflow.sh look      # can a request start here?
bash scripts/devflow/devflow.sh status    # what is open, and what waits for you
bash scripts/devflow/devflow.sh --help    # every command
```

`/build` runs it for you. Read [the guide](scripts/devflow/README.md), or
[how to keep your copy up to date](TEMPLATE.md#keep-devflow-up-to-date).

## The workspace

| Path | What is there |
|---|---|
| `CLAUDE.md` | The rules every Claude session reads first |
| `.claude/agents/` | The seven roles, one file each |
| `.claude/skills/` | The commands above |
| `.claude/settings.json` | Blocked commands and the outside plugins |
| `docs/process/` | The method in full, the safety rules and the document templates |
| `docs/product/`, `docs/design/` | Starting pages for your project to fill in |
| `scripts/team/` | Branches, merging, machine load and the code map |
| `scripts/devflow/` | `devflow`: starts, publishes and closes requests; can also keep a Linear board, if you want one |
| `ORCHESTRATE.md` | How large requests run |
| `tests/repo/` | Tests that keep this kit working |

The other files in the root are settings for TypeScript, tests and code style.

Each request keeps its files in one folder on your computer, which never goes into git:

```text
.build/requests/20260105-wishlist/
  request.md       what you asked for
  board.md         the tasks and how far each one is
  needs-user.md    what waits for you
  plan.md          the plan
  tasks/           one brief per task
  reports/         what each developer did
  reviews/         what each reviewer found
```

## Safety settings

- **`main` is protected.** A git hook blocks direct pushes. Add the matching rule on GitHub with [this guide](docs/runbooks/github-setup.md).
- **Risky commands are blocked** in the shared settings, such as force pushes, deleting Docker volumes and reading `.env` files.
- **The computer isn't overloaded.** At most three heavy agents run at once, two of them developers.
- **Tests never use real services**, such as payments, email or AI models.
- **Outside plugins are optional.** Two are declared, each fixed to one exact version, and nothing installs them for you.

These settings catch accidents. They are not a security boundary, so read a pull request before you approve it.

## Read more

- [The method on one page](docs/process/README.md)
- [How tasks are tracked](docs/process/board.md)
- [Safety rules](docs/process/safety.md)
- [Lessons learned](docs/process/lessons.md)
- [The devflow guide](scripts/devflow/README.md)
- [Working on this repo](CONTRIBUTING.md)

## License

[MIT](LICENSE). You can use, change and share it, as long as you keep the license notice.
