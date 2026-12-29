---
description: "Run this project on this computer: checks what is missing, starts what it needs, and gives you the address. Also stop, status, the tests and troubleshooting. Never deletes your data."
argument-hint: "[start | stop | status | test | troubleshoot]"
---

# /dev: run the project on this computer

Talk in plain words: the person may not be technical. Never delete data: no `docker compose down -v`, no volume removal. The rules of `docs/process/safety.md` apply (other live systems may run on this computer; never touch what you did not start).

What the person typed: `$ARGUMENTS` (empty means `start`).

## This project's way to run

Not set up yet. Until this section says otherwise, `pnpm dev` prints a "not set up yet" line and stops: tell the person that, point them to `TEMPLATE.md`, and offer to add it with `/build`.

<!-- When the project can run, replace the paragraph above with: the command that starts it, what it starts (database, services), the ports, the address and health check, how to stop it, and where its local settings come from. `/setup-project` or the request that adds `pnpm dev` fills this in. -->

## start

1. Check, and say plainly what is missing: Node 24.2 or newer (`node -v`), pnpm (`pnpm -v`; if missing: `corepack enable`), dependencies installed (`node_modules` exists; if not: `pnpm install`, which also switches on the push guard), and Docker running (`docker info`) if this project needs it.
2. If the project has an example environment file and there is no `.env`, copy the example to `.env` (every value in an example is a local default, not a secret). Never print or read an existing `.env`.
3. If a port this project needs is busy with something that is not this project's own, say which, and offer another port. Never stop the other thing.
4. Start it as "This project's way to run" says, in the background, and wait until its health check answers.
5. Say where it is running, how to stop it (`/dev stop`) and that the data is kept.

## stop

Stop the processes you started. Stop containers you started with `docker compose stop` (it stops, never removes). Say the data is kept.

## status

Say in two lines what runs and where: the health check, and `docker compose ps` if the project uses Docker.

## test

Explain and run what the person asks for:

- `pnpm check`: lint, types and unit tests. A minute or two.
- Database tests: `bash scripts/team/testpg.sh up`, then `TEST_DATABASE_URL="$(bash scripts/team/testpg.sh url)" pnpm test:integration`. They use a throwaway database, never the local one.
- Browser tests: `pnpm e2e`. Run `bash scripts/team/disk-check.sh` first; on `HOLD`, do not build.

A command that prints "not set up yet" is not a failure of the code: say the project does not have it yet.

## troubleshoot

Go through, one at a time, and stop at the first cause: dependencies out of date after a pull (`pnpm install`); Docker not running; a port already in use (say by what: `lsof -nP -iTCP:<port> -sTCP:LISTEN`); a container unhealthy (`docker compose logs --tail 40`); the health check answering badly (is the database address in the local settings the right one?). Quote at most a few log lines, never secrets.
