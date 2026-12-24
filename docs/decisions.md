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
