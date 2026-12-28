# Decisions

Decisions that are final for everyone working in this repo, newest last.

How to add one: `docs/process/protocol.md` section 14. Ids are `D-1`, `D-2`, ...: a new entry takes the next free number when it is merged. A proposed decision is written first in its request's `decisions.md`. Each entry states its decision in full and stands on its own. To change a decision, add a new entry that says which one it replaces; never edit an old one except to mark it `SUPERSEDED by <id>`. An entry marked `PROVISIONAL` is a starting default that a named request must confirm or replace; build on it, but do not treat it as final.

```markdown
## D-<n> · <title> — ACCEPTED
- **Date / by:** <date> · <who>
- **Context:** <why>
- **Decision:** <what>
- **Why not:** <alternatives>
- **Applies to:** <files and docs>
```

## D-1 · Tasks are tracked in local files — ACCEPTED
- **Date / by:** founding · the template
- **Context:** A team of agents needs a board and a place for briefs, reports and reviews, without slow calls to an outside tracker.
- **Decision:** Each request has a folder `.build/requests/<id>/` (git-ignored) with its big picture (`board.md`, `needs-user.md`, `request.md`) and its detail; `.build/backlog.md` holds what is left for later. Git holds code, this log, and architecture, design and product docs. The pull request is the record of a request.
- **Why not:** An outside tracker (an account to connect and many slow calls); committed tracking files (merge conflicts, noise).
- **Applies to:** `docs/process/`, `.claude/`, `scripts/team/`.

## D-2 · `main` changes only through squash-merged pull requests — ACCEPTED
- **Date / by:** founding · the template
- **Decision:** Every change reaches `main` as a squash-merged PR from a `build/<id>` branch. A local push guard blocks direct pushes. A person merges; agents never do unless told in that session.
- **Applies to:** `.githooks/pre-push`, `scripts/team/request.sh`.

## D-3 · Tests never touch real services — ACCEPTED
- **Date / by:** founding · the template
- **Decision:** Tests use fakes and a throwaway database. No test calls a real AI model, payment, email, cloud or GitHub service, or uses real people's data.
- **Applies to:** every test.

## D-4 · The default stack — PROVISIONAL
- **Date / by:** founding · the template
- **Provisional:** a starting default. The first planning request that follows the product definition confirms it or replaces it with a new entry.
- **Decision:** TypeScript on Node 24, pnpm workspaces, Vitest, Biome. Suggested, not in the template: packages/ and apps/ folders, Postgres, Playwright, Terraform. Every project provides `pnpm check`, `pnpm test:integration`, `pnpm e2e` and `pnpm dev`.
- **Applies to:** the whole repo.

## D-5 · Outside Claude skills come in as plugins pinned to an audited commit — ACCEPTED
- **Date / by:** founding · the template
- **Context:** Two outside skills help the team: Unslop (heydamir/unslop, CC BY 4.0) repairs screens that look AI-made; Elephant-Goldfish, egm (google/elephant-goldfish-model, Apache-2.0) has fresh-context reviewers critique a design document. Both were audited read-only on 2026-12-17. A plugin that follows a moving `main` could change what our agents read at any time, and Unslop's `snapshot.mjs` can read local files when pointed at a hostile page (heydamir/unslop#70, unfixed at the pinned commit).
- **Decision:** Both are Claude Code plugins declared in the shared `.claude/settings.json`, each pinned by full commit SHA with `autoUpdate: false`: `heydamir` (`heydamir/unslop`, 896748a3220f50b16070b065941d9abba9e9b4f3) and `egm` (`google/elephant-goldfish-model`, c78ce56752ee0b15feacc182cb7cd92c4e58b0e8). A person installs them; nothing installs them for an agent. No Unslop script is ever run. egm starts only by a person's command. Moving a pin is its own request with a fresh audit. The rules are in `docs/process/plugins.md`.
- **Why not:** Copying the files (updates would not be a reviewed pin change); tracking `main` (unreviewed changes reach our agents).
- **Applies to:** `.claude/settings.json`, `CLAUDE.md`, `docs/process/plugins.md`, `.claude/`, `ORCHESTRATE.md`.

## D-6 · The code graph is the first tool for exploring code — ACCEPTED
- **Date / by:** founding · the template
- **Decision:** Agents ask the `codegraph` tools who calls, implements or uses something before searching text. The graph is built from a commit of `main`; files changed since are searched directly.
- **Applies to:** `.mcp.json`, `scripts/team/codegraph.sh`, the role files.

## D-7 · Plain language, and no secrets in git — ACCEPTED
- **Date / by:** founding · the template
- **Decision:** Everything a person reads is in plain words. No secret goes into git, logs, chat or the browser; settings are read and checked in one place.
- **Applies to:** the whole repo.

## D-8 · devflow has five lifecycle commands, not nine — ACCEPTED
- **Date / by:** 2026-12-28 · lead planner, the person
- **Context:** Nine names were given: `look`, `start`, `publish`, `ready`, `finish`, `tidy`, `next`, `status`, `needs`. Four of them would repeat another command. Every extra command is one more thing an agent has to read about and can mix up.
- **Decision:** Build `look`, `start`, `status`, `publish` and `finish`. The other four are folded in: `ready` is `publish --check` (the same checks, without publishing); `tidy` is the last part of `finish` (it lists what is left over; `integrate` already removes the rest); `needs` is part of `status` (and `devflow linear board needs` for the Linear board); `next` is dropped, because `devflow linear next` picks the next issue and `status` shows the backlog, and the step between two milestones, `request.sh next`, is `finish --milestone`. No lifecycle command merges a pull request, pushes by itself, or does a git change that `request.sh` does not do.
- **Why not:** All nine (two would be plain aliases, and there would be three different things called "next"). None, only documents (the checks before a pull request and after a merge are the steps agents forget).
- **Applies to:** `scripts/devflow/flow/`, `docs/process/`, `.claude/skills/build/`.

## D-9 · The lifecycle commands are part of the method; Linear stays optional — ACCEPTED
- **Date / by:** 2026-12-28 · lead planner, the person
- **Context:** The process documents can only get shorter if they may say "run `devflow publish`" in place of a list of checks. Until now `devflow` was optional as a whole.
- **Decision:** `/build` uses the five lifecycle commands. A project without `devflow.config.json`, like the template itself, has no Linear board: the commands then work from local files and never look for a key, settings or a network address of Linear. A `devflow.config.json` that is there but wrong is refused, never ignored. `request.sh` stays the only script that changes branches or pushes, keeps all its commands, and can be used directly when `devflow` cannot run. Inside `devflow`, the Linear part never imports the lifecycle part and knows nothing of branches or requests.
- **Why not:** Keep all of `devflow` optional (the documents would have to describe both ways and get longer). A setting that switches Linear on or off (one more thing to get wrong; the settings file already says it by being there).
- **Applies to:** `scripts/devflow/`, `docs/process/`, `.claude/skills/build/`, `ORCHESTRATE.md`.

## D-10 · A status or label change in Linear is never sent later — ACCEPTED
- **Date / by:** 2026-12-28 · lead planner, the person
- **Context:** When Linear is away, `devflow` keeps a change and sends it with a later command. For a status or a label that can undo what a person did by hand in between. At the moment the change is kept, Linear cannot be asked what the status was, so there is nothing reliable to compare with later.
- **Decision:** `linear set` with `state=`, `+label` or `-label` is made at once or fails with "nothing was changed", like `claim` and `assignee=` today. One that an older version left waiting is not sent: it moves to the rejected list with the reason. New issues, comments, blockers and texts are still kept and sent later: they add something, or are checked against the text they were made from. `set state=X from=Y` changes the status only when it is Y at that moment; the lifecycle commands always use it.
- **Why not:** Compare times ("was the issue changed after we were asked?"): it depends on two clocks and on when Linear moves its "updated" time, which its documents leave open. Send it and name it in a note: the person's change would still be undone.
- **Applies to:** `scripts/devflow/linear/`. It narrows behaviour 8 of the first devflow request.

## D-11 · A second claim of the same issue is refused, on one computer — ACCEPTED
- **Date / by:** 2026-12-28 · lead planner, the person
- **Context:** Agents that share one key are the same user for Linear. Today a second agent that claims an issue gets `OK`, with only "(was already yours)" to warn it.
- **Decision:** `claim` refuses an issue that one of your accounts already holds and that is already started. `claim --again` is for the agent that holds it and goes on with its own work. Claims on one computer wait for each other, so of two agents that claim a free issue without `--again`, exactly one gets `OK`. **What remains possible:** two computers (or two different state folders) that use the same key and claim within the same moment can both get `OK`, because Linear offers no "only if unchanged" and shows both as the same user. Give each computer its own Linear account if that matters. `set assignee=me` is not a claim and gives no such protection.
- **Why not:** Settle it inside Linear with a comment that carries a token, where the oldest comment wins: it would work across computers, but leaves a comment on every issue at every claim, for a case that one person on one computer does not have. It can be added later.
- **Applies to:** `scripts/devflow/linear/commands/claim.ts`.
