# Architecture

## Summary
- Not built yet. The plan that follows the product definition chooses the parts; update this page in the same pull request that changes the shape.
- Today the repo holds only the way of working: agents, scripts, checks and docs.

## The parts

| Part | What it does | Depends on |
|---|---|---|
| {name} | {one job} | {what it may import or call} |

## Rules

- **Settings** are read and checked in one place.
- **Outside services** (AI models, email, payments, storage) are reached through an interface, with the real client and its fake kept apart, so tests never call the real one.
- **The database**, if there is one, changes only through migrations. They are append-only and safe to run while the previous version is still serving.
- **Who may do what** is checked on the server for every action; the browser is never trusted.
- A new package is added when a second consumer appears or a boundary matters, not before.

## Local, test and cloud

| Where | App | Database | Outside services |
|---|---|---|---|
| `pnpm dev` | {{DEV_URL}} | {the local one} | Fakes or sandboxes |
| `pnpm test:integration` | — | Throwaway Postgres from `scripts/team/testpg.sh` | Fakes |
| `pnpm e2e` | Its own copy of the stack | Its own, removed afterwards | Fakes |
| CI (pull request) | `pnpm check`; add the others when they exist | Service container | Fakes |
| Cloud | {to be decided} | | Real, with secrets from the cloud's secret store |
